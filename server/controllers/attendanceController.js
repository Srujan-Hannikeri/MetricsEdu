const { compareStudentUsn } = require('../utils/studentOrder');
const AttendanceSession = require('../models/AttendanceSession');
const AttendanceReview = require('../models/AttendanceReview');
const crypto = require('crypto');
const { validSignature, photoDifference, reviewId } = require('../utils/photoReview');
const Course = require('../models/Course');
const User = require('../models/User');
const Timetable = require('../models/Timetable');
const deepfaceService = require('../services/deepfaceService');
const {
  getInstitutionTypeFilter,
  getTenantAdminId,
  isSameInstitution,
  normalizeInstitutionType,
  dedupCourses
} = require('../config/institutions');
const { saveUploadedFile } = require('../services/uploadService');
const { isTestingModeEnabled } = require('../services/testingModeService');

// Helper: parse time string to minutes
function parseTimeToMinutes(t) {
  if (!t) return 0;
  let str = t.trim().toLowerCase();
  const isPM = str.includes('pm');
  const isAM = str.includes('am');
  str = str.replace(/[ap]m/g, '').trim();
  const parts = str.split(':');
  let h = parseInt(parts[0], 10) || 0;
  let m = parseInt(parts[1], 10) || 0;
  if (isPM && h < 12) h += 12;
  if (isAM && h === 12) h = 0;
  if (!isPM && !isAM && h >= 1 && h <= 6) h += 12;
  return h * 60 + m;
}

function getAttendanceClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {
    day: values.weekday,
    minutes: Number(values.hour) * 60 + Number(values.minute)
  };
}

function getCourseRosterFilter(course, tenantAdminId, institutionType, division) {
  const filter = {
    role: 'student',
    institutionType: getInstitutionTypeFilter(institutionType),
    createdByAdmin: tenantAdminId
  };
  if (institutionType === 'school') {
    filter.standard = course.standard;
  } else if (institutionType === 'pu_college') {
    filter.pucYear = course.pucYear;
    filter.pucDept = course.pucDept;
  } else {
    filter.branch = course.branch;
    filter.semester = course.semester;
  }

  const section = (division || course.section || '').toUpperCase();
  if (section) {
    filter.division = section;
  }
  return filter;
}

exports.fingerprintPhoto = (req, res) => {
  if (!req.file?.buffer) return res.status(400).json({ success: false, message: 'Photo required.' });
  return res.json({ success: true, hash: crypto.createHash('sha256').update(req.file.buffer).digest('hex') });
};

// Photo corrections are reusable for the same source file. Draft status changes
// belong to one scheduled attendance day and slot.
exports.attendanceReview = async (req, res) => {
  try {
    const { courseId, division, timeSlot, photoHash, photoSignature, correction, overrides } = req.method === 'GET' ? req.query : req.body;
    const tenantAdminId = getTenantAdminId(req.user);
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    if (!tenantAdminId || !/^[a-f\d]{24}$/i.test(String(courseId || ''))) {
      return res.status(400).json({ success: false, message: 'Valid course and institution required.' });
    }
    if (photoHash && !/^[a-f\d]{64}$/.test(photoHash)) {
      return res.status(400).json({ success: false, message: 'Invalid photo fingerprint.' });
    }
    if (photoSignature && !validSignature(photoSignature)) {
      return res.status(400).json({ success: false, message: 'Invalid photo signature.' });
    }
    const course = await Course.findOne({ _id: courseId,
      createdByAdmin: tenantAdminId, institutionType: getInstitutionTypeFilter(actorType) }).lean();
    if (!course) return res.status(403).json({ success: false, message: 'Course access denied.' });
    if (req.user.role === 'teacher' && course.teacher?.toString() !== req.user._id.toString()) {
      const assigned = await Timetable.exists({ course: course._id, teacher: req.user._id,
        institutionType: getInstitutionTypeFilter(actorType),
        ...(division ? { division: String(division).toUpperCase() } : {}) });
      if (!assigned) return res.status(403).json({ success: false, message: 'You are not assigned to this course.' });
    }
    const windowCheck = await checkAttendanceWindow(req.user._id, courseId, timeSlot, division, actorType);
    if (!windowCheck.allowed) return res.status(403).json({ success: false, message: windowCheck.reason });
    const slot = windowCheck.slot;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata',
      year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const date = ['year', 'month', 'day'].map(type => day.find(p => p.type === type).value).join('-');
    const draftRef = JSON.stringify([date, slot.timeSlot, slot.division || course.section || '']);
    const base = { course: course._id };
    const draftKey = { _id: reviewId(course._id, 'draft', draftRef), ...base, kind: 'draft', reference: draftRef };
    const photoKey = photoHash ? { _id: reviewId(course._id, 'photo', photoHash), ...base, kind: 'photo', reference: photoHash } : null;
    if (req.method === 'GET') {
      let [draft, photo] = await Promise.all([
        AttendanceReview.findOne(draftKey).lean(),
        photoKey ? AttendanceReview.findOne(photoKey).lean() : null
      ]);
      if (!photo && photoHash && photoSignature) {
        const candidates = await AttendanceReview.find({ ...base, kind: 'photo', signature: { $ne: '' } })
          .sort({ updatedAt: -1 }).limit(200).lean();
        let best = Infinity;
        for (const candidate of candidates) {
          const distance = photoDifference(photoSignature, candidate.signature);
          if (distance < best) { best = distance; photo = candidate; }
        }
      }
      const savedOverrides = draft?.overrides instanceof Map
        ? Object.fromEntries(draft.overrides) : (draft?.overrides || {});
      return res.json({ success: true, overrides: savedOverrides,
        reference: photo?.reference || photoHash || null,
        exact: !photo || photo.reference === photoHash, corrections: photo?.corrections || [] });
    }
    const roster = getCourseRosterFilter(course, tenantAdminId, actorType, slot.division || course.section);
    const isStudent = async id => /^[a-f\d]{24}$/i.test(String(id || '')) && Boolean(await User.exists({ ...roster, _id: id }));
    if (correction) {
      const { box, action, studentId, regionSignature = '' } = correction;
      const values = [box?.x, box?.y, box?.width, box?.height];
      if (!photoKey || !['remove', 'clear', 'assign'].includes(action) ||
          !values.every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
          !box.width || !box.height || box.x + box.width > 1.001 || box.y + box.height > 1.001 ||
          (regionSignature && !/^[a-f\d]{128}$/.test(regionSignature)) ||
          (action === 'assign' && !await isStudent(studentId))) {
        return res.status(400).json({ success: false, message: 'Invalid face correction.' });
      }
      const entry = { box, action, regionSignature, studentId: action === 'assign' ? studentId : null };
      try {
        const update = { $push: { corrections: { $each: [entry], $slice: -500 } } };
        if (photoSignature) update.$setOnInsert = { signature: photoSignature };
        await AttendanceReview.updateOne(photoKey, update, { upsert: true });
      } catch (error) {
        if (error.code !== 11000) throw error;
        await AttendanceReview.updateOne(photoKey, { $push: { corrections: { $each: [entry], $slice: -500 } } });
      }
    } else if (overrides && typeof overrides === 'object') {
      const changes = {};
      for (const [id, status] of Object.entries(overrides)) {
        if (!['Present', 'Absent', null].includes(status) || !await isStudent(id)) {
          return res.status(400).json({ success: false, message: 'Invalid attendance override.' });
        }
        changes[id] = status;
      }
      const set = {}, unset = {};
      for (const [id, status] of Object.entries(changes)) {
        if (status === null) unset['overrides.' + id] = 1;
        else set['overrides.' + id] = status;
      }
      const update = {};
      if (Object.keys(set).length) update.$set = set;
      if (Object.keys(unset).length) update.$unset = unset;
      if (Object.keys(update).length) await AttendanceReview.updateOne(draftKey, update, { upsert: true });
    } else return res.status(400).json({ success: false, message: 'Correction or overrides required.' });
    return res.json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not save or load attendance review.' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Check if a teacher is allowed to take attendance RIGHT NOW
// Rule: attendance is available during the scheduled slot and for two hours after it ends.
// Returns { allowed: bool, slot: TimetableDoc | null, reason: string }
// ─────────────────────────────────────────────────────────────────────────────
async function checkAttendanceWindow(teacherId, courseId, timeSlotOverride, divisionOverride, institutionType) {
  const { day: todayName, minutes: nowMinutes } = getAttendanceClock();

  // Find ALL timetable slots for this teacher + course + today
  const todaySlots = await Timetable.find({
    teacher: teacherId,
    course: courseId,
    day: todayName,
    ...(institutionType ? { institutionType: getInstitutionTypeFilter(institutionType) } : {})
  }).populate('course', 'code title');

  if (await isTestingModeEnabled()) {
    const requestedDivision = String(divisionOverride || '').trim().toUpperCase();
    const requestedTimeSlot = String(timeSlotOverride || '').trim();
    const slot = todaySlots.find(candidate =>
      (!requestedDivision || String(candidate.division || '').trim().toUpperCase() === requestedDivision) &&
      (!requestedTimeSlot || String(candidate.timeSlot || '').trim() === requestedTimeSlot)
    ) || todaySlots.find(candidate =>
      !requestedDivision || String(candidate.division || '').trim().toUpperCase() === requestedDivision
    ) || {
      division: requestedDivision,
      timeSlot: requestedTimeSlot || 'Testing mode'
    };

    return {
      allowed: true,
      slot,
      todaySlots,
      reason: 'Testing mode is enabled. The attendance schedule lock is bypassed.'
    };
  }

  if (todaySlots.length === 0) {
    return {
      allowed: false,
      slot: null,
      todaySlots: [],
      reason: `No class is scheduled for this subject on ${todayName}.`
    };
  }

  const requestedDivision = String(divisionOverride || '').trim().toUpperCase();
  const requestedTimeSlot = String(timeSlotOverride || '').trim();
  const matchingSlots = todaySlots.filter(slot =>
    (!requestedDivision || String(slot.division || '').trim().toUpperCase() === requestedDivision) &&
    (!requestedTimeSlot || String(slot.timeSlot || '').trim() === requestedTimeSlot)
  );

  if (matchingSlots.length === 0) {
    return {
      allowed: false,
      slot: null,
      todaySlots,
      reason: requestedTimeSlot
        ? `No class is scheduled for ${requestedDivision ? `Division ${requestedDivision} ` : ''}at ${requestedTimeSlot} today.`
        : `No class is scheduled${requestedDivision ? ` for Division ${requestedDivision}` : ''} today.`
    };
  }

  for (const slot of matchingSlots) {
    const timeParts = String(slot.timeSlot || '').split(/[-–]/);
    const startMin = Number.isFinite(slot.startMinutes)
      ? slot.startMinutes
      : parseTimeToMinutes(timeParts[0] || '');
    const endMin = Number.isFinite(slot.endMinutes)
      ? slot.endMinutes
      : parseTimeToMinutes(timeParts[1] || '');
    const attendanceClosesAt = endMin + 120;

    if (nowMinutes >= startMin && nowMinutes <= attendanceClosesAt) {
      return {
        allowed: true,
        slot,
        todaySlots,
        reason: `Attendance is open during class and for 2 hours after it ends (${slot.timeSlot}).`
      };
    }
  }

  const nextSlot = matchingSlots.find(slot => {
    const timeParts = String(slot.timeSlot || '').split(/[-–]/);
    const startMin = Number.isFinite(slot.startMinutes)
      ? slot.startMinutes
      : parseTimeToMinutes(timeParts[0] || '');
    return nowMinutes < startMin;
  });
  return {
    allowed: false,
    slot: null,
    todaySlots,
    reason: nextSlot
      ? `Attendance opens at the scheduled class time (${nextSlot.timeSlot}).`
      : 'The attendance window closed 2 hours after the scheduled class ended.'
  };
}

// Get list of courses assigned to the logged-in teacher (from timetable) — scoped to teacher's institution type
exports.getTeacherCourses = async (req, res) => {
  try {
    const teacherId = req.user._id;
    const instType = req.user.institutionType || 'institute';
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    const typeFilter = getInstitutionTypeFilter(instType);

    const rawCourses = await Course.find({
      teacher: teacherId,
      createdByAdmin: tenantAdminId,
      institutionType: typeFilter
    })
      .select('-enrolledStudents')
      .lean();

    return res.json({ success: true, courses: dedupCourses(rawCourses) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get all enrolled students for a specific course (including face registration status)
exports.getCourseStudents = async (req, res) => {
  try {
    const { courseId } = req.params;
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    const course = await Course.findOne({
      _id: courseId,
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(actorType)
    }).select('code title section branch semester standard pucYear pucDept createdByAdmin teacher').lean();

    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found' });
    }

    if (req.user.role === 'teacher' && course.teacher?.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'You are not assigned to this course.' });
    }
    if (req.user.role === 'admin' && course.createdByAdmin?.toString() !== tenantAdminId.toString()) {
      return res.status(403).json({ success: false, message: 'Course access denied.' });
    }

    const division = String(req.query.division || course.section || '').toUpperCase();
    if (req.user.role === 'teacher' && division) {
      const assignedSlot = await Timetable.exists({
        course: course._id,
        teacher: req.user._id,
        division,
        institutionType: getInstitutionTypeFilter(actorType)
      });
      if (!assignedSlot) {
        return res.status(403).json({ success: false, message: 'You are not assigned to this course in the selected division.' });
      }
    }

    const students = await User.find(getCourseRosterFilter(course, tenantAdminId, actorType, division))
      .select('name usn email department semester section division faceRegistered profileImage profileAngles faceDescriptor faceDescriptorVariants rejectedFaceDescriptors humanFaceDescriptor humanFaceDescriptorVariants')
      .sort({ usn: 1 })
      .lean();

    return res.json({
      success: true,
      course: {
        id: course._id,
        code: course.code,
        title: course.title,
        classroom: division
      },
      students
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Process Full Classroom Photo and Record Attendance
exports.processClassroomAttendance = async (req, res) => {
  try {
    if (req.user.role !== 'teacher') {
      return res.status(403).json({ success: false, message: 'Only assigned teachers can submit attendance.' });
    }

    const teacherId = req.user._id;
    const { courseId, classroom, notes, timeSlot, division, teacherPhoto } = req.body;

    if (!courseId) {
      return res.status(400).json({ success: false, message: 'Course ID is required' });
    }

    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    const course = await Course.findOne({
      _id: courseId,
      teacher: teacherId,
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(actorType)
    }).select('section branch semester standard pucYear pucDept').lean();
    if (!course) {
      return res.status(403).json({ success: false, message: 'You are not assigned to this course in your institution.' });
    }

    // ── Timetable-based attendance window enforcement ─────────────────────────
    const windowCheck = await checkAttendanceWindow(teacherId, courseId, timeSlot, division, actorType);
    if (!windowCheck.allowed) {
      return res.status(403).json({
        success: false,
        message: windowCheck.reason,
        locked: true
      });
    }

    let photoUrl = '';
    let teacherPhotoUrl = req.body.teacherPhotoUrl || teacherPhoto || '';

    const uploadedPhotos = [
      ...(req.file ? [{ ...req.file, fieldname: req.file.fieldname || 'classroomPhoto' }] : []),
      ...(Array.isArray(req.files)
        ? req.files
        : Object.values(req.files || {}).flat())
    ];
    // Upload all files in parallel instead of sequentially
    await Promise.all(uploadedPhotos.map(async file => {
      const uploadedUrl = await saveUploadedFile(file, 'classroom');
      if (file.fieldname === 'teacherPhoto') teacherPhotoUrl = uploadedUrl;
      else photoUrl = uploadedUrl;
    }));
    if (!photoUrl) {
      photoUrl = req.body.classroomPhotoUrl || req.body.classroomPhoto || '';
    }
    // Only fetch teacher profile image when no photo was sent at all
    if (!teacherPhotoUrl) {
      const teacher = await User.findById(teacherId).select('profileImage').lean();
      teacherPhotoUrl = teacher?.profileImage || '';
    }

    // Fetch enrolled students
    const scheduledDivision = windowCheck.slot.division || course.section;
    const enrolledStudents = await User.find(getCourseRosterFilter(course, tenantAdminId, actorType, scheduledDivision))
      .select('name usn section division profileImage profileAngles faceDescriptor faceDescriptorVariants learnedDeepFaceVariants profileDeepFaceVariants deepFaceProfileSignature rejectedDeepFaceVariants humanFaceDescriptor humanFaceDescriptorVariants faceppToken')
      .lean();
    if (enrolledStudents.length === 0) {
      return res.status(400).json({ success: false, message: 'This course has no students in its assigned section.' });
    }

    // Parse detected faces payload from client (if face-api processed on browser or provided)
    let clientDetections = [];
    if (req.body.detections) {
      try {
        clientDetections = typeof req.body.detections === 'string' ? JSON.parse(req.body.detections) : req.body.detections;
      } catch (e) {
        clientDetections = [];
      }
    }

    // Parse any manual overrides provided by the teacher
    let manualOverrides = {};
    if (req.body.manualOverrides) {
      try {
        manualOverrides = typeof req.body.manualOverrides === 'string' ? JSON.parse(req.body.manualOverrides) : req.body.manualOverrides;
      } catch (e) {
        manualOverrides = {};
      }
    }

    // Execute Face Matching using Face++ API Engine
    let matchedResults;
    if (clientDetections.length > 0) {
      const matchedIds = clientDetections
        .filter(d => (d.isMatch || d.matched) && d.student)
        .map(d => (d.student._id || d.student.id || d.student).toString());
      matchedResults = {
        detections: clientDetections,
        matchedStudentIds: matchedIds
      };
    } else if (photoUrl) {
      matchedResults = await deepfaceService.matchClassroomPhoto(photoUrl, enrolledStudents, {
        courseId: course._id.toString(),
        division: scheduledDivision
      });
    } else {
      matchedResults = { detections: [], matchedStudentIds: [] };
    }

    const matchedIdsSet = new Set(matchedResults.matchedStudentIds || []);

    // Build attendance records for all enrolled students
    const records = enrolledStudents.map(student => {
      const studentIdStr = student._id.toString();
      const isMatched = matchedIdsSet.has(studentIdStr);
      
      const detection = matchedResults.detections.find(
        d => (d.matched || d.isMatch) && d.student && (d.student._id || d.student.id || d.student).toString() === studentIdStr
      );

      const hasManualOverride = manualOverrides[studentIdStr] !== undefined;
      const finalStatus = hasManualOverride 
        ? manualOverrides[studentIdStr] 
        : (isMatched ? 'Present' : 'Absent');

      return {
        student: student._id,
        usn: student.usn,
        name: student.name,
        status: finalStatus,
        confidence: detection ? detection.confidence : (isMatched ? 93.5 : 0),
        detectedBox: detection ? (detection.box || detection.detectedBox || { x: 0, y: 0, width: 0, height: 0 }) : { x: 0, y: 0, width: 0, height: 0 },
        isManuallyOverridden: hasManualOverride
      };
    });

    const totalEnrolled = records.length;
    const totalPresent = records.filter(r => r.status === 'Present').length;
    const totalAbsent = totalEnrolled - totalPresent;
    const attendancePercentage = totalEnrolled > 0 ? Math.round((totalPresent / totalEnrolled) * 100) : 0;

    const newSession = new AttendanceSession({
      course: course._id,
      teacher: teacherId,
      institutionType: actorType,
      division: scheduledDivision || '',
      classroom: classroom || 'Class Room: AS-11',
      sessionDate: new Date(),
      timeSlot: windowCheck.slot.timeSlot,
      classPhoto: photoUrl,
      teacherPhoto: teacherPhotoUrl || '/logo.jpg',
      teacherAttendanceStatus: 'Present',
      detectedFacesCount: matchedResults.detections.length,
      matchedStudentsCount: matchedIdsSet.size,
      records,
      totalEnrolled,
      totalPresent,
      totalAbsent,
      attendancePercentage,
      status: 'Finalized',
      notes: notes || ''
    });

    await newSession.save();

    // Run post-save updates in parallel — don't block the response on these
    const presentRecords = records.filter(rec => rec.status === 'Present');
    await Promise.all([
      presentRecords.length > 0
        ? User.bulkWrite(presentRecords.map(rec => ({
            updateOne: {
              filter: { _id: rec.student },
              update: { $set: { lastConfidenceScore: rec.confidence, photoUpdateRequired: rec.confidence < 70 } }
            }
          })), { ordered: false })
        : Promise.resolve(),
      Course.findByIdAndUpdate(course._id, { $inc: { totalClassesHeld: 1 } })
    ]);

    return res.status(201).json({
      success: true,
      message: `Attendance processed successfully! ${totalPresent} out of ${totalEnrolled} students marked present.`,
      session: newSession,
      detections: matchedResults.detections
    });
  } catch (error) {
    console.error('Error processing classroom attendance:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get Teacher's Past Attendance Sessions
exports.getTeacherSessions = async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { courseId, semester, division } = req.query;
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }

    if (courseId && !/^[a-f\d]{24}$/i.test(courseId)) {
      return res.status(400).json({ success: false, message: 'Invalid subject filter.' });
    }
    const semesterNumber = semester ? Number(semester) : null;
    if (semester && (!Number.isInteger(semesterNumber) || semesterNumber < 1)) {
      return res.status(400).json({ success: false, message: 'Invalid semester filter.' });
    }

    const courseFilter = {
      teacher: teacherId,
      createdByAdmin: tenantAdminId
    };
    if (courseId) courseFilter._id = courseId;
    if (semesterNumber) courseFilter.semester = semesterNumber;
    const teacherCourseIds = await Course.find(courseFilter).distinct('_id');
    const query = { teacher: teacherId, course: { $in: teacherCourseIds } };
    const normalizedDivision = String(division || '').trim().toUpperCase();
    if (normalizedDivision) query.division = normalizedDivision;

    const sessions = await AttendanceSession.find(query)
      .select('course teacher division classroom sessionDate timeSlot attendancePercentage totalPresent totalEnrolled totalAbsent classPhoto records._id records.usn records.name records.status records.confidence records.isManuallyOverridden')
      .populate('course', 'code title semester')
      .populate('teacher', 'name')
      .sort({ sessionDate: -1 })
      .limit(25)
      .lean();

    return res.json({ success: true, sessions });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get Single Attendance Session Detail
exports.getSessionById = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const session = await AttendanceSession.findById(sessionId)
      .populate('course', 'code title department semester')
      .populate('teacher', 'name teacherId email')
      .populate('records.student', 'name usn department profileImage');

    if (!session) {
      return res.status(404).json({ success: false, message: 'Attendance session not found' });
    }
    const tenantAdminId = getTenantAdminId(req.user);
    const courseOwned = tenantAdminId &&
      await Course.exists({ _id: session.course?._id, createdByAdmin: tenantAdminId });
    const canRead = Boolean(courseOwned) && (
      (req.user.role === 'teacher' &&
        session.teacher?._id?.toString() === req.user._id.toString() &&
        isSameInstitution(session, req.user)) ||
      (req.user.role === 'admin' && isSameInstitution(session, req.user))
    );
    if (!canRead) {
      return res.status(403).json({ success: false, message: 'Attendance session access denied.' });
    }

    return res.json({ success: true, session });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Manual Override / Update Attendance Status for a Student
exports.updateStudentRecord = async (req, res) => {
  try {
    const { sessionId, studentId } = req.params;
    const { status } = req.body;

    if (!['Present', 'Absent'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Status must be Present or Absent' });
    }

    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    const session = await AttendanceSession.findById(sessionId);
    if (!session) {
      return res.status(404).json({ success: false, message: 'Session not found' });
    }
    const courseOwned = await Course.exists({ _id: session.course, createdByAdmin: tenantAdminId });
    const canUpdate = Boolean(courseOwned) && (
      (req.user.role === 'teacher' &&
        session.teacher.toString() === req.user._id.toString() &&
        isSameInstitution(session, req.user)) ||
      (req.user.role === 'admin' && isSameInstitution(session, req.user))
    );
    if (!canUpdate) {
      return res.status(403).json({ success: false, message: 'Attendance session access denied.' });
    }

    const record = session.records.find(r => r.student.toString() === studentId);
    if (!record) {
      return res.status(404).json({ success: false, message: 'Student record not found in this session' });
    }

    record.status = status;
    record.isManuallyOverridden = true;

    // Recalculate summary totals
    session.totalPresent = session.records.filter(r => r.status === 'Present').length;
    session.totalAbsent = session.totalEnrolled - session.totalPresent;
    session.attendancePercentage = session.totalEnrolled > 0 
      ? Math.round((session.totalPresent / session.totalEnrolled) * 100) 
      : 0;

    await session.save();

    return res.json({
      success: true,
      message: `Updated ${record.name}'s status to ${status}`,
      session
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Export Attendance Report as CSV format
exports.exportAttendanceCSV = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const session = await AttendanceSession.findById(sessionId)
      .populate('course', 'code title')
      .populate('teacher', 'name');

    if (!session) {
      return res.status(404).json({ success: false, message: 'Session not found' });
    }
    const tenantAdminId = getTenantAdminId(req.user);
    const courseOwned = tenantAdminId &&
      await Course.exists({ _id: session.course?._id, createdByAdmin: tenantAdminId });
    const canExport = Boolean(courseOwned) && (
      (req.user.role === 'teacher' &&
        session.teacher?._id?.toString() === req.user._id.toString() &&
        isSameInstitution(session, req.user)) ||
      (req.user.role === 'admin' && isSameInstitution(session, req.user))
    );
    if (!canExport) {
      return res.status(403).json({ success: false, message: 'Attendance session access denied.' });
    }

    let csv = `MetricsEdu - Smart Classroom Attendance Report\r\n`;
    csv += `Course: ${session.course ? session.course.code + ' - ' + session.course.title : 'N/A'}\r\n`;
    csv += `Teacher: ${session.teacher ? session.teacher.name : 'N/A'}\r\n`;
    csv += `Date: ${new Date(session.sessionDate).toLocaleDateString()}\r\n`;
    csv += `Classroom: ${session.classroom}\r\n`;
    csv += `Total Enrolled: ${session.totalEnrolled}, Present: ${session.totalPresent}, Absent: ${session.totalAbsent}, Percentage: ${session.attendancePercentage}%\r\n\r\n`;
    csv += `Sl No,USN,Student Name,Status,Match Confidence,Manual Override\r\n`;

    session.records.forEach((rec, idx) => {
      csv += `${idx + 1},${rec.usn},"${rec.name}",${rec.status},${rec.confidence}%,${rec.isManuallyOverridden ? 'Yes' : 'No'}\r\n`;
    });

    res.header('Content-Type', 'text/csv');
    res.attachment(`Attendance_${session.course ? session.course.code : 'Session'}_${Date.now()}.csv`);
    return res.send(csv);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Check attendance window for a specific course (called by teacher dashboard on load)
exports.checkWindowForCourse = async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { courseId } = req.params;
    const tenantAdminId = getTenantAdminId(req.user);
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const course = await Course.findOne({
      _id: courseId,
      teacher: teacherId,
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(actorType)
    }).select('_id').lean();
    if (!tenantAdminId || !course) {
      return res.status(403).json({ success: false, message: 'You are not assigned to this course.' });
    }

    const windowCheck = await checkAttendanceWindow(
      teacherId,
      courseId,
      req.query.timeSlot,
      req.query.division,
      actorType
    );
    return res.json({
      success: true,
      ...windowCheck,
      activeSlot: windowCheck.slot
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── Per-student attendance summary (for teacher/admin marks overview) ───────
// Returns attendance % per course for a single student.
exports.getStudentAttendanceSummary = async (req, res) => {
  try {
    const { studentId } = req.params;
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership required.' });

    // Verify the student belongs to this institution
    const student = await User.findOne({ _id: studentId, role: 'student', createdByAdmin: tenantAdminId })
      .select('name usn branch semester section division standard pucYear institutionType')
      .lean();
    if (!student) return res.status(404).json({ success: false, message: 'Student not found.' });

    // All classroom sessions that contain this student
    const sessions = await AttendanceSession.find({
      'records.student': studentId,
      course: { $exists: true }
    })
      .select('course sessionDate records.student records.status')
      .populate('course', 'code title')
      .lean();

    // Aggregate by course
    const byCourse = new Map();
    for (const session of sessions) {
      const cid  = session.course?._id?.toString();
      if (!cid) continue;
      if (!byCourse.has(cid)) {
        byCourse.set(cid, {
          courseId:  cid,
          code:  session.course?.code  || '',
          title: session.course?.title || '',
          held:  0,
          present: 0
        });
      }
      const rec = session.records?.find(r => r.student?.toString() === studentId);
      if (rec) {
        byCourse.get(cid).held++;
        if (rec.status === 'Present') byCourse.get(cid).present++;
      }
    }

    // Also include online class attendance
    const OnlineClass = require('../models/OnlineClass');
    const onlineClasses = await OnlineClass.find({
      'attendees.student': studentId,
      status: { $in: ['active', 'ended'] }
    }).select('course courseCode courseTitle attendees').lean();

    for (const oc of onlineClasses) {
      const cid = oc.course?.toString();
      if (!cid) continue;
      if (!byCourse.has(cid)) {
        byCourse.set(cid, { courseId: cid, code: oc.courseCode || '', title: oc.courseTitle || '', held: 0, present: 0 });
      }
      const att = oc.attendees?.find(a => a.student?.toString() === studentId);
      if (att) {
        byCourse.get(cid).held++;
        if (att.attendedEightyPercent) byCourse.get(cid).present++;
      }
    }

    const courses = Array.from(byCourse.values()).map(c => ({
      ...c,
      absent:     c.held - c.present,
      percentage: c.held > 0 ? Math.round((c.present / c.held) * 100) : null
    }));

    const totalHeld    = courses.reduce((s, c) => s + c.held, 0);
    const totalPresent = courses.reduce((s, c) => s + c.present, 0);
    const overall      = totalHeld > 0 ? Math.round((totalPresent / totalHeld) * 100) : null;

    return res.json({
      success: true,
      student: { id: studentId, name: student.name, usn: student.usn },
      courses,
      overall,
      totalHeld,
      totalPresent
    });
  } catch (error) {
    console.error('getStudentAttendanceSummary error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
// Aggregates all classroom + online sessions for a course into a student × date matrix.
// Query params: division, month (YYYY-MM to filter), adminView (skip teacher filter)
exports.getAttendanceRegister = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { division, month } = req.query;
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership required.' });

    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const courseFilter = {
      _id: courseId,
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(actorType)
    };
    // Teachers only see courses they are assigned to
    if (req.user.role === 'teacher') courseFilter.teacher = req.user._id;

    const course = await Course.findOne(courseFilter)
      .select('code title branch semester standard pucYear pucDept section teacher')
      .populate('teacher', 'name')
      .lean();
    if (!course) return res.status(404).json({ success: false, message: 'Course not found.' });

    const div = String(division || course.section || '').toUpperCase();

    // Build date range filter for month if provided
    let dateFilter = {};
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      const [yr, mo] = month.split('-').map(Number);
      dateFilter = {
        sessionDate: {
          $gte: new Date(yr, mo - 1, 1),
          $lt:  new Date(yr, mo, 1)
        }
      };
    }

    const sessionQuery = { course: courseId, ...dateFilter };
    if (div) sessionQuery.division = div;
    const sessions = await AttendanceSession.find(sessionQuery)
      .select('sessionDate timeSlot division classroom records totalPresent totalEnrolled')
      .lean();

    const OnlineClass = require('../models/OnlineClass');
    // Only include OnlineClass records that haven't already generated an AttendanceSession (prevents double-counting)
    const onlineQuery = {
      course: courseId,
      status: { $in: ['active', 'ended'] },
      attendanceProcessed: { $ne: true },
      attendanceSessionId: null
    };
    if (div) onlineQuery.division = div;
    if (month && dateFilter.sessionDate) {
      onlineQuery.startedAt = { $gte: dateFilter.sessionDate.$gte, $lt: dateFilter.sessionDate.$lt };
    }
    const onlineSessions = await OnlineClass.find(onlineQuery)
      .select('startedAt endedAt participants attendees division courseTitle')
      .lean();

    // Build roster
    const studentMap = new Map();
    for (const s of sessions)
      for (const r of (s.records || [])) {
        const sid = r.student?.toString();
        if (sid && !studentMap.has(sid)) studentMap.set(sid, { name: r.name || '', usn: r.usn || '' });
      }
    for (const os of onlineSessions)
      for (const a of (os.participants || os.attendees || [])) {
        const sid = a.student?.toString();
        if (sid && !studentMap.has(sid)) studentMap.set(sid, { name: a.name || '', usn: a.usn || '' });
      }

    // Build date columns with isoMonth for grouping
    const dateColumns = sessions.map(s => {
      const d = new Date(s.sessionDate);
      const isOnline = s.classroom === 'WebRTC Online Class';
      return {
        key:         s._id.toString(),
        date:        d,
        isoMonth:    `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`,
        monthLabel:  d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
        label:       d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
        timeSlot:    isOnline ? 'Online' : (s.timeSlot || ''),
        type:        isOnline ? 'online' : 'classroom',
        totalPresent:  s.totalPresent || 0,
        totalEnrolled: s.totalEnrolled || 0
      };
    });
    for (const os of onlineSessions) {
      const d = new Date(os.startedAt || os.endedAt);
      const parts = os.participants || os.attendees || [];
      dateColumns.push({
        key:         os._id.toString(),
        date:        d,
        isoMonth:    `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`,
        monthLabel:  d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
        label:       d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
        timeSlot:    'Online',
        type:        'online',
        totalPresent:  parts.filter(a => a.attendedEightyPercent).length,
        totalEnrolled: parts.length
      });
    }
    dateColumns.sort((a, b) => a.date - b.date);

    // Build matrix
    const matrix = {};
    for (const [sid] of studentMap) matrix[sid] = {};
    for (const s of sessions) {
      const key = s._id.toString();
      for (const r of (s.records || [])) {
        const sid = r.student?.toString();
        if (sid) { matrix[sid] = matrix[sid] || {}; matrix[sid][key] = r.status === 'Present' ? 'P' : 'A'; }
      }
    }
    for (const os of onlineSessions) {
      const key = os._id.toString();
      for (const a of (os.participants || os.attendees || [])) {
        const sid = a.student?.toString();
        if (sid) { matrix[sid] = matrix[sid] || {}; matrix[sid][key] = a.attendedEightyPercent ? 'P' : 'A'; }
      }
    }

    // Build student rows — totals use ALL sessions (not just the filtered month)
    // so the % is always semester-wide
    const allSessionsQuery = { course: courseId };
    if (div) allSessionsQuery.division = div;
    const allSessions = month
      ? await AttendanceSession.find(allSessionsQuery).select('records').lean()
      : sessions;
    const allOnlineQuery = {
      course: courseId,
      status: { $in: ['active', 'ended'] },
      attendanceProcessed: { $ne: true },
      attendanceSessionId: null
    };
    if (div) allOnlineQuery.division = div;
    const allOnline = month
      ? await OnlineClass.find(allOnlineQuery).select('participants attendees').lean()
      : onlineSessions;

    // Full-semester totals per student
    const totalHeldAll   = allSessions.length + allOnline.length;
    const presentAllMap  = new Map();
    for (const s of allSessions)
      for (const r of (s.records || []))
        if (r.status === 'Present') presentAllMap.set(r.student?.toString(), (presentAllMap.get(r.student?.toString()) || 0) + 1);
    for (const os of allOnline)
      for (const a of (os.participants || os.attendees || []))
        if (a.attendedEightyPercent) presentAllMap.set(a.student?.toString(), (presentAllMap.get(a.student?.toString()) || 0) + 1);

    const students = [];
    for (const [sid, info] of studentMap) {
      const row          = matrix[sid] || {};
      const monthPresent = Object.values(row).filter(v => v === 'P').length;
      const monthTotal   = dateColumns.length;
      const semPresent   = presentAllMap.get(sid) || monthPresent;
      const semTotal     = totalHeldAll || monthTotal;
      const percentage   = semTotal > 0 ? Math.round((semPresent / semTotal) * 100) : 0;
      students.push({
        id: sid, name: info.name, usn: info.usn,
        attendance: row,
        totalPresent:  semPresent,
        totalClasses:  semTotal,
        monthPresent,
        monthTotal,
        percentage
      });
    }
    students.sort(compareStudentUsn);

    // Available months for the filter dropdown
    const monthsSet = new Map();
    for (const col of dateColumns) {
      if (!monthsSet.has(col.isoMonth)) monthsSet.set(col.isoMonth, col.monthLabel);
    }
    // Also scan ALL sessions for month options even when filtered
    const allMonthsSet = new Map(monthsSet);
    if (month) {
      const allCols = await AttendanceSession.find(allSessionsQuery).select('sessionDate').lean();
      for (const s of allCols) {
        const d = new Date(s.sessionDate);
        const k = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
        if (!allMonthsSet.has(k)) allMonthsSet.set(k, d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }));
      }
    }
    const availableMonths = Array.from(allMonthsSet.entries())
      .map(([k, v]) => ({ value: k, label: v }))
      .sort((a, b) => a.value.localeCompare(b.value));

    return res.json({
      success:         true,
      course:          { id: course._id, code: course.code, title: course.title, teacher: course.teacher?.name || '' },
      division:        div,
      dateColumns,
      students,
      availableMonths,
      selectedMonth:   month || null
    });
  } catch (error) {
    console.error('getAttendanceRegister error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Real-Time DeepFace API Classroom Analysis
exports.analyzeClassroomDeepFace = async (req, res) => {
  try {
    const { courseId, division, timeSlot, imagePreview } = req.body;
    const teacherId = req.user._id;
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);

    if (!courseId) {
      return res.status(400).json({ success: false, message: 'Course ID is required' });
    }

    const course = await Course.findOne({
      _id: courseId,
      teacher: teacherId,
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(actorType)
    }).select('section branch semester standard pucYear pucDept').lean();

    if (!course) {
      return res.status(403).json({ success: false, message: 'You are not assigned to this course.' });
    }

    const windowCheck = await checkAttendanceWindow(teacherId, courseId, timeSlot, division, actorType);
    if (!windowCheck.allowed) {
      return res.status(403).json({
        success: false,
        message: windowCheck.reason,
        locked: true
      });
    }

    const scheduledDivision = windowCheck.slot.division || course.section;
    const enrolledStudents = await User.find(
      getCourseRosterFilter(course, tenantAdminId, actorType, scheduledDivision)
    ).select('name usn section division profileImage profileAngles faceDescriptor faceDescriptorVariants learnedDeepFaceVariants profileDeepFaceVariants deepFaceProfileSignature rejectedDeepFaceVariants humanFaceDescriptor humanFaceDescriptorVariants').lean();

    let photoToProcess = imagePreview;
    let uploadedBuffer = null;
    if (req.file?.buffer) {
      uploadedBuffer = req.file.buffer;
    } else if (req.files) {
      const allFiles = Array.isArray(req.files) ? req.files : Object.values(req.files).flat();
      if (allFiles.length > 0 && allFiles[0]?.buffer) {
        uploadedBuffer = allFiles[0].buffer;
      }
    }

    if (uploadedBuffer) {
      photoToProcess = uploadedBuffer;
    } else if (!photoToProcess) {
      return res.status(400).json({ success: false, message: 'A classroom photo is required.' });
    }

    const matchResult = await deepfaceService.matchClassroomPhoto(photoToProcess, enrolledStudents, {
      courseId: course._id.toString(),
      division: scheduledDivision
    });

    return res.json({
      success: matchResult.success !== false,
      unavailable: Boolean(matchResult.unavailable),
      engine: 'DeepFace',
      message: matchResult.message || '',
      courseId,
      photoUrl: typeof photoToProcess === 'string' ? photoToProcess : '',
      detections: matchResult.detections || [],
      matchedCount: matchResult.matchedCount || 0,
      totalFaces: matchResult.totalFaces || 0
    });
  } catch (error) {
    console.error('DeepFace classroom analysis error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── Admin: list all courses for register (sem/div/sub filter) ───────────────
exports.getAdminRegisterCourses = async (req, res) => {
  try {
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Admin access required.' });
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const { semester, division, branch, standard, pucYear } = req.query;

    const filter = {
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(actorType)
    };
    if (semester) filter.semester = Number(semester);
    if (branch)   filter.branch   = branch;
    if (standard) filter.standard = standard;
    if (pucYear)  filter.pucYear  = pucYear;

    const rawCourses = await Course.find(filter)
      .select('code title branch semester standard pucYear pucDept section teacher')
      .populate('teacher', 'name')
      .sort({ semester: 1, code: 1 })
      .lean();

    return res.json({ success: true, courses: dedupCourses(rawCourses) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
