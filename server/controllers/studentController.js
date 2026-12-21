const User = require('../models/User');
const AttendanceSession = require('../models/AttendanceSession');
const Course = require('../models/Course');
const OnlineClass = require('../models/OnlineClass');
const Timetable = require('../models/Timetable');
const { getStudentCohortFilter, dedupCourses } = require('../config/institutions');
const { saveUploadedFile } = require('../services/uploadService');
const deepfaceService = require('../services/deepfaceService');
const emailService = require('../services/emailService');
const profilePhotoOtpService = require('../services/profilePhotoOtpService');

// Teacher-triggered descriptor learning: appends a new 128D variant extracted from
// a classroom photo to a student's faceDescriptorVariants. Called after a manual
// override so the system recognises that face pose in future scans.
exports.learnDescriptor = async (req, res) => {
  try {
    if (!['teacher', 'admin'].includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Only teachers can submit face learning data.' });
    }

    const { studentId, descriptor, faceCropBase64, action } = req.body;
    if (!studentId) return res.status(400).json({ success: false, message: 'studentId is required.' });

    // Accept a single descriptor OR an array of descriptors
    let rawDescriptors = descriptor;
    if (!Array.isArray(rawDescriptors)) rawDescriptors = [];
    // Detect if it's a flat 128D array (single) or array-of-arrays (multiple)
    if (rawDescriptors.length > 0 && typeof rawDescriptors[0] === 'number') {
      rawDescriptors = [rawDescriptors]; // wrap single into array
    }

    const parsedDescriptors = rawDescriptors
      .map(d => {
        try { return (typeof d === 'string' ? JSON.parse(d) : d).map(Number); } catch { return null; }
      })
      .filter(d => Array.isArray(d) && d.length === 128 && d.every(Number.isFinite));

    if (parsedDescriptors.length === 0 && !faceCropBase64) {
      return res.status(400).json({ success: false, message: 'No valid 128D descriptors or face crop provided.' });
    }

    // Verify student belongs to the same institution as the teacher
    const { getTenantAdminId } = require('../config/institutions');
    const tenantAdminId = getTenantAdminId(req.user);
    const student = await User.findOne({
      _id: studentId,
      role: 'student',
      ...(tenantAdminId ? { createdByAdmin: tenantAdminId } : {})
    }).select('faceDescriptorVariants faceDescriptor learnedDeepFaceVariants faceRegistered name').lean();

    if (!student) return res.status(404).json({ success: false, message: 'Student not found.' });

    if (action === 'reject') {
      let embedding = null;
      if (typeof faceCropBase64 === 'string') {
        const reps = await deepfaceService.represent(faceCropBase64, { detector_backend: 'retinaface' });
        if (reps?.length === 1 && reps[0].embedding?.length === 512) embedding = reps[0].embedding;
      }
      const pushes = {};
      if (parsedDescriptors.length) pushes.rejectedFaceDescriptors = { $each: parsedDescriptors.slice(0, 4), $slice: -32 };
      if (embedding) pushes.rejectedDeepFaceVariants = { $each: [embedding], $slice: -32 };
      if (!Object.keys(pushes).length) {
        return res.status(422).json({ success: false, message: 'Could not extract a face to remember this correction.' });
      }
      await User.updateOne({ _id: studentId }, { $push: pushes });
      return res.json({ success: true, learned: true, message: 'Wrong match remembered.' });
    }

    // Deduplicate: only add descriptors sufficiently different from all existing variants
    const existing = [
      ...(student.faceDescriptorVariants || []),
      ...(student.faceDescriptor?.length === 128 ? [student.faceDescriptor] : [])
    ].filter(v => Array.isArray(v) && v.length === 128);

    let updatedVariants = [...(student.faceDescriptorVariants || [])];
    const addedVariants = [];
    let addedCount = 0;

    for (const parsed of parsedDescriptors) {
      const isDuplicate = [...existing, ...updatedVariants].some(v => {
        if (!Array.isArray(v) || v.length !== 128) return false;
        let s = 0;
        for (let i = 0; i < 128; i++) { const d = parsed[i] - v[i]; s += d * d; }
        return Math.sqrt(s) < 0.08;
      });
      if (isDuplicate) continue;

      // Cap at 30 variants total — drop oldest if over limit
      if (updatedVariants.length >= 30) {
        updatedVariants = updatedVariants.slice(updatedVariants.length - 29);
      }
      updatedVariants.push(parsed);
      addedVariants.push(parsed);
      addedCount++;
    }

    // Also extract & store 512D DeepFace embedding from the face crop if DeepFace is online
    let updatedDeepFaceVariants = [...(student.learnedDeepFaceVariants || [])];
    let deepfaceAdded = 0;
    let deepfaceVerified = false;
    let addedDeepFace = null;
    if (faceCropBase64 && typeof faceCropBase64 === 'string') {
      try {
        const reps = await deepfaceService.represent(faceCropBase64, { detector_backend: 'retinaface' });
        const emb = reps?.length === 1 ? reps[0]?.embedding : null;
        deepfaceVerified = Array.isArray(emb) && emb.length === 512 && emb.every(Number.isFinite);
        if (Array.isArray(emb) && emb.length === 512 && emb.every(Number.isFinite) &&
            !updatedDeepFaceVariants.some(v => v.length === 512 && deepfaceService.cosineDistance(v, emb) < 0.01)) {
          if (updatedDeepFaceVariants.length >= 16) {
            updatedDeepFaceVariants = updatedDeepFaceVariants.slice(updatedDeepFaceVariants.length - 15);
          }
          updatedDeepFaceVariants.push(emb);
          addedDeepFace = emb;
          deepfaceAdded++;
        }
      } catch {}
    }

    if (addedCount === 0 && deepfaceAdded === 0) {
      return res.json({
        success: true,
        learned: false,
        deepfaceAdded,
        deepfaceVerified,
        message: 'All descriptors already represented in stored variants.',
        variantCount: updatedVariants.length,
        faceDescriptorVariants: updatedVariants
      });
    }

    const pushes = {};
    if (addedVariants.length) pushes.faceDescriptorVariants = { $each: addedVariants, $slice: -30 };
    if (addedDeepFace) pushes.learnedDeepFaceVariants = { $each: [addedDeepFace], $slice: -16 };
    const saved = await User.findByIdAndUpdate(studentId, {
      $push: pushes, $set: { faceRegistered: true }
    }, { new: true }).select('faceDescriptorVariants').lean();
    if (!saved) return res.status(404).json({ success: false, message: 'Student not found.' });
    updatedVariants = saved.faceDescriptorVariants || [];

    console.info(`[Face Learning] Added ${addedCount} 128D + ${deepfaceAdded} 512D variant(s) for student ${studentId} (${student.name}).`);
    return res.json({
      success: true,
      learned: true,
      deepfaceAdded,
      deepfaceVerified,
      variantCount: updatedVariants.length,
      faceDescriptorVariants: updatedVariants
    });
  } catch (error) {
    console.error('learnDescriptor error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Register or Update Student Face Profile (128D neural descriptor + optional DeepFace embedding)
exports.registerFace = async (req, res) => {
  try {
    const studentId = req.user._id;
    const { faceDescriptor, faceDescriptorVariants, humanFaceDescriptor, humanFaceDescriptorVariants, facePhotoBase64 } = req.body;
    let profileImagePath = req.body.profileImageUrl || '';
    let confidenceScore = 98;

    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Choose a JPEG, PNG, or WebP profile photo.' });
    }
    const verifiedUser = await profilePhotoOtpService.consumeVerifiedProfilePhotoOtp(studentId);
    if (!verifiedUser) {
      return res.status(403).json({ success: false, message: 'Verify the OTP sent to your registered email before changing your profile photo.' });
    }

    if (req.file) {
      profileImagePath = await saveUploadedFile(req.file, 'students');
    }

    // Parse 128D descriptor extracted on client (or provided directly)
    let parsedDescriptor = [];
    if (typeof faceDescriptor === 'string' && faceDescriptor.trim()) {
      try {
        parsedDescriptor = JSON.parse(faceDescriptor);
      } catch (e) {
        parsedDescriptor = [];
      }
    } else if (Array.isArray(faceDescriptor)) {
      parsedDescriptor = faceDescriptor;
    }

    let parsedVariants = [];
    if (typeof faceDescriptorVariants === 'string' && faceDescriptorVariants.trim()) {
      try {
        parsedVariants = JSON.parse(faceDescriptorVariants);
      } catch {
        parsedVariants = [];
      }
    } else if (Array.isArray(faceDescriptorVariants)) {
      parsedVariants = faceDescriptorVariants;
    }
    parsedVariants = parsedVariants
      .filter(descriptor => Array.isArray(descriptor) && descriptor.length === 128)
      .map(descriptor => descriptor.map(Number))
      .filter(descriptor => descriptor.every(Number.isFinite));

    let parsedHumanDescriptor = [];
    if (typeof humanFaceDescriptor === 'string' && humanFaceDescriptor.trim()) {
      try {
        parsedHumanDescriptor = JSON.parse(humanFaceDescriptor);
      } catch {
        parsedHumanDescriptor = [];
      }
    } else if (Array.isArray(humanFaceDescriptor)) {
      parsedHumanDescriptor = humanFaceDescriptor;
    }

    let parsedHumanVariants = [];
    if (typeof humanFaceDescriptorVariants === 'string' && humanFaceDescriptorVariants.trim()) {
      try {
        parsedHumanVariants = JSON.parse(humanFaceDescriptorVariants);
      } catch {
        parsedHumanVariants = [];
      }
    } else if (Array.isArray(humanFaceDescriptorVariants)) {
      parsedHumanVariants = humanFaceDescriptorVariants;
    }
    parsedHumanVariants = parsedHumanVariants
      .filter(descriptor => Array.isArray(descriptor) && descriptor.length >= 512)
      .map(descriptor => descriptor.map(Number))
      .filter(descriptor => descriptor.every(Number.isFinite));
    if (Array.isArray(parsedHumanDescriptor) && parsedHumanDescriptor.length < 512) {
      parsedHumanDescriptor = [];
    }

    // If no descriptor was sent and DeepFace Python API is online, extract 512D embedding
    if ((!parsedDescriptor || parsedDescriptor.length === 0)) {
      const photoInput = req.file?.buffer || facePhotoBase64 || profileImagePath;
      if (photoInput) {
        const reps = await deepfaceService.represent(photoInput);
        if (reps && reps.length > 0 && reps[0].embedding?.length > 0) {
          parsedDescriptor = reps[0].embedding;
          confidenceScore = Math.round((reps[0].face_confidence || 0.98) * 100);
        }
      }
    }

    const updateFields = {
      faceRegistered: true,
      faceDescriptor: parsedDescriptor,
      faceDescriptorVariants: parsedVariants,
      humanFaceDescriptor: parsedHumanDescriptor,
      humanFaceDescriptorVariants: parsedHumanVariants,
      faceRegisteredAt: new Date(),
      photoUpdateRequired: false,
      lastConfidenceScore: confidenceScore
    };

    if (profileImagePath) {
      updateFields.profileImage = profileImagePath;
      updateFields['profileAngles.front'] = profileImagePath;
    }

    const updatedStudent = await User.findByIdAndUpdate(
      studentId,
      { $set: updateFields },
      { new: true }
    );
    if (!updatedStudent) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }

    let notificationSent = true;
    let notificationSkipped = false;
    try {
      const result = await emailService.sendProfilePhotoUpdatedEmail({
        toEmail: updatedStudent.email,
        recipientName: updatedStudent.name,
        role: updatedStudent.role
      });
      notificationSent = !result.skipped;
      notificationSkipped = Boolean(result.skipped);
    } catch (error) {
      notificationSent = false;
      console.error('Student profile photo update email failed:', error.message);
    }

    return res.json({
      success: true,
      message: notificationSkipped
        ? 'Profile photo updated. Confirmation email skipped in Testing mode.'
        : notificationSent
          ? 'Profile photo updated and confirmation email sent.'
          : 'Profile photo updated, but the confirmation email could not be sent.',
      notificationSent,
      user: updatedStudent.toSafeObject()
    });
  } catch (error) {
    console.error('Face registration error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Register or Update Multi-Angle Student Face Profile (front, left, right, top, bottom)
exports.registerFaceAngles = async (req, res) => {
  try {
    const studentId = req.user._id;
    const ANGLE_KEYS = ['front', 'left', 'right', 'top', 'bottom'];
    const files = req.files || {};
    const uploadedAngles = ANGLE_KEYS.filter(angle => Array.isArray(files[angle]) && files[angle][0]);

    if (uploadedAngles.length === 0) {
      return res.status(400).json({ success: false, message: 'Upload at least one face angle photo (JPEG, PNG, or WebP).' });
    }

    const verifiedUser = await profilePhotoOtpService.consumeVerifiedProfilePhotoOtp(studentId);
    if (!verifiedUser) {
      return res.status(403).json({ success: false, message: 'Verify the OTP sent to your registered email before updating your face photos.' });
    }

    const existingStudent = await User.findById(studentId)
      .select('profileImage profileAngles faceDescriptor faceDescriptorVariants')
      .lean();
    if (!existingStudent) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }

    const nextAngles = {
      front: existingStudent.profileAngles?.front || existingStudent.profileImage || '',
      left: existingStudent.profileAngles?.left || '',
      right: existingStudent.profileAngles?.right || '',
      top: existingStudent.profileAngles?.top || '',
      bottom: existingStudent.profileAngles?.bottom || ''
    };

    await Promise.all(
      uploadedAngles.map(async angle => {
        const file = files[angle][0];
        nextAngles[angle] = await saveUploadedFile(file, 'students');
      })
    );

    const parse128 = (val) => {
      if (!val) return [];
      let arr = val;
      if (typeof val === 'string') {
        try { arr = JSON.parse(val); } catch { return []; }
      }
      return Array.isArray(arr) && arr.length === 128 && arr.every(Number.isFinite)
        ? arr.map(Number)
        : [];
    };

    let incomingPrimary = parse128(req.body.faceDescriptor);
    let incomingVariants = [];
    if (req.body.faceDescriptorVariants) {
      let raw = req.body.faceDescriptorVariants;
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw); } catch { raw = []; }
      }
      if (Array.isArray(raw)) {
        incomingVariants = raw.map(parse128).filter(v => v.length === 128);
      }
    }

    // Merge and deduplicate 128D descriptors (keep up to 24 across all 5 angles)
    const existing128 = parse128(existingStudent.faceDescriptor);
    const primaryDescriptor = incomingPrimary.length === 128
      ? incomingPrimary
      : (existing128.length === 128 ? existing128 : (incomingVariants[0] || []));

    const mergedVariants = [];
    const addIfDistinct = (vec) => {
      if (!Array.isArray(vec) || vec.length !== 128) return;
      const isDup = mergedVariants.some(e => {
        let s = 0;
        for (let i = 0; i < 128; i++) { const d = vec[i] - e[i]; s += d * d; }
        return Math.sqrt(s) < 0.05;
      });
      if (!isDup) mergedVariants.push(vec);
    };

    // Prioritize newly uploaded variants, then retain existing ones up to 24 total
    for (const v of incomingVariants) addIfDistinct(v);
    for (const v of (existingStudent.faceDescriptorVariants || [])) {
      if (mergedVariants.length >= 24) break;
      addIfDistinct(parse128(v));
    }

    const updateFields = {
      faceRegistered: true,
      profileAngles: nextAngles,
      faceDescriptor: primaryDescriptor,
      faceDescriptorVariants: mergedVariants.slice(0, 24),
      faceRegisteredAt: new Date(),
      photoUpdateRequired: false,
      lastConfidenceScore: 98
    };
    if (files.front?.[0] && nextAngles.front) {
      updateFields.profileImage = nextAngles.front;
    } else if (!existingStudent.profileImage && nextAngles.front) {
      updateFields.profileImage = nextAngles.front;
    }

    const updatedStudent = await User.findByIdAndUpdate(
      studentId,
      { $set: updateFields },
      { new: true }
    );
    if (!updatedStudent) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }

    // Send confirmation email in the background so saving does not block on SMTP
    emailService.sendProfilePhotoUpdatedEmail({
      toEmail: updatedStudent.email,
      recipientName: updatedStudent.name,
      role: updatedStudent.role
    }).catch(error => {
      console.error('Student multi-angle photo update email failed:', error.message);
    });

    return res.json({
      success: true,
      message: 'Multi-angle face photos updated successfully.',
      notificationSent: true,
      user: updatedStudent.toSafeObject()
    });
  } catch (error) {
    console.error('Multi-angle face registration error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Get Student Dashboard Metrics & Attendance Summary
exports.getStudentDashboard = async (req, res) => {
  try {
    const studentId = req.user._id;
    const student = req.user;
    if (!student.createdByAdmin) {
      return res.status(403).json({ success: false, message: 'Student is not assigned to an institution.' });
    }

    const studentDiv = String(student.division || student.section || 'A').trim().toUpperCase();
    const cohortCourseFilter = {
      ...getStudentCohortFilter(student),
      createdByAdmin: student.createdByAdmin
    };

    const [cohortCourses, recordedSessionCourseIds, unlinkedOnlineClasses] = await Promise.all([
      Course.find(cohortCourseFilter)
        .select('code title teacher section')
        .populate('teacher', 'name')
        .sort({ createdAt: 1, _id: 1 })
        .lean(),
      AttendanceSession.find({ 'records.student': studentId }).distinct('course'),
      OnlineClass.find({
        status: 'ended',
        attendanceSessionId: null,
        'participants.student': studentId
      })
        .select('course courseCode courseTitle teacher teacherName startedAt endedAt durationSeconds participants')
        .lean()
    ]);

    // Timetable documents belong to a tenant through their course reference.
    const timetableCourseIds = await Timetable.distinct('course', {
      course: { $in: cohortCourses.map(course => course._id) },
      division: studentDiv
    });
    const timetableSet = new Set(timetableCourseIds.map(id => id?.toString()).filter(Boolean));
    const recordedSet = new Set([
      ...recordedSessionCourseIds.map(id => id?.toString()).filter(Boolean),
      ...unlinkedOnlineClasses.map(oc => oc.course?.toString()).filter(Boolean)
    ]);

    const relevantRawCourses = cohortCourses.filter(c => {
      const cid = c._id.toString();
      const cSec = String(c.section || '').trim().toUpperCase();
      return cSec === studentDiv || timetableSet.has(cid) || recordedSet.has(cid);
    });
    const courses = dedupCourses(relevantRawCourses.length > 0 ? relevantRawCourses : cohortCourses);
    const subjectsByIdentity = new Map();
    const courseIdToIdentity = new Map();
    for (const course of courses) {
      const code = String(course.code || '').trim().toUpperCase();
      const title = String(course.title || '').trim().replace(/\s+/g, ' ');
      const identity = `${code}|${title.toLowerCase()}`;
      let subject = subjectsByIdentity.get(identity);
      if (!subject) {
        subject = {
          courseId: course._id,
          code,
          title,
          teacher: course.teacher,
          courseIds: []
        };
        subjectsByIdentity.set(identity, subject);
      } else if (!subject.teacher && course.teacher) {
        subject.teacher = course.teacher;
      }
      const cidStr = course._id.toString();
      subject.courseIds.push(cidStr);
      courseIdToIdentity.set(cidStr, identity);
    }

    const attendanceFilter = { 'records.student': studentId };
    const [attendanceByCourse, recentSessions] = await Promise.all([
      AttendanceSession.aggregate([
        { $match: attendanceFilter },
        { $unwind: '$records' },
        { $match: { 'records.student': studentId } },
        {
          $group: {
            _id: { course: '$course', session: '$_id' },
            status: { $first: '$records.status' }
          }
        },
        {
          $group: {
            _id: '$_id.course',
            totalHeld: { $sum: 1 },
            totalAttended: {
              $sum: { $cond: [{ $eq: ['$status', 'Present'] }, 1, 0] }
            }
          }
        }
      ]),
      AttendanceSession.find(attendanceFilter)
        .select({
          course: 1,
          teacher: 1,
          sessionDate: 1,
          classroom: 1,
          'records.$': 1
        })
        .populate('course', 'code title')
        .populate('teacher', 'name')
        .sort({ sessionDate: -1 })
        .limit(15)
        .lean()
    ]);

    const attendanceByCourseId = new Map(
      attendanceByCourse.map(item => [
        item._id.toString(),
        { totalHeld: item.totalHeld, totalAttended: item.totalAttended }
      ])
    );

    // Include ended online classes that haven't generated an AttendanceSession yet
    const extraOnlineLogs = [];
    for (const oc of unlinkedOnlineClasses) {
      const p = (oc.participants || []).find(part => part.student?.toString() === studentId.toString());
      if (!p) continue;
      const totalDur = Math.max(1, oc.durationSeconds || ((new Date(oc.endedAt || Date.now()) - new Date(oc.startedAt)) / 1000));
      const pct = Number.isFinite(p.attendancePercentage) && p.attendancePercentage > 0
        ? p.attendancePercentage
        : Math.min(100, Math.round(Math.min(1, (p.totalSecondsAttended || 0) / totalDur) * 100));
      const isPresent = Boolean(p.attendedEightyPercent) || pct >= 80;
      const cid = oc.course?.toString();
      if (cid) {
        const cur = attendanceByCourseId.get(cid) || { totalHeld: 0, totalAttended: 0 };
        cur.totalHeld += 1;
        if (isPresent) cur.totalAttended += 1;
        attendanceByCourseId.set(cid, cur);
      }
      extraOnlineLogs.push({
        sessionId: oc._id,
        date: oc.startedAt,
        courseCode: oc.courseCode || 'ONLINE',
        courseTitle: oc.courseTitle || 'Online Lecture',
        teacherName: oc.teacherName || 'Lecturer',
        classroom: 'WebRTC Online Class',
        status: isPresent ? 'Present' : 'Absent',
        confidence: pct
      });
    }

    const subjectBreakdown = Array.from(subjectsByIdentity.values()).map(subject => {
      const courseStats = subject.courseIds
        .map(courseId => attendanceByCourseId.get(courseId))
        .filter(Boolean);
      const totalHeld = courseStats.reduce((total, item) => total + item.totalHeld, 0);
      const totalAttended = courseStats.reduce((total, item) => total + item.totalAttended, 0);

      const percentage = totalHeld > 0 ? Math.round((totalAttended / totalHeld) * 100) : null;

      return {
        courseId: subject.courseId,
        code: subject.code,
        title: subject.title,
        teacher: subject.teacher ? subject.teacher.name : 'Faculty Member',
        totalHeld,
        totalAttended,
        totalAbsent: totalHeld - totalAttended,
        percentage,
        isLowAttendance: totalHeld > 0 && percentage < 75
      };
    });

    // Calculate overall stats (including any AttendanceSession for a course outside cohort list)
    let totalClasses = 0;
    let attendedClasses = 0;
    for (const [cid, stats] of attendanceByCourseId.entries()) {
      totalClasses += stats.totalHeld;
      attendedClasses += stats.totalAttended;
    }

    const overallPercentage = totalClasses > 0
      ? Math.round((attendedClasses / totalClasses) * 100)
      : null;

    // Detailed recent logs
    const recentLogs = [
      ...recentSessions.map(s => {
        const rec = s.records.find(r => r.student.toString() === studentId.toString());
        return {
          sessionId: s._id,
          date: s.sessionDate,
          courseCode: s.course ? s.course.code : 'GEN',
          courseTitle: s.course ? s.course.title : 'General Lecture',
          teacherName: s.teacher ? s.teacher.name : 'Lecturer',
          classroom: s.classroom,
          status: rec ? rec.status : 'Absent',
          confidence: rec ? rec.confidence : 0
        };
      }),
      ...extraOnlineLogs
    ]
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, 15);

    return res.json({
      success: true,
      metrics: {
        overallPercentage,
        totalClasses,
        attendedClasses,
        missedClasses: totalClasses - attendedClasses,
        isWarning: overallPercentage < 75,
        photoUpdateRequired: student.photoUpdateRequired || false,
        lastConfidenceScore: student.lastConfidenceScore || 95,
        subjects: subjectBreakdown,
        recentLogs
      }
    });
  } catch (error) {
    console.error('Error fetching student dashboard:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
