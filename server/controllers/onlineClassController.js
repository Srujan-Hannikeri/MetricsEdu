const OnlineClass = require('../models/OnlineClass');
const OnlineClassSignal = require('../models/OnlineClassSignal');
const AttendanceSession = require('../models/AttendanceSession');
const Course = require('../models/Course');
const User = require('../models/User');
const {
  getStudentCohortFilter,
  getTenantAdminId,
  getInstitutionTypeFilter,
  normalizeInstitutionType
} = require('../config/institutions');

// In-memory signaling cache for WebRTC offers, answers, and ice candidates (local single-process)
// Format: classId -> [ { id, seq, from, to, type, data, timestamp } ]
const signalQueues = new Map();
const MAX_QUEUE_AGE_MS = 90 * 1000; // 90 seconds signal retention
let signalSequenceCounter = 1;
const IS_SERVERLESS = Boolean(process.env.VERCEL);

async function pushSignal(classId, { from, fromName, to = 'all', type, payload }) {
  const now = Date.now();
  const seq = IS_SERVERLESS
    ? now * 1000 + (++signalSequenceCounter % 1000)
    : ++signalSequenceCounter;
  const id = `${now}_${Math.random().toString(36).substring(2, 9)}`;

  const signalMsg = {
    id,
    seq,
    from,
    fromName,
    to: to || 'all',
    type,
    payload,
    timestamp: now
  };

  if (IS_SERVERLESS) {
    await OnlineClassSignal.create({
      classId,
      seq,
      from,
      fromName,
      to: signalMsg.to,
      type,
      payload,
      timestamp: now
    });
    return signalMsg;
  }

  if (!signalQueues.has(classId)) {
    signalQueues.set(classId, []);
  }
  const queue = signalQueues.get(classId);
  queue.push(signalMsg);
  if (queue.length > 300) {
    queue.splice(0, queue.length - 300);
  }
  return signalMsg;
}

// In-memory access cache to avoid hitting MongoDB on every signal poll/send
// Format: `${classId}:${userId}` -> { allowed, expiresAt }
const classAccessCache = new Map();
const ACCESS_CACHE_TTL_MS = 60 * 1000;

async function verifySignalAccess(user, classId) {
  const cacheKey = `${classId}:${user._id.toString()}`;
  const cached = classAccessCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return { exists: cached.exists, allowed: cached.allowed };
  }

  const onlineClass = await OnlineClass.findById(classId)
    .select('course division status')
    .lean();
  if (!onlineClass) {
    return { exists: false, allowed: false };
  }

  const allowed = await studentCanAccessOnlineClass(user, onlineClass);
  classAccessCache.set(cacheKey, {
    exists: true,
    allowed,
    expiresAt: now + ACCESS_CACHE_TTL_MS
  });
  return { exists: true, allowed };
}

function getStudentCourseFilter(user) {
  const institutionType = normalizeInstitutionType(user.institutionType);
  const tenantAdminId = getTenantAdminId(user);
  const division = String(user.division || user.section || '').trim().toUpperCase();
  if (!tenantAdminId || !division || !institutionType) return null;

  if (institutionType === 'school' && !user.standard) return null;
  if (institutionType === 'pu_college' && (!user.pucYear || !user.pucDept)) return null;
  if ((institutionType === 'institute' || institutionType === 'diploma') &&
      (!(user.branch || user.department) || !Number.isFinite(Number(user.semester)) || Number(user.semester) < 1)) {
    return null;
  }

  return {
    ...getStudentCohortFilter(user),
    createdByAdmin: tenantAdminId
  };
}

async function getStudentOnlineClassFilter(user) {
  const courseFilter = getStudentCourseFilter(user);
  if (!courseFilter) return null;

  const courseIds = await Course.find(courseFilter).distinct('_id');
  return {
    course: { $in: courseIds },
    division: String(user.division || user.section).trim().toUpperCase()
  };
}

async function studentCanAccessOnlineClass(user, onlineClass) {
  if (user.role !== 'student') return true;

  const courseFilter = getStudentCourseFilter(user);
  const studentDivision = String(user.division || user.section || '').trim().toUpperCase();
  const classDivision = String(onlineClass.division || '').trim().toUpperCase();
  if (!courseFilter || !studentDivision || classDivision !== studentDivision) return false;

  const courseId = onlineClass.course?._id || onlineClass.course;
  return Boolean(await Course.exists({ _id: courseId, ...courseFilter }));
}

// Periodic cleanup of stale signals and access cache
setInterval(() => {
  const now = Date.now();
  for (const [classId, queue] of signalQueues.entries()) {
    const filtered = queue.filter(sig => now - sig.timestamp < MAX_QUEUE_AGE_MS);
    if (filtered.length === 0) {
      signalQueues.delete(classId);
    } else {
      signalQueues.set(classId, filtered);
    }
  }
  for (const [key, entry] of classAccessCache.entries()) {
    if (entry.expiresAt <= now) {
      classAccessCache.delete(key);
    }
  }
}, 30000);

// ─────────────────────────────────────────────────────────────────────────────
// 1. Start or Create Online Class (Teacher)
// ─────────────────────────────────────────────────────────────────────────────
exports.startClass = async (req, res) => {
  try {
    const { courseId, division, title, timeSlot } = req.body;
    const teacherId = req.user._id;

    if (!courseId) {
      return res.status(400).json({ success: false, message: 'Course is required to start an online class.' });
    }
    if (!division) {
      return res.status(400).json({ success: false, message: 'Division is required (e.g. Div A, B, C).' });
    }

    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found.' });
    }

    // Close any stale/abandoned live session for this course & division before checking
    const staleCutoff = new Date(Date.now() - 2 * 60 * 1000);
    await OnlineClass.updateMany(
      {
        course: courseId,
        division: division.toUpperCase().trim(),
        status: { $in: ['live', 'active'] },
        $or: [
          { lastTeacherHeartbeatAt: { $lt: staleCutoff } },
          { lastTeacherHeartbeatAt: { $exists: false }, startedAt: { $lt: staleCutoff } },
          { lastTeacherHeartbeatAt: null, startedAt: { $lt: staleCutoff } }
        ]
      },
      { $set: { status: 'ended', endedAt: new Date() } }
    );

    const existingLive = await OnlineClass.findOne({
      course: courseId,
      division: division.toUpperCase().trim(),
      status: { $in: ['live', 'active'] }
    });

    if (existingLive) {
      return res.json({
        success: true,
        message: 'Active online class already running for this division.',
        onlineClass: existingLive,
        session: existingLive
      });
    }

    const newClass = new OnlineClass({
      title: title?.trim() || `${course.code} Online Lecture - Div ${division.toUpperCase().trim()}`,
      course: course._id,
      courseCode: course.code,
      courseTitle: course.title,
      teacher: teacherId,
      teacherName: req.user.name,
      institutionType: req.user.institutionType || course.institutionType || 'institute',
      department: req.user.department || course.department || '',
      branch: req.user.branch || course.branch || '',
      semester: course.semester || null,
      standard: course.standard || '',
      pucYear: course.pucYear || '',
      pucDept: course.pucDept || '',
      division: division.toUpperCase().trim(),
      timeSlot: timeSlot || 'Online Live Session',
      status: 'live',
      startedAt: new Date(),
      lastTeacherHeartbeatAt: new Date(),
      participants: [],
      chatMessages: [{
        senderId: teacherId,
        senderName: req.user.name,
        senderRole: 'teacher',
        message: `Welcome to the online class for Division ${division.toUpperCase().trim()}! Attendance is automatically recorded for students who attend at least 80% of this session.`,
        timestamp: new Date()
      }]
    });

    await newClass.save();

    return res.status(201).json({
      success: true,
      message: 'Online class started successfully.',
      onlineClass: newClass,
      session: newClass
    });
  } catch (err) {
    console.error('startClass error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 2. Get Active Live Classes (For Students, Teachers, and Admins)
// ─────────────────────────────────────────────────────────────────────────────
exports.getActiveClasses = async (req, res) => {
  try {
    const user = req.user;
    const staleCutoff = new Date(Date.now() - 2 * 60 * 1000); // 2 minutes without teacher heartbeat

    // Automatically close stale/abandoned live sessions where teacher is no longer active
    await OnlineClass.updateMany(
      {
        status: { $in: ['live', 'active'] },
        $or: [
          { lastTeacherHeartbeatAt: { $lt: staleCutoff } },
          { lastTeacherHeartbeatAt: { $exists: false }, startedAt: { $lt: staleCutoff } },
          { lastTeacherHeartbeatAt: null, startedAt: { $lt: staleCutoff } }
        ]
      },
      { $set: { status: 'ended', endedAt: new Date() } }
    );

    const filter = {
      status: { $in: ['live', 'active'] }
    };

    if (user.role === 'student') {
      const studentFilter = await getStudentOnlineClassFilter(user);
      if (!studentFilter) {
        return res.json({ success: true, classes: [], sessions: [], session: null });
      }
      Object.assign(filter, studentFilter);
    } else if (user.role === 'teacher') {
      filter.teacher = user._id;
    }

    const liveClasses = await OnlineClass.find(filter)
      .select('-chatMessages -raisedHands')
      .populate('course', 'code title department semester standard pucYear')
      .populate('teacher', 'name teacherId email profileImage')
      .sort({ startedAt: -1 })
      .lean();

    return res.json({
      success: true,
      classes: liveClasses,
      sessions: liveClasses,
      session: liveClasses[0] || null
    });
  } catch (err) {
    console.error('getActiveClasses error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 3. Get Class Details (Metadata, participants, chat, hand raises)
// ─────────────────────────────────────────────────────────────────────────────
exports.getClassDetails = async (req, res) => {
  try {
    const { classId } = req.params;
    const onlineClass = await OnlineClass.findById(classId)
      .populate('course', 'code title department semester standard pucYear')
      .populate('teacher', 'name teacherId email profileImage')
      .populate('participants.student', 'name usn profileImage division')
      .lean();

    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!(await studentCanAccessOnlineClass(req.user, onlineClass))) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }

    return res.json({ success: true, onlineClass, session: onlineClass });
  } catch (err) {
    console.error('getClassDetails error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 4. Join Online Class (Student or Teacher)
// ─────────────────────────────────────────────────────────────────────────────
exports.joinClass = async (req, res) => {
  try {
    const { classId } = req.params;
    const user = req.user;

    const onlineClass = await OnlineClass.findById(classId).lean();
    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!(await studentCanAccessOnlineClass(user, onlineClass))) {
      return res.status(403).json({ success: false, message: 'This class is not available to your division and semester.' });
    }

    if (onlineClass.status === 'ended') {
      return res.status(400).json({ success: false, message: 'This online class has already ended.' });
    }

    const nowJoin = new Date();
    if (user.role === 'teacher') {
      await OnlineClass.updateOne(
        { _id: classId },
        { $set: { lastTeacherHeartbeatAt: nowJoin } }
      );
    } else if (user.role === 'student') {
      const existingP = (onlineClass.participants || []).find(
        p => p.student?.toString() === user._id.toString()
      );

      if (existingP) {
        const shouldStartSegment = existingP.isActive === false || !existingP.lastJoinedAt;
        const nextBase = shouldStartSegment
          ? (existingP.totalSecondsAttended || existingP.baseSecondsAttended || 0)
          : (existingP.baseSecondsAttended || 0);
        const nextJoin = shouldStartSegment ? nowJoin : existingP.lastJoinedAt;

        await OnlineClass.updateOne(
          { _id: classId, 'participants.student': user._id },
          {
            $set: {
              'participants.$.baseSecondsAttended': nextBase,
              'participants.$.lastJoinedAt': nextJoin,
              'participants.$.lastSeenAt': nowJoin,
              'participants.$.isActive': true,
              'participants.$.leftAt': null
            }
          }
        );
      } else {
        const newParticipant = {
          student: user._id,
          name: user.name,
          usn: user.usn || user.rollNo || user.email,
          firstJoinedAt: nowJoin,
          lastJoinedAt: nowJoin,
          lastSeenAt: nowJoin,
          baseSecondsAttended: 0,
          totalSecondsAttended: 0,
          attendancePercentage: 0,
          attendedEightyPercent: false,
          isActive: true,
          leftAt: null
        };
        await OnlineClass.updateOne(
          { _id: classId, 'participants.student': { $ne: user._id } },
          { $push: { participants: newParticipant } }
        );
      }
    }

    const updatedClass = await OnlineClass.findById(classId).lean();

    return res.json({
      success: true,
      message: 'Joined class successfully.',
      onlineClass: updatedClass,
      session: updatedClass
    });
  } catch (err) {
    console.error('joinClass error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 4b. Leave Online Class (Student disconnects / closes tab)
// ─────────────────────────────────────────────────────────────────────────────
exports.leaveClass = async (req, res) => {
  try {
    const { classId } = req.params;
    const user = req.user;

    const onlineClass = await OnlineClass.findById(classId).select('participants').lean();
    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }

    if (user.role === 'student') {
      const now = new Date();
      const p = (onlineClass.participants || []).find(
        part => part.student?.toString() === user._id.toString()
      );
      if (p) {
        const joinStart = p.lastJoinedAt || p.firstJoinedAt;
        const segmentSeconds = joinStart
          ? Math.max(0, (now.getTime() - new Date(joinStart).getTime()) / 1000)
          : 0;
        const nextTotal = (p.baseSecondsAttended || 0) + segmentSeconds;
        await OnlineClass.updateOne(
          { _id: classId, 'participants.student': user._id },
          {
            $set: {
              'participants.$.baseSecondsAttended': nextTotal,
              'participants.$.totalSecondsAttended': nextTotal,
              'participants.$.lastJoinedAt': null,
              'participants.$.lastSeenAt': now,
              'participants.$.isActive': false,
              'participants.$.leftAt': now
            },
            $pull: { raisedHands: { studentId: user._id } }
          }
        );
      } else {
        await OnlineClass.updateOne(
          { _id: classId },
          { $pull: { raisedHands: { studentId: user._id } } }
        );
      }

      await pushSignal(classId, {
        from: user._id.toString(),
        fromName: user.name,
        to: 'all',
        type: 'user-left',
        payload: {
          userId: user._id.toString(),
          name: user.name,
          role: user.role
        }
      });
    }

    return res.json({ success: true, message: 'Left class successfully.' });
  } catch (err) {
    console.error('leaveClass error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 5. WebRTC Signaling: Send Signal (Offer, Answer, ICE Candidate, or Broadcast)
// ─────────────────────────────────────────────────────────────────────────────
exports.sendSignal = async (req, res) => {
  try {
    const { classId } = req.params;
    const { to, type, payload } = req.body;
    const from = req.user._id.toString();
    const fromName = req.user.name;

    const access = await verifySignalAccess(req.user, classId);
    if (!access.exists) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!access.allowed) {
      return res.status(403).json({ success: false, message: 'This class is not available to your division and semester.' });
    }

    const signalMsg = await pushSignal(classId, {
      from,
      fromName,
      to: to || 'all',
      type,
      payload
    });

    return res.json({ success: true, signalId: signalMsg.id, seq: signalMsg.seq });
  } catch (err) {
    console.error('sendSignal error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 6. WebRTC Signaling: Get Signals (Poll for pending signals with sequential safety)
// ─────────────────────────────────────────────────────────────────────────────
exports.getSignals = async (req, res) => {
  try {
    const { classId } = req.params;
    const userId = req.user._id.toString();
    const sinceSeq = parseInt(req.query.sinceSeq || '0', 10);
    const since = parseInt(req.query.since || '0', 10);

    const access = await verifySignalAccess(req.user, classId);
    if (!access.exists) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!access.allowed) {
      return res.status(403).json({ success: false, message: 'This class is not available to your division and semester.' });
    }

    if (IS_SERVERLESS) {
      const query = {
        classId,
        from: { $ne: userId },
        to: { $in: ['all', userId] }
      };
      if (since > 0) {
        query.timestamp = { $gte: Math.max(0, since - 2000) };
      } else if (sinceSeq > 0) {
        query.seq = { $gt: sinceSeq };
      }

      const docs = await OnlineClassSignal.find(query)
        .sort({ seq: 1 })
        .limit(100)
        .lean();

      const signals = docs.map(d => ({
        id: d._id.toString(),
        seq: d.seq,
        from: d.from,
        fromName: d.fromName,
        to: d.to,
        type: d.type,
        payload: d.payload,
        timestamp: d.timestamp
      }));

      const latestSeq = signals.length > 0
        ? signals[signals.length - 1].seq
        : sinceSeq;

      return res.json({
        success: true,
        signals,
        latestSeq,
        serverTime: Date.now()
      });
    }

    const queue = signalQueues.get(classId) || [];
    // Deliver signals targeted to this user or to 'all', excluding self
    const signals = queue.filter(sig => {
      const isForMe = sig.from !== userId && (sig.to === 'all' || sig.to === userId);
      if (!isForMe) return false;
      if (sinceSeq > 0) {
        return (sig.seq || 0) > sinceSeq;
      }
      return sig.timestamp > since;
    });

    return res.json({
      success: true,
      signals,
      latestSeq: signalSequenceCounter,
      serverTime: Date.now()
    });
  } catch (err) {
    console.error('getSignals error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 7. Heartbeat & Live Attendance Meter (Calculates % Attended vs Class Elapsed)
// ─────────────────────────────────────────────────────────────────────────────
exports.heartbeat = async (req, res) => {
  try {
    const { classId } = req.params;
    const user = req.user;

    const onlineClass = await OnlineClass.findById(classId).lean();
    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!(await studentCanAccessOnlineClass(user, onlineClass))) {
      return res.status(403).json({ success: false, message: 'This class is not available to your division and semester.' });
    }

    if (onlineClass.status === 'ended') {
      return res.json({
        success: true,
        classStatus: 'ended',
        attendanceProcessed: onlineClass.attendanceProcessed
      });
    }

    const now = new Date();
    const classElapsedSeconds = Math.max(0.001, (now - new Date(onlineClass.startedAt)) / 1000);

    let studentStats = null;
    let updatedParticipants = onlineClass.participants || [];

    if (user.role === 'teacher') {
      await OnlineClass.updateOne(
        { _id: classId },
        { $set: { lastTeacherHeartbeatAt: now } }
      );
    } else if (user.role === 'student') {
      const existing = updatedParticipants.find(
        part => part.student?.toString() === user._id.toString()
      );

      if (!existing) {
        const newEntry = {
          student: user._id,
          name: user.name,
          usn: user.usn || user.rollNo || user.email,
          firstJoinedAt: now,
          lastJoinedAt: now,
          lastSeenAt: now,
          baseSecondsAttended: 0,
          totalSecondsAttended: 0,
          attendancePercentage: 0,
          attendedEightyPercent: false,
          isActive: true,
          leftAt: null
        };
        await OnlineClass.updateOne(
          { _id: classId, 'participants.student': { $ne: user._id } },
          { $push: { participants: newEntry } }
        );
        updatedParticipants = [...updatedParticipants, newEntry];
        studentStats = {
          totalSecondsAttended: 0,
          attendancePercentage: 0,
          attendedEightyPercent: false,
          classElapsedSeconds
        };
      } else {
        const joinStart = existing.lastJoinedAt || existing.firstJoinedAt || now;
        const baseSecs = existing.isActive === false
          ? (existing.totalSecondsAttended || existing.baseSecondsAttended || 0)
          : (existing.baseSecondsAttended || 0);
        const currentSegment = existing.isActive === false
          ? 0
          : Math.max(0, (now.getTime() - new Date(joinStart).getTime()) / 1000);
        const nextTotalSeconds = baseSecs + currentSegment;
        const attendanceRatio = Math.min(1, nextTotalSeconds / classElapsedSeconds);
        const percentage = Math.min(100, Math.round(attendanceRatio * 100));
        const attendedEighty = percentage >= 80;

        await OnlineClass.updateOne(
          { _id: classId, 'participants.student': user._id },
          {
            $set: {
              'participants.$.baseSecondsAttended': baseSecs,
              'participants.$.lastJoinedAt': existing.isActive === false ? now : joinStart,
              'participants.$.totalSecondsAttended': nextTotalSeconds,
              'participants.$.lastSeenAt': now,
              'participants.$.isActive': true,
              'participants.$.leftAt': null,
              'participants.$.attendancePercentage': percentage,
              'participants.$.attendedEightyPercent': attendedEighty
            }
          }
        );

        existing.baseSecondsAttended = baseSecs;
        existing.lastJoinedAt = existing.isActive === false ? now : joinStart;
        existing.totalSecondsAttended = nextTotalSeconds;
        existing.lastSeenAt = now;
        existing.isActive = true;
        existing.leftAt = null;
        existing.attendancePercentage = percentage;
        existing.attendedEightyPercent = attendedEighty;

        studentStats = {
          totalSecondsAttended: nextTotalSeconds,
          attendancePercentage: percentage,
          attendedEightyPercent: attendedEighty,
          classElapsedSeconds
        };
      }
    }

    // Filter to currently active participants (seen within last 25s and not explicitly left)
    const activeParticipants = updatedParticipants.filter(part => {
      if (part.isActive === false) return false;
      const lastSeenMs = part.lastSeenAt ? new Date(part.lastSeenAt).getTime() : 0;
      return (now.getTime() - lastSeenMs) <= 25000;
    });

    return res.json({
      success: true,
      classStatus: onlineClass.status,
      elapsedSeconds: classElapsedSeconds,
      activeParticipantCount: activeParticipants.length,
      participants: activeParticipants,
      studentStats,
      raisedHands: onlineClass.raisedHands || []
    });
  } catch (err) {
    console.error('heartbeat error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 8. Live Chat Message
// ─────────────────────────────────────────────────────────────────────────────
exports.sendChatMessage = async (req, res) => {
  try {
    const { classId } = req.params;
    const message = req.body.message || req.body.text;

    if (!message || !message.trim()) {
      return res.status(400).json({ success: false, message: 'Message text is required.' });
    }

    const onlineClass = await OnlineClass.findById(classId);
    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!(await studentCanAccessOnlineClass(req.user, onlineClass))) {
      return res.status(403).json({ success: false, message: 'This class is not available to your division and semester.' });
    }

    const chatMsg = {
      senderId: req.user._id,
      senderName: req.user.name,
      senderRole: req.user.role,
      message: message.trim(),
      timestamp: new Date()
    };

    onlineClass.chatMessages.push(chatMsg);
    // Keep max 500 messages per session
    if (onlineClass.chatMessages.length > 500) {
      onlineClass.chatMessages.splice(0, onlineClass.chatMessages.length - 500);
    }
    await onlineClass.save();

    // Broadcast chat signal to all peers
    await pushSignal(classId, {
      from: req.user._id.toString(),
      fromName: req.user.name,
      to: 'all',
      type: 'chat-message',
      payload: chatMsg
    });

    return res.json({ success: true, chatMessage: chatMsg });
  } catch (err) {
    console.error('sendChatMessage error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 9. Raise / Lower Hand Toggle
// ─────────────────────────────────────────────────────────────────────────────
exports.toggleRaiseHand = async (req, res) => {
  try {
    const { classId } = req.params;
    const user = req.user;
    const targetStudentId = (req.body && req.body.studentId) || user._id.toString();

    const onlineClass = await OnlineClass.findById(classId);
    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!(await studentCanAccessOnlineClass(user, onlineClass))) {
      return res.status(403).json({ success: false, message: 'This class is not available to your division and semester.' });
    }

    if (!onlineClass.raisedHands) {
      onlineClass.raisedHands = [];
    }

    const existingIdx = onlineClass.raisedHands.findIndex(
      rh => (rh.studentId?._id || rh.studentId)?.toString() === targetStudentId.toString()
    );

    let isRaised = false;
    if (existingIdx >= 0) {
      onlineClass.raisedHands.splice(existingIdx, 1);
      isRaised = false;
    } else {
      onlineClass.raisedHands.push({
        studentId: user._id,
        studentName: user.name,
        raisedAt: new Date()
      });
      isRaised = true;
    }

    await onlineClass.save();

    // Broadcast raise-hand signal to everyone in class
    await pushSignal(classId, {
      from: user._id.toString(),
      fromName: user.name,
      to: 'all',
      type: 'hand-raised',
      payload: {
        studentId: targetStudentId.toString(),
        studentName: user.name,
        isRaised
      }
    });

    return res.json({
      success: true,
      isRaised,
      raisedHands: onlineClass.raisedHands
    });
  } catch (err) {
    console.error('toggleRaiseHand error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.lowerHand = async (req, res) => {
  try {
    const { classId } = req.params;
    const studentId = (req.body && req.body.studentId) || req.user._id.toString();

    const onlineClass = await OnlineClass.findById(classId);
    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }
    if (!(await studentCanAccessOnlineClass(req.user, onlineClass))) {
      return res.status(403).json({ success: false, message: 'This class is not available to your division and semester.' });
    }

    if (!onlineClass.raisedHands) {
      onlineClass.raisedHands = [];
    }

    onlineClass.raisedHands = onlineClass.raisedHands.filter(
      rh => (rh.studentId?._id || rh.studentId)?.toString() !== studentId.toString()
    );
    await onlineClass.save();

    // Broadcast lower-hand signal to all participants
    await pushSignal(classId, {
      from: req.user._id.toString(),
      fromName: req.user.name,
      to: 'all',
      type: 'hand-raised',
      payload: {
        studentId: studentId.toString(),
        isRaised: false
      }
    });

    return res.json({ success: true, raisedHands: onlineClass.raisedHands });
  } catch (err) {
    console.error('lowerHand error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 10. End Online Class & Automatically Record Attendance (80% Threshold)
// ─────────────────────────────────────────────────────────────────────────────
exports.endClass = async (req, res) => {
  try {
    const { classId } = req.params;
    const teacherId = req.user._id;

    const onlineClass = await OnlineClass.findById(classId);
    if (!onlineClass) {
      return res.status(404).json({ success: false, message: 'Online class not found.' });
    }

    if (onlineClass.teacher.toString() !== teacherId.toString()) {
      return res.status(403).json({ success: false, message: 'Only the host teacher can end this online class.' });
    }

    // Idempotency guard: if already ended & processed, return existing attendance summary
    if (onlineClass.status === 'ended' && onlineClass.attendanceProcessed && onlineClass.attendanceSessionId) {
      const existingSession = await AttendanceSession.findById(onlineClass.attendanceSessionId).lean();
      if (existingSession) {
        const participantMapExisting = new Map(
          (onlineClass.participants || []).filter(p => p.student).map(p => [p.student.toString(), p])
        );
        return res.json({
          success: true,
          message: 'Online class already ended. Returning recorded attendance.',
          summary: {
            totalDurationMinutes: onlineClass.durationMinutes || 0,
            totalDurationSeconds: Math.round(onlineClass.durationSeconds || 0),
            totalEnrolled: existingSession.totalEnrolled,
            totalPresent: existingSession.totalPresent,
            totalAbsent: existingSession.totalAbsent,
            overallPercentage: existingSession.attendancePercentage,
            attendanceSessionId: existingSession._id,
            studentAttendance: (existingSession.records || []).map(rec => ({
              studentId: rec.student,
              name: rec.name,
              usn: rec.usn,
              secondsAttended: Math.round(participantMapExisting.get(rec.student?.toString())?.totalSecondsAttended || 0),
              attendancePercent: rec.confidence,
              status: rec.status
            }))
          }
        });
      }
    }

    const endedAt = new Date();
    const startedMs = new Date(onlineClass.startedAt).getTime();
    const endedMs = endedAt.getTime();
    const totalDurationSeconds = Math.max(1, (endedMs - startedMs) / 1000);
    const totalDurationMinutes = Math.round(totalDurationSeconds / 60);

    onlineClass.status = 'ended';
    onlineClass.endedAt = endedAt;
    onlineClass.durationSeconds = totalDurationSeconds;
    onlineClass.durationMinutes = totalDurationMinutes;

    // Fetch all enrolled students for this course, division, and tenant
    const divisionVal = onlineClass.division;
    const adminId = getTenantAdminId(req.user);
    let studentsInDiv = [];

    const studentFilter = {
      role: 'student',
      division: divisionVal
    };
    if (adminId) studentFilter.createdByAdmin = adminId;
    if (onlineClass.institutionType) studentFilter.institutionType = getInstitutionTypeFilter(onlineClass.institutionType);
    if (onlineClass.standard) studentFilter.standard = onlineClass.standard;
    if (onlineClass.pucYear) studentFilter.pucYear = onlineClass.pucYear;
    if (onlineClass.pucDept) studentFilter.pucDept = onlineClass.pucDept;
    if (onlineClass.semester) studentFilter.semester = onlineClass.semester;
    if (onlineClass.branch) studentFilter.branch = onlineClass.branch;
    else if (onlineClass.department) studentFilter.department = onlineClass.department;

    studentsInDiv = await User.find(studentFilter).select('_id name usn rollNo email division').lean();

    // Fallback if no students strictly match the cohort query, check enrolledStudents on course
    if (studentsInDiv.length === 0) {
      const course = await Course.findById(onlineClass.course).populate('enrolledStudents', '_id name usn rollNo email division');
      if (course && course.enrolledStudents) {
        studentsInDiv = course.enrolledStudents.filter(s => (s.division || 'A').toUpperCase() === divisionVal);
      }
    }

    // Compute exact attended seconds for each participant using (leave/end time - join time)
    const participantMap = new Map();
    for (const p of onlineClass.participants) {
      if (p.student) {
        const joinStartMs = p.lastJoinedAt
          ? Math.max(startedMs, new Date(p.lastJoinedAt).getTime())
          : (p.firstJoinedAt ? Math.max(startedMs, new Date(p.firstJoinedAt).getTime()) : startedMs);

        if (p.isActive !== false) {
          // Student remained in class until class ended: end time is endedMs
          const segmentSecs = Math.max(0, (endedMs - joinStartMs) / 1000);
          p.totalSecondsAttended = Math.min(totalDurationSeconds, (p.baseSecondsAttended || 0) + segmentSecs);
        } else if (p.leftAt) {
          // Student left explicitly at leftAt
          const leftMs = Math.min(endedMs, new Date(p.leftAt).getTime());
          const segmentSecs = p.lastJoinedAt ? Math.max(0, (leftMs - joinStartMs) / 1000) : 0;
          const computed = (p.baseSecondsAttended || 0) + segmentSecs;
          p.totalSecondsAttended = Math.min(totalDurationSeconds, Math.max(p.totalSecondsAttended || 0, computed));
        } else {
          p.totalSecondsAttended = Math.min(totalDurationSeconds, p.totalSecondsAttended || 0);
        }
        participantMap.set(p.student.toString(), p);
      }
    }

    const finalRecords = [];
    let totalPresent = 0;
    let totalAbsent = 0;

    // Evaluate attendance for every student in this division
    const evaluatedIds = new Set();

    for (const student of studentsInDiv) {
      const sId = student._id.toString();
      evaluatedIds.add(sId);
      const participant = participantMap.get(sId);

      const secondsAttended = participant ? (participant.totalSecondsAttended || 0) : 0;
      // Core 80% Rule: (secondsAttended / (endedAt - startedAt)) >= 0.8
      const attendedRatio = Math.min(1, secondsAttended / totalDurationSeconds);
      const attendancePercent = Math.min(100, Math.round(attendedRatio * 100));
      const isPresent = attendancePercent >= 80;

      if (participant) {
        participant.totalSecondsAttended = secondsAttended;
        participant.attendancePercentage = attendancePercent;
        participant.attendedEightyPercent = isPresent;
      }

      if (isPresent) totalPresent++;
      else totalAbsent++;

      finalRecords.push({
        student: student._id,
        usn: student.usn || student.rollNo || student.email || 'N/A',
        name: student.name,
        status: isPresent ? 'Present' : 'Absent',
        confidence: attendancePercent, // Records attended percentage as confidence
        isManuallyOverridden: false
      });
    }

    // Check if any additional participants joined that were not in studentsInDiv
    for (const [pId, p] of participantMap.entries()) {
      if (!evaluatedIds.has(pId)) {
        const secondsAttended = p.totalSecondsAttended || 0;
        const attendedRatio = Math.min(1, secondsAttended / totalDurationSeconds);
        const attendancePercent = Math.min(100, Math.round(attendedRatio * 100));
        const isPresent = attendancePercent >= 80;

        p.attendancePercentage = attendancePercent;
        p.attendedEightyPercent = isPresent;

        if (isPresent) totalPresent++;
        else totalAbsent++;

        finalRecords.push({
          student: p.student,
          usn: p.usn || 'N/A',
          name: p.name || 'Student',
          status: isPresent ? 'Present' : 'Absent',
          confidence: attendancePercent,
          isManuallyOverridden: false
        });
      }
    }

    const totalEnrolled = finalRecords.length;
    const overallPercentage = totalEnrolled > 0 ? Math.round((totalPresent / totalEnrolled) * 100) : 0;

    // Automatically create the official AttendanceSession record
    const attendanceSession = new AttendanceSession({
      course: onlineClass.course,
      teacher: teacherId,
      institutionType: onlineClass.institutionType,
      division: divisionVal,
      classroom: 'WebRTC Online Class',
      sessionDate: onlineClass.startedAt,
      timeSlot: onlineClass.timeSlot || 'Online Live Class',
      records: finalRecords,
      totalEnrolled,
      totalPresent,
      totalAbsent,
      attendancePercentage: overallPercentage,
      status: 'Finalized',
      notes: `Automated attendance recorded via WebRTC Online Class. Duration: ${totalDurationMinutes} mins. 80% threshold required for Present status.`
    });

    await attendanceSession.save();

    await OnlineClass.updateOne(
      { _id: classId },
      {
        $set: {
          status: 'ended',
          endedAt,
          durationSeconds: totalDurationSeconds,
          durationMinutes: totalDurationMinutes,
          attendanceProcessed: true,
          attendanceSessionId: attendanceSession._id,
          participants: onlineClass.participants
        }
      }
    );

    // Clear access cache for this ended class
    for (const key of classAccessCache.keys()) {
      if (key.startsWith(`${classId}:`)) {
        classAccessCache.delete(key);
      }
    }

    // Broadcast end-class signal so students exit gracefully
    await pushSignal(classId, {
      from: teacherId.toString(),
      fromName: req.user.name,
      to: 'all',
      type: 'class-ended',
      payload: {
        totalDurationMinutes,
        totalPresent,
        totalAbsent,
        attendanceSessionId: attendanceSession._id
      }
    });

    const studentAttendance = finalRecords
      .map(rec => {
        const p = participantMap.get(rec.student.toString());
        return {
          studentId: rec.student,
          name: rec.name,
          usn: rec.usn,
          secondsAttended: Math.round(p?.totalSecondsAttended || 0),
          attendancePercent: rec.confidence,
          status: rec.status
        };
      })
      .sort((a, b) => b.attendancePercent - a.attendancePercent || a.name.localeCompare(b.name));

    return res.json({
      success: true,
      message: 'Online class ended. Attendance calculated and recorded automatically (80% threshold).',
      summary: {
        totalDurationMinutes,
        totalDurationSeconds: Math.round(totalDurationSeconds),
        totalEnrolled,
        totalPresent,
        totalAbsent,
        overallPercentage,
        attendanceSessionId: attendanceSession._id,
        studentAttendance
      }
    });
  } catch (err) {
    console.error('endClass error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// 11. Get Past Online Classes (History)
// ─────────────────────────────────────────────────────────────────────────────
exports.getPastClasses = async (req, res) => {
  try {
    const user = req.user;
    const filter = {};

    if (user.role === 'teacher') {
      filter.teacher = user._id;
    } else if (user.role === 'student') {
      const studentFilter = await getStudentOnlineClassFilter(user);
      if (!studentFilter) {
        return res.json({ success: true, classes: [], sessions: [] });
      }
      Object.assign(filter, studentFilter);
    }

    const pastClasses = await OnlineClass.find(filter)
      .select('-chatMessages -raisedHands')
      .populate('course', 'code title')
      .populate('teacher', 'name teacherId')
      .populate('attendanceSessionId', 'totalPresent totalAbsent totalEnrolled attendancePercentage records')
      .sort({ startedAt: -1 })
      .limit(30)
      .lean();

    return res.json({
      success: true,
      classes: pastClasses,
      sessions: pastClasses
    });
  } catch (err) {
    console.error('getPastClasses error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};
