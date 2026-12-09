const User = require('../models/User');
const AttendanceSession = require('../models/AttendanceSession');
const Course = require('../models/Course');
const { getStudentCohortFilter } = require('../config/institutions');
const { saveUploadedFile } = require('../services/uploadService');
const deepfaceService = require('../services/deepfaceService');
const emailService = require('../services/emailService');
const profilePhotoOtpService = require('../services/profilePhotoOtpService');

// Register or Update Student Face Profile (128D neural descriptor + optional DeepFace embedding)
exports.registerFace = async (req, res) => {
  try {
    const studentId = req.user._id;
    const { faceDescriptor, facePhotoBase64 } = req.body;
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
      faceRegisteredAt: new Date(),
      photoUpdateRequired: false,
      lastConfidenceScore: confidenceScore
    };

    if (profileImagePath) {
      updateFields.profileImage = profileImagePath;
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
    try {
      await emailService.sendProfilePhotoUpdatedEmail({
        toEmail: updatedStudent.email,
        recipientName: updatedStudent.name,
        role: updatedStudent.role
      });
    } catch (error) {
      notificationSent = false;
      console.error('Student profile photo update email failed:', error.message);
    }

    return res.json({
      success: true,
      message: notificationSent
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

// Get Student Dashboard Metrics & Attendance Summary
exports.getStudentDashboard = async (req, res) => {
  try {
    const studentId = req.user._id;
    const student = await User.findById(studentId).select('-password -faceDescriptor -faceppToken');

    if (!student) return res.status(404).json({ success: false, message: 'Student not found.' });
    if (!student.createdByAdmin) {
      return res.status(403).json({ success: false, message: 'Student is not assigned to an institution.' });
    }

    const courseFilter = {
      ...getStudentCohortFilter(student),
      createdByAdmin: student.createdByAdmin,
      section: (student.section || student.division || 'A').toUpperCase()
    };
    const courses = await Course.find(courseFilter)
      .select('code title teacher')
      .populate('teacher', 'name teacherId email')
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    const courseIds = courses.map(course => course._id);
    const subjectsByIdentity = new Map();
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
      subject.courseIds.push(course._id.toString());
    }

    // Find all attendance sessions containing this student
    const sessions = await AttendanceSession.find({
      'records.student': studentId,
      course: { $in: courseIds }
    })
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
      .lean();

    // Compute subject-wise attendance breakdown
    const sessionsByCourse = new Map();
    for (const session of sessions) {
      const courseId = session.course?._id.toString();
      if (!courseId) continue;
      const courseSessions = sessionsByCourse.get(courseId) || [];
      courseSessions.push(session);
      sessionsByCourse.set(courseId, courseSessions);
    }

    const subjectBreakdown = Array.from(subjectsByIdentity.values()).map(subject => {
      const courseSessions = subject.courseIds.flatMap(courseId => sessionsByCourse.get(courseId) || []);
      const totalHeld = courseSessions.length;
      let totalAttended = 0;

      courseSessions.forEach(s => {
        const rec = s.records.find(r => r.student.toString() === studentId.toString());
        if (rec && rec.status === 'Present') {
          totalAttended += 1;
        }
      });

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

    // Calculate overall stats
    let totalClasses = 0;
    let attendedClasses = 0;
    subjectBreakdown.forEach(sub => {
      totalClasses += sub.totalHeld;
      attendedClasses += sub.totalAttended;
    });

    const overallPercentage = totalClasses > 0
      ? Math.round((attendedClasses / totalClasses) * 100)
      : null;

    // Detailed recent logs
    const recentLogs = sessions.slice(0, 15).map(s => {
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
    });

    return res.json({
      success: true,
      metrics: {
        student: student.toSafeObject(),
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
