const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const GeneratedId = require('../models/GeneratedId');
const EmailVerification = require('../models/EmailVerification');
const emailService = require('../services/emailService');
const { isTestingModeEnabled } = require('../services/testingModeService');
const profilePhotoOtpService = require('../services/profilePhotoOtpService');
const { saveUploadedFile } = require('../services/uploadService');
const { LOGIN_SESSION_FIELDS, toSessionUser } = require('../services/sessionUser');
const {
  INSTITUTIONS,
  getInstitutionTypeFilter,
  normalizeInstitutionType
} = require('../config/institutions');

const ACTIVE_SESSION_TIMEOUT_MS = 3 * 60 * 1000;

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

const hashVerificationToken = value => crypto.createHash('sha256').update(value).digest('hex');
const getRoleIdField = role => ({
  admin: 'adminId',
  teacher: 'teacherId',
  student: 'usn'
}[role]);

const findAccountByRoleId = (role, identifier) => {
  const field = getRoleIdField(role);
  if (!field) return null;
  return User.findOne({ role, [field]: String(identifier || '').trim().toUpperCase() });
};

const sendEmailVerificationOtp = async (req, res) => {
  const { email, role } = req.body;
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
  }
  if (!['admin', 'teacher', 'student'].includes(role)) {
    return res.status(400).json({ success: false, message: 'Choose a valid account role.' });
  }
  if (await User.exists({ email: cleanEmail })) {
    return res.status(409).json({ success: false, message: 'This email is already registered. Use another email or sign in.' });
  }
  if (await isTestingModeEnabled()) {
    return res.json({
      success: true,
      skipped: true,
      message: 'Testing mode is enabled. Registration email verification is skipped.'
    });
  }

  const existingVerification = await EmailVerification.findOne({ email: cleanEmail, role });
  if (existingVerification?.lastSentAt &&
      Date.now() - existingVerification.lastSentAt.getTime() < 30 * 1000) {
    return res.status(429).json({ success: false, message: 'Wait 30 seconds before requesting another verification code.' });
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const now = new Date();
  await EmailVerification.findOneAndUpdate(
    { email: cleanEmail, role },
    {
      $set: {
        otpHash: hashVerificationToken(otp),
        expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
        attempts: 0,
        lastSentAt: now,
        verifiedAt: null,
        verificationTokenHash: null,
        verificationExpiresAt: null
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  try {
    await emailService.sendPasswordResetOTP({
      toEmail: cleanEmail,
      recipientName: role,
      otp,
      purpose: 'registration'
    });
  } catch (error) {
    await EmailVerification.deleteOne({ email: cleanEmail, role });
    console.error('Registration email verification delivery failed:', error.message);
    return res.status(503).json({
      success: false,
      message: 'We could not send a verification email. Please try again later.'
    });
  }

  return res.json({
    success: true,
    message: `A verification code was sent to ${maskEmail(cleanEmail)}.`,
    targetEmail: maskEmail(cleanEmail)
  });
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
      adminRegistrationCode,
      emailVerificationToken
    } = req.body;

    if (!name || !email || !password || !role) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, password, and role are required.'
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const testingModeEnabled = await isTestingModeEnabled();
    if (!testingModeEnabled && !emailVerificationToken) {
      return res.status(403).json({
        success: false,
        message: 'Verify your email address before creating the account.'
      });
    }
    const instType = normalizeInstitutionType(institutionType || 'institute');

    if (!INSTITUTIONS[instType]) {
      return res.status(400).json({ success: false, message: 'Select a valid institution type.' });
    }

    if (!['admin', 'teacher', 'student'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Role must be admin, teacher, or student.' });
    }

    let tenantAdminId = null;
    if (role === 'admin') {
      const ownerAdmins = await User.find({
        role: 'admin',
        institutionType: getInstitutionTypeFilter(instType),
        createdByAdmin: null
      }).select('_id adminInvitationCodeHash');

      const ownersWithInviteHash = ownerAdmins.filter(a => Boolean(a.adminInvitationCodeHash));
      if (ownersWithInviteHash.length > 0) {
        if (typeof adminRegistrationCode !== 'string' || !adminRegistrationCode.trim()) {
          return res.status(403).json({ success: false, message: 'Invalid admin invitation code.' });
        }
        const providedHash = Buffer.from(hashVerificationToken(adminRegistrationCode.trim()));
        const matchedOwner = ownersWithInviteHash.find(owner => {
          const expectedHash = Buffer.from(owner.adminInvitationCodeHash);
          return providedHash.length === expectedHash.length && crypto.timingSafeEqual(providedHash, expectedHash);
        });
        if (!matchedOwner) {
          return res.status(403).json({ success: false, message: 'Invalid admin invitation code.' });
        }
        tenantAdminId = matchedOwner._id;
      } else {
        if (!process.env.ADMIN_REGISTRATION_CODE && !process.env.ADMIN_SECRET_KEY) {
          return res.status(503).json({
            success: false,
            message: 'Admin registration is not configured. Register an institution with an invitational password in the Developer Portal.'
          });
        }
        if (!isValidAdminRegistrationCode(adminRegistrationCode)) {
          return res.status(403).json({ success: false, message: 'Invalid admin invitation code.' });
        }
        if (ownerAdmins.length > 1) {
          return res.status(409).json({
            success: false,
            message: 'Admin registration is unavailable because this institution has multiple tenant owners.'
          });
        }
        tenantAdminId = ownerAdmins[0]?._id || null;
      }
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
    if (testingModeEnabled) {
      await EmailVerification.deleteOne({ email: cleanEmail, role });
    } else {
      const verification = await EmailVerification.findOneAndDelete({
        email: cleanEmail,
        role,
        verifiedAt: { $gt: new Date(Date.now() - 10 * 60 * 1000) },
        verificationTokenHash: hashVerificationToken(String(emailVerificationToken)),
        verificationExpiresAt: { $gt: new Date() }
      });
      if (!verification) {
        return res.status(403).json({
          success: false,
          message: 'Email verification is missing or expired. Request and verify a new code.'
        });
      }
    }

    const newUser = new User(userData);
    await newUser.save();

    const token = generateToken(newUser, sessionId);
    let welcomeEmailSent = true;
    try {
      const result = await emailService.sendWelcomeEmail({
        toEmail: newUser.email,
        recipientName: newUser.name,
        role: newUser.role
      });
      welcomeEmailSent = !result.skipped;
    } catch (error) {
      welcomeEmailSent = false;
      console.error(`Welcome email delivery failed for ${newUser.role}:`, error.message);
    }

    return res.status(201).json({
      success: true,
      message: `${role.toUpperCase()} registered successfully! Welcome to MetricsEdu.`,
      welcomeEmailSent,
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

exports.requestRegistrationEmailOtp = async (req, res) => {
  try {
    return await sendEmailVerificationOtp(req, res);
  } catch (error) {
    console.error('Registration email verification request failed:', error);
    return res.status(500).json({ success: false, message: 'Could not send the email verification code.' });
  }
};

exports.verifyRegistrationEmailOtp = async (req, res) => {
  try {
    const { email, role, otp } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
        !['admin', 'teacher', 'student'].includes(role) ||
        !/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ success: false, message: 'Provide a valid email, account role, and 6-digit code.' });
    }

    const record = await EmailVerification.findOne({ email: cleanEmail, role });
    if (!record || record.expiresAt <= new Date() || record.attempts >= 5 || !record.otpHash) {
      return res.status(400).json({ success: false, message: 'The verification code is invalid or expired. Request a new code.' });
    }
    if (record.otpHash !== hashVerificationToken(cleanOtp)) {
      await EmailVerification.updateOne({ _id: record._id }, { $inc: { attempts: 1 } });
      return res.status(400).json({ success: false, message: 'Incorrect verification code. Check the code and try again.' });
    }

    const verificationToken = crypto.randomBytes(32).toString('hex');
    record.otpHash = null;
    record.verifiedAt = new Date();
    record.verificationTokenHash = hashVerificationToken(verificationToken);
    record.verificationExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    record.expiresAt = record.verificationExpiresAt;
    await record.save();
    return res.json({
      success: true,
      message: 'Email verified. You can finish creating your account.',
      verificationToken
    });
  } catch (error) {
    console.error('Registration email verification failed:', error);
    return res.status(500).json({ success: false, message: 'Could not verify the email code.' });
  }
};

exports.login = async (req, res) => {
  try {
    const started = performance.now();
    const identifier = String(req.body.identifier || '').trim();
    const password = req.body.password;
    const role = req.body.role;
    const forceLogout = Boolean(req.body.forceLogout);
    if (!identifier || !password) {
      return res.status(400).json({ success: false, message: 'Identifier and password are required.' });
    }

    if (role && !['admin', 'teacher', 'student'].includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role.' });
    }
    const idField = { admin: 'adminId', teacher: 'teacherId', student: 'usn' }[role];
    const identifiers = idField
      ? [{ [idField]: idField === 'usn' ? identifier.toUpperCase() : identifier }]
      : [{ adminId: identifier }, { teacherId: identifier }, { usn: identifier.toUpperCase() }];
    if (identifier.includes('@')) identifiers.push({ email: identifier.toLowerCase() });
    const query = { $or: identifiers, ...(role ? { role } : {}) };
    // Compute photo presence in MongoDB so image contents never travel with the login response.
    const angles = ['front', 'left', 'right', 'top', 'bottom'];
    const photoAngleStatus = Object.fromEntries(angles.map(angle => [angle, {
      $ne: [{ $ifNull: [`$profileAngles.${angle}`, ''] }, '']
    }]));
    photoAngleStatus.front = { $or: [photoAngleStatus.front, { $ne: [{ $ifNull: ['$profileImage', ''] }, ''] }] };
    const [user] = await User.aggregate([
      { $match: query }, { $limit: 1 },
      { $project: { password: 1, isActive: 1, currentSessionId: 1, lastActiveAt: 1, photoAngleStatus } }
    ]);
    const lookupDone = performance.now();
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ success: false, message: 'Invalid credentials.' });
    }
    if (!user.isActive) {
      return res.status(403).json({ success: false, message: 'Account is deactivated. Contact Admin.' });
    }
    const passwordDone = performance.now();

    const hasRecentSession = user.currentSessionId &&
      user.lastActiveAt &&
      Date.now() - new Date(user.lastActiveAt).getTime() < ACTIVE_SESSION_TIMEOUT_MS;

    if (hasRecentSession && !forceLogout) {
      return res.status(409).json({
        success: false,
        sessionConflict: true,
        message: 'Another device has recently used this account. End that session to log in here, or wait a few minutes for an inactive session to expire.'
      });
    }

    const sessionId = crypto.randomUUID();
    const sessionUser = await User.findOneAndUpdate(
      { _id: user._id, currentSessionId: user.currentSessionId || null },
      { $set: { currentSessionId: sessionId, lastActiveAt: new Date() } },
      { new: true }
    ).select(LOGIN_SESSION_FIELDS).lean();
    if (!sessionUser) {
      return res.status(409).json({
        success: false,
        sessionConflict: true,
        message: 'Another login just became active for this account. End that session to log in here.'
      });
    }

    res.append('Server-Timing', `account;dur=${(lookupDone - started).toFixed(1)}, password;dur=${(passwordDone - lookupDone).toFixed(1)}, session;dur=${(performance.now() - passwordDone).toFixed(1)}`);
    return res.status(200).json({
      success: true,
      message: 'Logged in successfully',
      token: generateToken(sessionUser, sessionId),
      user: toSessionUser({ ...sessionUser, photoAngleStatus: user.photoAngleStatus })
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ success: false, message: 'Internal server error during login.' });
  }
};

// Get current logged-in user profile
exports.getMe = async (req, res) => {
  try {
    return res.json({
      success: true,
      user: toSessionUser(req.user)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.getProfilePhotos = async (req, res) => {
  const user = await User.findById(req.user._id).select('profileAngles').lean();
  return res.json({ success: true, profileAngles: user?.profileAngles || {} });
};

exports.checkSession = (_req, res) => res.json({ success: true });

exports.updateProfileImage = async (req, res) => {
  try {
    if (!['student', 'teacher', 'admin'].includes(req.user.role)) {
      return res.status(403).json({ success: false, message: 'Profile photo updates are not available for this account.' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Choose a JPEG, PNG, or WebP profile photo.' });
    }

    const user = await profilePhotoOtpService.consumeVerifiedProfilePhotoOtp(req.user._id);
    if (!user) {
      return res.status(403).json({ success: false, message: 'Verify the OTP sent to your registered email before changing your profile photo.' });
    }

    const folderByRole = { student: 'students', teacher: 'teachers', admin: 'admins' };
    const profileImage = await saveUploadedFile(req.file, folderByRole[user.role]);
    user.profileImage = profileImage;
    await user.save();

    let notificationSent = true;
    let notificationSkipped = false;
    try {
      const result = await emailService.sendProfilePhotoUpdatedEmail({
        toEmail: user.email,
        recipientName: user.name,
        role: user.role
      });
      notificationSent = !result.skipped;
      notificationSkipped = Boolean(result.skipped);
    } catch (error) {
      notificationSent = false;
      console.error(`Profile photo update email failed for ${user.role}:`, error.message);
    }

    return res.json({
      success: true,
      message: notificationSkipped
        ? 'Profile photo updated. Confirmation email skipped in Testing mode.'
        : notificationSent
          ? 'Profile photo updated and confirmation email sent.'
          : 'Profile photo updated, but the confirmation email could not be sent.',
      notificationSent,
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
    if (await isTestingModeEnabled()) {
      return res.json({
        success: true,
        skipped: true,
        message: 'Testing mode is enabled. Profile photo email verification is skipped.'
      });
    }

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
    if (await isTestingModeEnabled()) {
      return res.json({ success: true, message: 'Testing mode is enabled. Email verification is skipped.' });
    }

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
    const { email, role, identifier } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanIdentifier = String(identifier || '').trim();
    if (!cleanEmail || !cleanIdentifier) {
      return res.status(400).json({
        success: false,
        message: 'Enter your account ID and registered email address.'
      });
    }
    if (!getRoleIdField(role)) {
      return res.status(400).json({ success: false, message: 'Choose whether the account is a student, teacher, or admin.' });
    }

    const user = await findAccountByRoleId(role, cleanIdentifier);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: `No ${role} account was found with that ID. Check the ID and try again.`
      });
    }

    if (user.email.toLowerCase() !== cleanEmail) {
      return res.status(400).json({
        success: false,
        message: 'That email does not match the email registered to this account ID. No OTP was sent.'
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
    const { email, role, identifier, otp } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanIdentifier = String(identifier || '').trim();
    if (!cleanEmail || !cleanIdentifier || !otp || !getRoleIdField(role)) {
      return res.status(400).json({ success: false, message: 'Account ID, role, email, and OTP code are required.' });
    }

    const cleanOtp = otp.toString().trim();

    const user = await findAccountByRoleId(role, cleanIdentifier);
    if (!user || user.email.toLowerCase() !== cleanEmail || user.resetPasswordOTP !== cleanOtp ||
        !user.resetPasswordExpires || user.resetPasswordExpires <= new Date()) {
      return res.status(400).json({
        success: false,
        message: 'The ID, email, or verification code is incorrect or expired. Request a new OTP.'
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
    const { email, role, identifier, otp, newPassword } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanIdentifier = String(identifier || '').trim();
    if (!cleanEmail || !cleanIdentifier || !otp || !newPassword || !getRoleIdField(role)) {
      return res.status(400).json({
        success: false,
        message: 'Account ID, role, email, verification code, and new password are required.'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.'
      });
    }

    const cleanOtp = otp.toString().trim();

    const user = await findAccountByRoleId(role, cleanIdentifier);
    if (!user || user.email.toLowerCase() !== cleanEmail || user.resetPasswordOTP !== cleanOtp ||
        !user.resetPasswordExpires || user.resetPasswordExpires <= new Date()) {
      return res.status(400).json({
        success: false,
        message: 'The account ID, registered email, or verification code is incorrect or expired.'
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
      await User.findOneAndUpdate(
        { _id: req.user._id, currentSessionId: req.user.currentSessionId },
        { $set: { currentSessionId: null } }
      );
    }
    return res.status(200).json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
