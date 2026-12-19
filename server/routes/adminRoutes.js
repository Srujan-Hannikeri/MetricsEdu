const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const adminIdentityController = require('../controllers/adminIdentityController');
const divisionAllocationController = require('../controllers/divisionAllocationController');
const { requireAuth, isAdmin, isTeacher } = require('../middleware/auth');

// ─── Stats & Users ────────────────────────────────────────────────────────────
router.get('/stats', requireAuth, isAdmin, adminController.getAdminStats);
router.get('/users', requireAuth, isAdmin, adminController.getUsers);
router.patch('/users/:userId/toggle-status', requireAuth, isAdmin, adminController.toggleUserStatus);
router.post('/users/:userId/identity-otp', requireAuth, isAdmin, adminIdentityController.requestChange);
router.post('/users/:userId/identity-confirm', requireAuth, isAdmin, adminIdentityController.confirmChange);

// ─── Courses ─────────────────────────────────────────────────────────────────
// IMPORTANT: specific sub-routes must come BEFORE parameterised /:id routes
router.get('/courses', requireAuth, isAdmin, adminController.getCourses);
router.post('/courses/assign-teacher', requireAuth, isAdmin, adminController.assignTeacherToCourse);
router.post('/courses', requireAuth, isAdmin, adminController.createCourse);

// ─── Timetable ───────────────────────────────────────────────────────────────
// Named/specific routes first, parameterised /:id routes last
router.get('/timetables', requireAuth, adminController.getTimetables);
router.post('/timetables/auto-generate', requireAuth, isAdmin, adminController.autoGenerateTimetable);
router.post('/timetables/swap', requireAuth, isAdmin, adminController.swapTimetableSlots);
router.post('/timetables/save-batch', requireAuth, isAdmin, adminController.saveTimetableChanges);
router.get('/timetables/teacher/:teacherId/active-slot', requireAuth, isTeacher, adminController.getTeacherActiveSlot);
router.get('/timetables/teacher/:teacherId', requireAuth, isTeacher, adminController.getTeacherTimetable);
router.post('/timetables', requireAuth, isAdmin, adminController.createTimetableEntry);
router.put('/timetables/:id', requireAuth, isAdmin, adminController.updateTimetableEntry);
router.delete('/timetables/:id', requireAuth, isAdmin, adminController.deleteTimetableEntry);

// ─── Division Allocation ─────────────────────────────────────────────────────
router.get('/divisions/allocation-state', requireAuth, isAdmin, divisionAllocationController.getState);
router.post('/divisions/allocate', requireAuth, isAdmin, divisionAllocationController.allocate);

// ─── Faculty Tracker ──────────────────────────────────────────────────────────
router.get('/faculty-tracker', requireAuth, isAdmin, adminController.getFacultyTracker);

module.exports = router;
