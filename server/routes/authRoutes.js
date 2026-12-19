const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { requireAuth } = require('../middleware/auth');
const { uploadStudent } = require('../middleware/upload');

// Public Auth routes
router.post('/register', authController.register);
router.post('/register/request-email-otp', authController.requestRegistrationEmailOtp);
router.post('/register/verify-email-otp', authController.verifyRegistrationEmailOtp);
router.post('/login', authController.login);
router.post('/forgot-password', authController.forgotPassword);
router.post('/verify-otp', authController.verifyResetOTP);
router.post('/reset-password', authController.resetPassword);

// Protected Auth routes
router.get('/me', requireAuth, authController.getMe);
router.get('/session', requireAuth, authController.checkSession);
router.get('/profile-photos', requireAuth, authController.getProfilePhotos);
router.post('/profile-image/request-otp', requireAuth, authController.requestProfilePhotoOtp);
router.post('/profile-image/verify-otp', requireAuth, authController.verifyProfilePhotoOtp);
router.put('/profile-image', requireAuth, uploadStudent.single('profileImage'), authController.updateProfileImage);
router.post('/logout', requireAuth, authController.logout);

module.exports = router;
