const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { requireAuth, authorizeRoles } = require('../middleware/auth');
const { uploadStudent } = require('../middleware/upload');

// Public Auth routes
router.post('/register', authController.register);
router.post('/login', authController.login);
router.post('/forgot-password', authController.forgotPassword);
router.post('/verify-otp', authController.verifyResetOTP);
router.post('/reset-password', authController.resetPassword);

// Protected Auth routes
router.get('/me', requireAuth, authController.getMe);
router.put('/profile-image', requireAuth, authorizeRoles('teacher'), uploadStudent.single('profileImage'), authController.updateProfileImage);
router.post('/logout', requireAuth, authController.logout);

module.exports = router;
