const express = require('express');
const router = express.Router();
const attendanceController = require('../controllers/attendanceController');
const { requireAuth, isTeacher, isAdmin } = require('../middleware/auth');
const { uploadClassroom } = require('../middleware/upload');

// Teacher routes
router.get('/courses', requireAuth, isTeacher, attendanceController.getTeacherCourses);
router.get('/course/:courseId/students', requireAuth, isTeacher, attendanceController.getCourseStudents);
router.post('/photo-fingerprint', requireAuth, isTeacher, uploadClassroom.single('photo'), attendanceController.fingerprintPhoto);
router.get('/review', requireAuth, isTeacher, attendanceController.attendanceReview);
router.patch('/review', requireAuth, isTeacher, attendanceController.attendanceReview);
router.post('/deepface-analyze', requireAuth, isTeacher, uploadClassroom.any(), attendanceController.analyzeClassroomDeepFace);
router.post('/facepp-analyze', requireAuth, isTeacher, uploadClassroom.any(), attendanceController.analyzeClassroomDeepFace);
router.post('/process-photo', requireAuth, isTeacher, uploadClassroom.any(), attendanceController.processClassroomAttendance);
router.get('/sessions', requireAuth, isTeacher, attendanceController.getTeacherSessions);
router.get('/session/:sessionId', requireAuth, attendanceController.getSessionById);
router.patch('/session/:sessionId/student/:studentId', requireAuth, isTeacher, attendanceController.updateStudentRecord);
router.get('/session/:sessionId/export-csv', requireAuth, attendanceController.exportAttendanceCSV);

// Check if attendance window is open for a specific course right now
router.get('/window-check/:courseId', requireAuth, isTeacher, attendanceController.checkWindowForCourse);

// Full semester/year attendance register — teacher sees only own courses+division
router.get('/register/:courseId', requireAuth, isTeacher, attendanceController.getAttendanceRegister);

// Per-student attendance summary (teacher/admin marks overview)
router.get('/student/:studentId/summary', requireAuth, isTeacher, attendanceController.getStudentAttendanceSummary);

// Admin routes
router.get('/admin/register-courses', requireAuth, isAdmin, attendanceController.getAdminRegisterCourses);
router.get('/admin/register/:courseId', requireAuth, isAdmin, attendanceController.getAttendanceRegister);

module.exports = router;
