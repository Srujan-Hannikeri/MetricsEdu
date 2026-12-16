const express = require('express');
const router = express.Router();
const studentController = require('../controllers/studentController');
const { requireAuth, isStudent, isTeacher } = require('../middleware/auth');
const { uploadStudent } = require('../middleware/upload');

// Student routes
router.get('/dashboard', requireAuth, isStudent, studentController.getStudentDashboard);
router.post('/register-face', requireAuth, isStudent, uploadStudent.single('facePhoto'), studentController.registerFace);
router.post(
  '/register-face-angles',
  requireAuth,
  isStudent,
  uploadStudent.fields([
    { name: 'front', maxCount: 1 },
    { name: 'left', maxCount: 1 },
    { name: 'right', maxCount: 1 },
    { name: 'top', maxCount: 1 },
    { name: 'bottom', maxCount: 1 }
  ]),
  studentController.registerFaceAngles
);

// Teacher-triggered face learning (called after manual override)
router.post('/learn-descriptor', requireAuth, isTeacher, studentController.learnDescriptor);

module.exports = router;
