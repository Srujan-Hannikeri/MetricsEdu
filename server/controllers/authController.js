const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const User = require('../models/User');
const GeneratedId = require('../models/GeneratedId');
const emailService = require('../services/emailService');
const profilePhotoOtpService = require('../services/profilePhotoOtpService');
const { saveUploadedFile } = require('../services/uploadService');
const {
  INSTITUTIONS,
  getInstitutionTypeFilter,
  normalizeInstitutionType
} = require('../config/institutions');

const generateToken = (user, sessionId = null) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is required to issue authentication tokens.');
  }
  return jwt.sign(
    {
      id: user._id,
      role: user.role,
      email: user.email,
      name: user.name,
      identifier: user.adminId || user.teacherId || user.usn,
      institutionType: user.institutionType || 'institute',
      sessionId: sessionId || user.currentSessionId || null
    },
    process.env.JWT_SECRET,
    { expiresIn: '90d' }
  );
};

const isValidAdminRegistrationCode = (providedCode) => {
  const expectedCode = process.env.ADMIN_REGISTRATION_CODE || process.env.ADMIN_SECRET_KEY;
  if (!expectedCode || typeof providedCode !== 'string') return false;
  const provided = Buffer.from(providedCode);
  const expected = Buffer.from(expectedCode);
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
};

// Mask email for security/privacy (e.g. j***n@domain.com)
const maskEmail = (email) => {
  if (!email || !email.includes('@')) return email;
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0]}*@${domain}`;
  return `${local[0]}${'*'.repeat(Math.max(local.length - 2, 2))}${local[local.length - 1]}@${domain}`;
};

// Register Controller
exports.register = async (req, res) => {
  try {
    const {
      name,
      email,
      password,
      role,
      adminId,
      teacherId,
      usn,
      branch,
      department,
      semester,
      section,
      phone,
      institutionType,
      standard,
      pucYear,
      pucDept,
      parentsEmail,
      adminRegistrationCode
    } = req.body;

    if (!name || !email || !password || !role) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, password, and role are required.'
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const instType = normalizeInstitutionType(institutionType || 'institute');

    if (!INSTITUTIONS[instType]) {
      return res.status(400).json({ success: false, message: 'Select a valid institution type.' });
    }

    if (!['admin', 'teacher', 'student'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Role must be admin, teacher, or student.' });
    }

    let tenantAdminId = null;
    if (role === 'admin') {
      if (!process.env.ADMIN_REGISTRATION_CODE && !process.env.ADMIN_SECRET_KEY) {
        return res.status(503).json({
          success: false,
          message: 'Admin registration is not configured. Set ADMIN_REGISTRATION_CODE on the server.'
        });
      }
      if (!isValidAdminRegistrationCode(adminRegistrationCode)) {
        return res.status(403).json({ success: false, message: 'Invalid admin invitation code.' });
      }
      const ownerAdmins = await User.find({
        role: 'admin',
        institutionType: getInstitutionTypeFilter(instType),
        createdByAdmin: null
      }).select('_id').limit(2);
      if (ownerAdmins.length > 1) {
        return res.status(409).json({
          success: false,
          message: 'Admin registration is unavailable because this institution has multiple tenant owners.'
        });
      }
      tenantAdminId = ownerAdmins[0]?._id || null;
    } else {
      const institutionAdmins = await User.find({
        role: 'admin',
        isActive: true,
        institutionType: getInstitutionTypeFilter(instType),
        createdByAdmin: null
      }).select('_id').limit(2);
      if (institutionAdmins.length !== 1) {
        return res.status(409).json({
          success: false,
          message: institutionAdmins.length
            ? 'Registration cannot choose between multiple administrators for this institution.'
            : 'Registration is not available for this institution yet.'
        });
      }
      tenantAdminId = institutionAdmins[0]._id;
    }

    const selectedBranch = (branch || department || '').trim();
    const selectedPucYear = (pucYear || '').trim();
    const selectedPucDept = (pucDept || '').trim();
    const selectedStandard = (standard || '').trim();

    if (role !== 'admin' && (instType === 'institute' || instType === 'diploma') &&
        !INSTITUTIONS[instType].branches.includes(selectedBranch)) {
      return res.status(400).json({ success: false, message: 'Choose a valid branch for this institution.' });
    }

    if (role !== 'admin' && instType === 'pu_college' &&
        (!INSTITUTIONS.pu_college.pucYears.includes(selectedPucYear) ||
         !INSTITUTIONS.pu_college.pucDepts.includes(selectedPucDept))) {
      return res.status(400).json({ success: false, message: 'Choose a valid PUC year and department.' });
    }

    if (instType === 'school' && role === 'student' &&
        !INSTITUTIONS.school.standards.includes(selectedStandard)) {
      return res.status(400).json({ success: false, message: 'Choose a valid school standard.' });
    }

    // Check if email already registered
    const existingEmail = await User.findOne({ email: cleanEmail });
    if (existingEmail) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email address already exists.'
      });
    }

    const userData = {
      name: name.trim(),
      email: cleanEmail,
      password,
      role,
      institutionType: instType,
      createdByAdmin: tenantAdminId,
      department: instType === 'school'
        ? ''
        : instType === 'pu_college'
          ? selectedPucDept
          : selectedBranch,
      branch: instType === 'institute' || instType === 'diploma' ? selectedBranch : '',
      phone: phone || ''
    };

    // Role-specific validation and assignment
    if (role === 'admin') {
      if (!adminId || !adminId.trim()) {
        return res.status(400).json({ success: false, message: 'Admin ID is required for administrator registration.' });
      }
      const cleanAdminId = adminId.trim().toUpperCase();
      if (!await GeneratedId.exists({ idType: 'admin', id: cleanAdminId })) {
        return res.status(400).json({
          success: false,
          message: 'This Admin ID was not generated by MetricsEdu. Ask your institution administrator to generate a valid Admin ID.'
        });
      }
      if (await User.exists({ adminId: cleanAdminId })) {
        return res.status(400).json({ success: false, message: 'This Admin ID is already registered.' });
      }
      userData.adminId = cleanAdminId;
    } else if (role === 'teacher') {
      if (!teacherId || !teacherId.trim()) {
        return res.status(400).json({
          success: false,
          message: 'Teacher ID is required for Teacher / Lecturer registration.'
        });
      }
      const cleanTeacherId = teacherId.trim().toUpperCase();
      if (!await GeneratedId.exists({ idType: 'teacher', id: cleanTeacherId })) {
        return res.status(400).json({
          success: false,
          message: 'This Teacher ID was not generated by MetricsEdu. Ask your institution administrator to generate a valid Teacher ID.'
        });
      }
      const existingTeacherId = await User.findOne({ teacherId: cleanTeacherId });
      if (existingTeacherId) {
        return res.status(400).json({
          success: false,
          message: 'This Teacher ID is already registered.'
        });
      }
      userData.teacherId = cleanTeacherId;
      if (instType === 'pu_college') {
        userData.pucYear = selectedPucYear;
        userData.pucDept = selectedPucDept;
      }
    } else if (role === 'student') {
      if (!usn || !usn.trim()) {
        return res.status(400).json({
          success: false,
          message: instType === 'school' ? 'Student Roll No / School ID is required.' : 'USN is required for Student registration.'
        });
      }

      // In school mode, parent's email is mandatory
      if (instType === 'school') {
        if (!parentsEmail || !parentsEmail.trim()) {
          return res.status(400).json({
            success: false,
            message: "Parent's Email ID is required for school student registration."
          });
        }
        userData.parentsEmail = parentsEmail.trim().toLowerCase();
        userData.standard = selectedStandard;
      } else if (instType === 'pu_college') {
        userData.pucYear = selectedPucYear;
        userData.pucDept = selectedPucDept;
        if (parentsEmail && parentsEmail.trim()) {
          userData.parentsEmail = parentsEmail.trim().toLowerCase();
        }
      } else {
        // institute or diploma
        if (parentsEmail && parentsEmail.trim()) {
          userData.parentsEmail = parentsEmail.trim().toLowerCase();
        }
        const selectedSemester = Number(semester);
        if (!INSTITUTIONS[instType].semesters.includes(selectedSemester)) {
          return res.status(400).json({ success: false, message: 'Choose a valid semester.' });
        }
        userData.semester = selectedSemester;
      }

      const cleanUsn = usn.trim().toUpperCase();
      if (!await GeneratedId.exists({ idType: 'student', id: cleanUsn })) {
        return res.status(400).json({
          success: false,
          message: 'This Student ID was not generated by MetricsEdu. Ask your institution administrator to generate a valid student ID or USN.'
        });
      }
      const existingUsn = await User.findOne({ usn: cleanUsn });
      if (existingUsn) {
        return res.status(400).json({
          success: false,
          message: instType === 'school' ? 'This Student Roll No / ID is already registered.' : 'This USN is already registered.'
        });
      }
      userData.usn = cleanUsn;
      userData.section = section ? section.trim().toUpperCase() : 'A';
      userData.division = userData.section;
    }

    const sessionId = crypto.randomUUID();
    userData.currentSessionId = sessionId;
    userData.lastActiveAt = new Date();
    const newUser = new User(userData);
    await newUser.save();

    const token = generateToken(newUser, sessionId);

    return res.status(201).json({
      success: true,
      message: `${role.toUpperCase()} registered successfully! Welcome to MetricsEdu.`,
      token,
      user: newUser.toSafeObject()
    });
  } catch (error) {
    console.error('Registration error:', error);
    if (error.code === 11000) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email or ID already exists.'
      });
    }
    return res.status(500).json({
      success: false,
      message: error.message || 'Server error during registration.'
    });
  }
};

exports.login = async (req, res) => {
  try {
    const identifier = String(req.body.identifier || '').trim();
    const password = req.body.password;
    const role = req.body.role;
    const forceLogout = Boolean(req.body.forceLogout);
    if (!identifier || !password) {
      return res.status(400).json({ success: false, message: 'Identifier and password are required.' });
    }

    const query = {
      $or: [
        { email: identifier.toLowerCase() },
        { adminId: identifier },
        { teacherId: identifier },
        { usn: identifier.toUpperCase() }
      ]
    };
    if (role) query.role = role;

    const user = await User.findOne(query);
    if (!user || !(await user.comparePassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });
    }
    if (!user.isActive) {
      return res.status(403).json({ success: false, message: 'Account is deactivated. Contact Admin.' });
    }

    // Check if account already has an active session on another device
    if (user.currentSessionId && !forceLogout) {
      return res.status(409).json({
        success: false,
        sessionConflict: true,
        message: 'This account is currently active on another device. Please logout from old device and login here.'
      });
    }

    // Generate fresh session ID to enforce single active login per account
    const sessionId = crypto.randomUUID();
    user.currentSessionId = sessionId;
    await User.findByIdAndUpdate(user._id, { currentSessionId: sessionId, lastActiveAt: new Date() });

    return res.status(200).json({
      success: true,
      message: 'Logged in successfully',
      token: generateToken(user, sessionId),
      user: user.toSafeObject()
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error during login.' });
  }
};

// Get current logged-in user profile
exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    return res.json({
      success: true,
      user: user.toSafeObject()
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateProfileImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Choose a JPEG, PNG, or WebP profile photo.' });
    }

    const user = await profilePhotoOtpService.consumeVerifiedProfilePhotoOtp(req.user._id);
    if (!user) {
      return res.status(403).json({ success: false, message: 'Verify the OTP sent to your registered email before changing your profile photo.' });
    }

    const profileImage = await saveUploadedFile(req.file, user.role === 'admin' ? 'admins' : 'teachers');
    user.profileImage = profileImage;
    await user.save();

    return res.json({
      success: true,
      message: 'Profile photo updated.',
      user: user.toSafeObject()
    });
  } catch (error) {
    console.error('Profile photo update error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.requestProfilePhotoOtp = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    const otp = crypto.randomInt(100000, 1000000).toString();
    user.profilePhotoOtpHash = crypto.createHash('sha256').update(otp).digest('hex');
    user.profilePhotoOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    user.profilePhotoOtpVerifiedAt = null;
    await user.save();

    try {
      await emailService.sendPasswordResetOTP({
        toEmail: user.email,
        recipientName: user.name,
        otp,
        purpose: 'profile-photo'
      });
    } catch (error) {
      user.profilePhotoOtpHash = null;
      user.profilePhotoOtpExpires = null;
      user.profilePhotoOtpVerifiedAt = null;
      await user.save();
      console.error('Profile photo verification email delivery failed:', error.message);
      return res.status(503).json({
        success: false,
        message: 'We could not send the verification email. Please try again later.'
      });
    }

    return res.json({
      success: true,
      message: `A verification code was sent to ${maskEmail(user.email)}.`,
      targetEmail: maskEmail(user.email)
    });
  } catch (error) {
    console.error('Profile photo OTP request failed:', error);
    return res.status(500).json({ success: false, message: 'Could not request a profile photo verification code.' });
  }
};

exports.verifyProfilePhotoOtp = async (req, res) => {
  try {
    const { otp } = req.body;
    const cleanOtp = String(otp || '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ success: false, message: 'Enter the 6-digit verification code.' });
    }

    const otpHash = crypto.createHash('sha256').update(cleanOtp).digest('hex');
    const user = await User.findOne({
      _id: req.user._id,
      profilePhotoOtpHash: otpHash,
      profilePhotoOtpExpires: { $gt: new Date() }
    });
    if (!user) {
      return res.status(400).json({ success: false, message: 'Invalid or expired verification code. Request a new code and try again.' });
    }

    user.profilePhotoOtpHash = null;
    user.profilePhotoOtpExpires = null;
    user.profilePhotoOtpVerifiedAt = new Date();
    await user.save();

    return res.json({ success: true, message: 'Email verified. You can now update your profile photo.' });
  } catch (error) {
    console.error('Profile photo OTP verification failed:', error);
    return res.status(500).json({ success: false, message: 'Could not verify the profile photo code.' });
  }
};

// Forgot Password - Initiate OTP
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !email.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Please provide the email address registered to your account.'
      });
    }

    const cleanEmail = email.trim().toLowerCase();

    const user = await User.findOne({ email: cleanEmail });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'No account is registered with this email address. Enter the email on the account.'
      });
    }

    const recipientEmail = user.email;

    // Generate 6-digit numeric OTP
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiry = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    user.resetPasswordOTP = otp;
    user.resetPasswordExpires = expiry;
    await user.save();

    try {
      await emailService.sendPasswordResetOTP({
        toEmail: recipientEmail,
        recipientName: user.name,
        otp,
        isParent: false
      });
    } catch (error) {
      console.error('Password reset email delivery failed:', error.message);
      user.resetPasswordOTP = null;
      user.resetPasswordExpires = null;
      await user.save();
      return res.status(503).json({
        success: false,
        message: 'We could not send the verification email. Please try again later or contact support.'
      });
    }

    return res.json({
      success: true,
      message: `A 6-digit verification code has been dispatched to ${maskEmail(recipientEmail)}.`,
      email: user.email,
      targetEmail: maskEmail(recipientEmail)
    });
  } catch (error) {
    console.error('forgotPassword error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Error processing forgot password request.' });
  }
};

// Verify OTP
exports.verifyResetOTP = async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ success: false, message: 'Email and OTP code are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.toString().trim();

    const user = await User.findOne({
      email: cleanEmail,
      resetPasswordOTP: cleanOtp,
      resetPasswordExpires: { $gt: new Date() }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code. Please request a new OTP.'
      });
    }

    return res.json({
      success: true,
      message: 'Verification code verified successfully.'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Reset Password
exports.resetPassword = async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;
    if (!email || !otp || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Email, verification code, and new password are required.'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.'
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.toString().trim();

    const user = await User.findOne({
      email: cleanEmail,
      resetPasswordOTP: cleanOtp,
      resetPasswordExpires: { $gt: new Date() }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code.'
      });
    }

    // Update password (pre-save hook will hash it)
    user.password = newPassword;
    user.resetPasswordOTP = null;
    user.resetPasswordExpires = null;
    await user.save();

    console.log(`[AUTH] Password successfully reset for user ${user.email}`);

    return res.json({
      success: true,
      message: 'Password reset successfully! You can now log in with your new password.'
    });
  } catch (error) {
    console.error('resetPassword error:', error);
    return res.status(500).json({ success: false, message: error.message || 'Error resetting password.' });
  }
};

// Logout: invalidate current active session
exports.logout = async (req, res) => {
  try {
    if (req.user && req.user._id) {
      await User.findByIdAndUpdate(req.user._id, { currentSessionId: null });
    }
    return res.status(200).json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
