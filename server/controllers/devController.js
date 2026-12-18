const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const BugFeedback = require('../models/BugFeedback');
const DeveloperKey = require('../models/DeveloperKey');
const GeneratedId = require('../models/GeneratedId');
const emailService = require('../services/emailService');
const DeveloperEmailVerification = require('../models/DeveloperEmailVerification');
const InstitutionCode = require('../models/InstitutionCode');

const hashDevVerification = value => crypto.createHash('sha256').update(value).digest('hex');
const normalizeAdminEmail = value => String(value || '').trim().toLowerCase();

const normalizeInstitutionCode = value => String(value || '').trim().toUpperCase();
const isInstitutionCodeValid = code => /^[A-Z0-9]{2}$/.test(code);

const findInstitutionUsingCode = async code => {
  const reservation = await InstitutionCode.findById(code).lean();
  if (reservation) return reservation;
  // Older institutions stored the code only in the owner admin ID.
  return User.findOne({
    role: 'admin', createdByAdmin: null,
    $or: [{ instituteCode: code }, { adminId: { $regex: `^AD${code}[0-9]+$`, $options: 'i' } }]
  }).select('institutionName adminId').lean();
};

exports.checkInstitutionCode = async (req, res) => {
  try {
    const code = normalizeInstitutionCode(req.params.code);
    if (!isInstitutionCodeValid(code)) return res.status(400).json({ success: false, message: 'Enter exactly two letters or digits.' });
    const existing = await findInstitutionUsingCode(code);
    return res.json({ success: true, available: !existing, message: existing ? `Code ${code} is already used by another institution.` : `Code ${code} is available.` });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not check the institution code.' });
  }
};

exports.requestAdminEmailOtp = async (req, res) => {
  try {
    const email = normalizeAdminEmail(req.body.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Enter a valid admin email.' });
    }
    if (await User.exists({ email })) return res.status(409).json({ success: false, message: 'An account with this email already exists.' });
    const existing = await DeveloperEmailVerification.findOne({ email });
    if (existing && Date.now() - existing.lastSentAt.getTime() < 30000) {
      return res.status(429).json({ success: false, message: 'Wait 30 seconds before requesting another code.' });
    }
    const otp = crypto.randomInt(100000, 1000000).toString();
    const record = await DeveloperEmailVerification.findOneAndUpdate({ email }, {
      $set: { otpHash: hashDevVerification(otp), expiresAt: new Date(Date.now() + 600000), attempts: 0, lastSentAt: new Date(), verifiedAt: null, tokenHash: null }
    }, { upsert: true, new: true });
    try {
      await emailService.sendPasswordResetOTP({ toEmail: email, recipientName: 'Administrator', otp, purpose: 'developer-admin' });
    } catch (error) {
      await DeveloperEmailVerification.deleteOne({ _id: record._id, otpHash: hashDevVerification(otp) });
      return res.status(503).json({ success: false, message: 'Could not send the admin verification email. Check email delivery and try again.' });
    }
    return res.json({ success: true, message: 'Verification code sent to the admin email.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not request admin email verification.' });
  }
};

exports.verifyAdminEmailOtp = async (req, res) => {
  try {
    const email = normalizeAdminEmail(req.body.email);
    const otp = String(req.body.otp || '').trim();
    if (!/^\d{6}$/.test(otp)) return res.status(400).json({ success: false, message: 'Enter the 6-digit verification code.' });
    const record = await DeveloperEmailVerification.findOne({ email, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 }, otpHash: { $ne: null } });
    if (!record) return res.status(400).json({ success: false, message: 'Code expired or invalid. Request a new code.' });
    if (record.otpHash !== hashDevVerification(otp)) {
      await DeveloperEmailVerification.updateOne({ _id: record._id }, { $inc: { attempts: 1 } });
      return res.status(400).json({ success: false, message: 'Incorrect verification code.' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const updated = await DeveloperEmailVerification.findOneAndUpdate({ _id: record._id, otpHash: hashDevVerification(otp), attempts: { $lt: 5 }, expiresAt: { $gt: new Date() } }, {
      $set: { otpHash: null, verifiedAt: new Date(), tokenHash: hashDevVerification(token), expiresAt: new Date(Date.now() + 600000) }
    });
    if (!updated) return res.status(400).json({ success: false, message: 'Code expired or already used.' });
    return res.json({ success: true, verificationToken: token, message: 'Admin email verified.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Could not verify admin email.' });
  }
};

const DEV_KEY = process.env.DEV_ACCESS_KEY || 'srujan@0513';
const JWT_SECRET = process.env.JWT_SECRET || 'metricsedu_secret_key_2026';

// ── Developer Authentication ────────────────────────────────────────────────
exports.authenticateDev = async (req, res) => {
  try {
    const { accessKey } = req.body;
    if (!accessKey || !accessKey.trim()) {
      return res.status(401).json({ success: false, message: 'Developer access key is required.' });
    }

    const keyStr = accessKey.trim();
    let memberLabel = 'Core Team Lead';

    if (keyStr === DEV_KEY) {
      memberLabel = 'Srujan Hannikeri';
    } else {
      const dbKey = await DeveloperKey.findOne({ key: keyStr, isActive: true });
      if (!dbKey) {
        return res.status(401).json({ success: false, message: 'Invalid or revoked developer access key.' });
      }
      dbKey.lastUsedAt = new Date();
      await dbKey.save();
      memberLabel = dbKey.label || 'Team Member';
    }

    const token = jwt.sign(
      { role: 'developer', name: memberLabel },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.json({
      success: true,
      token,
      memberLabel,
      message: 'Developer access granted. Welcome to MetricsEdu Core Console.'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── Middleware for dev route authorization ──────────────────────────────────
exports.requireDevAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const devHeader = req.headers['x-dev-key'];

    if (devHeader) {
      const cleanDevKey = devHeader.trim();
      if (cleanDevKey === DEV_KEY || await DeveloperKey.exists({ key: cleanDevKey, isActive: true })) {
        req.isDev = true;
        return next();
      }
    }

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      if (token === DEV_KEY || await DeveloperKey.exists({ key: token, isActive: true })) {
        req.isDev = true;
        return next();
      }
      try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.role === 'developer' || decoded.role === 'admin') {
          req.isDev = true;
          return next();
        }
      } catch (jwtErr) {
        if (token === DEV_KEY) {
          req.isDev = true;
          return next();
        }
      }
    }

    return res.status(401).json({ success: false, message: 'Developer authentication required.' });
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Invalid or expired developer session.' });
  }
};

// ── Platform Analytics & Institutions Overview ─────────────────────────────
exports.getPlatformMetrics = async (req, res) => {
  try {
    // 1. Find all tenant admins (institution owners)
    const activeWindowCutoff = new Date(Date.now() - 15 * 60 * 1000);
    const activeFilter = {
      isActive: true,
      currentSessionId: { $ne: null },
      lastActiveAt: { $gte: activeWindowCutoff }
    };

    const adminOwners = await User.find({ role: 'admin', createdByAdmin: null })
      .select('name email adminId institutionType institutionName createdAt isActive currentSessionId lastActiveAt')
      .sort({ createdAt: -1 })
      .lean();

    // 2. Fetch counts per institution
    const institutionStats = await Promise.all(
      adminOwners.map(async (admin) => {
        const [students, teachers, activeCount] = await Promise.all([
          User.countDocuments({ createdByAdmin: admin._id, role: 'student' }),
          User.countDocuments({ createdByAdmin: admin._id, role: 'teacher' }),
          User.countDocuments({ createdByAdmin: admin._id, ...activeFilter })
        ]);
        const adminOnline = Boolean(
          admin.isActive &&
          admin.currentSessionId &&
          admin.lastActiveAt &&
          new Date(admin.lastActiveAt) >= activeWindowCutoff
        );

        return {
          id: admin._id,
          institutionName: admin.institutionName || admin.name,
          institutionType: admin.institutionType,
          adminName: admin.name,
          adminEmail: admin.email,
          adminId: admin.adminId || 'AD001',
          createdAt: admin.createdAt,
          isActive: admin.isActive,
          studentCount: students,
          teacherCount: teachers,
          activeCount: activeCount + (adminOnline ? 1 : 0),
          totalUsers: students + teachers + 1
        };
      })
    );

    // 3. Platform-wide totals
    const [totalUsers, totalStudents, totalTeachers, totalActive] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ role: 'student' }),
      User.countDocuments({ role: 'teacher' }),
      User.countDocuments(activeFilter)
    ]);

    return res.json({
      success: true,
      totals: {
        institutions: adminOwners.length,
        students: totalStudents,
        teachers: totalTeachers,
        totalUsers,
        activeUsers: totalActive
      },
      institutions: institutionStats
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── ID & USN Generator Tool ────────────────────────────────────────────────
const getIdNamespace = ({ idType, instituteCode, deptCode, year }) => {
  const inst = String(instituteCode || '').trim().toUpperCase().slice(0, 2);
  const dept = String(deptCode || 'CS').trim().toUpperCase().slice(0, 2);
  const regYear = String(year || new Date().getFullYear() % 100).trim().slice(-2);
  return {
    role: idType,
    field: idType === 'admin' ? 'adminId' : idType === 'teacher' ? 'teacherId' : 'usn',
    prefix: idType === 'admin'
      ? `AD${inst}`
      : idType === 'teacher'
        ? `TH${inst}${dept}`
        : `${inst}${regYear}${dept}`
  };
};

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const getIdResults = async ({ idType, instituteCode, deptCode, year }, additionalIds = []) => {
  const namespace = getIdNamespace({ idType, instituteCode, deptCode, year });
  const prefixRegex = { $regex: `^${escapeRegex(namespace.prefix)}`, $options: 'i' };
  const [registeredIds, registeredUsers] = await Promise.all([
    GeneratedId.find({ idType, id: prefixRegex }).select('id').lean(),
    User.find({ role: namespace.role, [namespace.field]: prefixRegex })
      .select(`${namespace.field} name`)
      .lean()
  ]);
  const usersById = new Map(
    registeredUsers.map(user => [String(user[namespace.field] || '').trim().toUpperCase(), user])
  );
  const ids = new Set([
    ...registeredIds.map(record => String(record.id || '').trim().toUpperCase()),
    ...additionalIds.map(id => String(id).trim().toUpperCase()),
    ...usersById.keys()
  ]);

  return [...ids].filter(Boolean).map(id => {
    const registeredUser = usersById.get(id);
    return {
      id,
      registered: Boolean(registeredUser),
      registeredName: registeredUser?.name || null,
      available: !registeredUser
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
};

exports.getGeneratedIds = async (req, res) => {
  try {
    const { idType, instituteCode, deptCode, year } = req.query;
    if (!['admin', 'teacher', 'student'].includes(idType)) {
      return res.status(400).json({ success: false, message: 'Invalid ID type. Choose admin, teacher, or student.' });
    }

    const inst = String(instituteCode || '').trim().toUpperCase().slice(0, 2);
    if (inst.length < 2) {
      return res.status(400).json({ success: false, message: 'Institute code must be exactly 2 characters (e.g. MS, RI).' });
    }

    const results = await getIdResults({ idType, instituteCode: inst, deptCode, year });
    return res.json({
      success: true,
      idType,
      count: results.length,
      availableCount: results.filter(result => result.available).length,
      results
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.generateIds = async (req, res) => {
  try {
    const {
      idType, // 'admin' | 'teacher' | 'student'
      instituteCode, // e.g. "MS" (2 chars)
      deptCode, // e.g. "CS" (2 chars)
      year, // e.g. "25" (2 digits)
      startNumber = 1,
      count = 10
    } = req.body;

    if (!['admin', 'teacher', 'student'].includes(idType)) {
      return res.status(400).json({ success: false, message: 'Invalid ID type. Choose admin, teacher, or student.' });
    }

    const inst = String(instituteCode || '').trim().toUpperCase().slice(0, 2);
    if (inst.length < 2) {
      return res.status(400).json({ success: false, message: 'Institute code must be exactly 2 characters (e.g. MS, RI).' });
    }

    const start = Math.max(1, parseInt(startNumber, 10) || 1);
    const totalCount = Math.min(500, Math.max(1, parseInt(count, 10) || 1));

    const generated = [];

    if (idType === 'admin') {
      // Rule: "ad" + 2 char of institute name + unique 3 digit number
      for (let i = 0; i < totalCount; i++) {
        const numStr = String(start + i).padStart(3, '0');
        const id = `AD${inst}${numStr}`;
        generated.push(id);
      }
    } else if (idType === 'teacher') {
      // Rule: "th" + 2 char of institute name + 2 char of dept name (CS, IS etc) + unique 3 digit number
      const dept = String(deptCode || 'CS').trim().toUpperCase().slice(0, 2);
      for (let i = 0; i < totalCount; i++) {
        const numStr = String(start + i).padStart(3, '0');
        const id = `TH${inst}${dept}${numStr}`;
        generated.push(id);
      }
    } else if (idType === 'student') {
      // Rule: 2 char of institute name + registered year (24, 25, 26 etc) + 2 char of dept name (CS, IS etc) + unique 3 digit number
      const regYear = String(year || new Date().getFullYear() % 100).trim().slice(-2);
      const dept = String(deptCode || 'CS').trim().toUpperCase().slice(0, 2);
      for (let i = 0; i < totalCount; i++) {
        const numStr = String(start + i).padStart(3, '0');
        const id = `${inst}${regYear}${dept}${numStr}`;
        generated.push(id);
      }
    }

    // Persist each generated ID before returning the refreshed namespace results.
    await GeneratedId.bulkWrite(generated.map(id => ({
      updateOne: {
        filter: { idType, id },
        update: {
          $setOnInsert: {
            instituteCode: inst,
            departmentCode: ['student', 'teacher'].includes(idType)
              ? String(deptCode || 'CS').trim().toUpperCase().slice(0, 2)
              : '',
            registeredYear: idType === 'student'
              ? String(year || new Date().getFullYear() % 100).trim().slice(-2)
              : ''
          }
        },
        upsert: true
      }
    })), { ordered: false });

    const results = await getIdResults({ idType, instituteCode: inst, deptCode, year }, generated);

    return res.json({
      success: true,
      idType,
      count: results.length,
      availableCount: results.filter(r => r.available).length,
      results
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── Bug & Feedback Management ──────────────────────────────────────────────
exports.getAllBugs = async (req, res) => {
  try {
    const { status, type, severity } = req.query;
    const isValidFilter = (v) => v && v !== 'all' && v !== 'undefined' && v !== 'null';
    const filter = {};
    if (isValidFilter(status)) filter.status = status;
    if (isValidFilter(type)) filter.type = type;
    if (isValidFilter(severity)) filter.severity = severity;

    const [bugs, total, open, investigating, resolved] = await Promise.all([
      BugFeedback.find(filter).sort({ createdAt: -1 }).limit(300).lean(),
      BugFeedback.countDocuments(),
      BugFeedback.countDocuments({ status: 'open' }),
      BugFeedback.countDocuments({ status: 'investigating' }),
      BugFeedback.countDocuments({ status: 'resolved' })
    ]);

    const counts = { total, open, investigating, resolved };

    return res.json({ success: true, counts, bugs });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateBugStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, devNotes } = req.body;

    const update = {};
    if (status) update.status = status;
    if (devNotes !== undefined) update.devNotes = devNotes;

    const updated = await BugFeedback.findByIdAndUpdate(id, { $set: update }, { new: true });
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Bug report not found.' });
    }

    return res.json({ success: true, message: 'Status updated successfully.', bug: updated });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.deleteBug = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await BugFeedback.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Bug report not found.' });
    }
    return res.json({ success: true, message: 'Bug report deleted.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ── Register New Institution ────────────────────────────────────────────────
exports.createInstitution = async (req, res) => {
  try {
    const {
      institutionName,
      institutionType = 'institute',
      instituteCode,
      adminId,
      adminName,
      adminEmail,
      adminPassword,
      invitationalPassword,
      emailVerificationToken
    } = req.body;

    if (!institutionName?.trim()) {
      return res.status(400).json({ success: false, message: 'Institution name is required.' });
    }
    if (!adminEmail?.trim() || !adminPassword?.trim()) {
      return res.status(400).json({ success: false, message: 'Admin email and password are required.' });
    }
    if (!invitationalPassword?.trim()) {
      return res.status(400).json({ success: false, message: 'Invitational password is required.' });
    }

    const cleanEmail = adminEmail.trim().toLowerCase();
    if (!emailVerificationToken) {
      return res.status(400).json({ success: false, message: 'Verify the admin email before registering the institution.' });
    }
    const existingEmail = await User.findOne({ email: cleanEmail });
    if (existingEmail) {
      return res.status(400).json({ success: false, message: 'An account with this email already exists.' });
    }

    // Resolve 2-character code
    const code = normalizeInstitutionCode(instituteCode || institutionName.replace(/[^a-zA-Z]/g, '').slice(0, 2));
    if (!isInstitutionCodeValid(code)) {
      return res.status(400).json({ success: false, message: 'Enter exactly two letters or digits for the institution code.' });
    }
    if (await findInstitutionUsingCode(code)) {
      return res.status(409).json({ success: false, message: `Code ${code} is already used by another institution. Choose a different code.` });
    }

    // Resolve Admin ID following formula: "AD" + 2 char of institute + "001"
    const resolvedAdminId = adminId ? adminId.trim().toUpperCase() : `AD${code}001`;

    // Ensure Admin ID uniqueness
    const existingAdmin = await User.findOne({ adminId: resolvedAdminId });
    if (existingAdmin) {
      return res.status(409).json({ success: false, message: `Admin ID ${resolvedAdminId} is already in use.` });
    }

    const invitationCodeHash = crypto.createHash('sha256').update(invitationalPassword.trim()).digest('hex');

    const newAdmin = new User({
      name: adminName?.trim() || `${institutionName.trim()} Administration`,
      email: cleanEmail,
      password: adminPassword,
      role: 'admin',
      adminId: resolvedAdminId,
      instituteCode: code,
      institutionName: institutionName.trim(),
      institutionType: ['institute', 'school', 'pu_college', 'diploma'].includes(institutionType) ? institutionType : 'institute',
      createdByAdmin: null,
      adminInvitationCodeHash: invitationCodeHash,
      isActive: true
    });

    // The code is the reservation document's unique ID, including concurrent registrations.
    try {
      await InstitutionCode.create({ _id: code, institutionName: institutionName.trim(), admin: newAdmin._id });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ success: false, message: `Code ${code} is already used by another institution. Choose a different code.` });
      throw error;
    }
    let verification;
    try {
      verification = await DeveloperEmailVerification.findOneAndDelete({
      email: cleanEmail,
      tokenHash: hashDevVerification(String(emailVerificationToken)),
      verifiedAt: { $ne: null },
      expiresAt: { $gt: new Date() }
      });
      if (!verification) {
        await InstitutionCode.deleteOne({ _id: code, admin: newAdmin._id });
        return res.status(400).json({ success: false, message: 'Admin email verification expired. Verify the email again.' });
      }
      await newAdmin.save();
    } catch (error) {
      await InstitutionCode.deleteOne({ _id: code, admin: newAdmin._id });
      throw error;
    }
    let welcomeEmailSent = true;
    try {
      const result = await emailService.sendAdminInvitationEmail({
        toEmail: newAdmin.email,
        recipientName: newAdmin.name,
        institutionName: newAdmin.institutionName,
        adminId: resolvedAdminId,
        adminPassword,
        invitationCode: invitationalPassword.trim()
      });
      welcomeEmailSent = !result.skipped;
    } catch (error) {
      welcomeEmailSent = false;
      console.error('New institution admin welcome email delivery failed:', error.message);
    }

    return res.status(201).json({
      success: true,
      message: welcomeEmailSent
        ? `Institution "${institutionName}" registered. Welcome email sent to the first administrator.`
        : `Institution "${institutionName}" registered with Admin ID ${resolvedAdminId}, but the welcome email could not be sent.`,
      welcomeEmailSent,
      institution: {
        id: newAdmin._id,
        institutionName: newAdmin.institutionName,
        institutionType: newAdmin.institutionType,
        adminName: newAdmin.name,
        adminEmail: newAdmin.email,
        adminId: newAdmin.adminId,
        instituteCode: code,
        createdAt: newAdmin.createdAt
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};


// ── Team Key Management ──────────────────────────────────────────────────────
exports.getDevKeys = async (req, res) => {
  try {
    const keys = await DeveloperKey.find().sort({ createdAt: -1 }).lean();
    return res.json({
      success: true,
      masterKey: DEV_KEY,
      keys
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.createDevKey = async (req, res) => {
  try {
    const { label, role = 'developer', customKey } = req.body;
    if (!label?.trim()) {
      return res.status(400).json({ success: false, message: 'Team member name or label is required.' });
    }

    let generatedKey = customKey?.trim();
    if (!generatedKey) {
      const p1 = crypto.randomBytes(3).toString('hex');
      const p2 = crypto.randomBytes(3).toString('hex');
      generatedKey = `metrics-dev-${p1}-${p2}`;
    }

    if (generatedKey === DEV_KEY || await DeveloperKey.findOne({ key: generatedKey })) {
      return res.status(400).json({ success: false, message: 'This developer key already exists. Try generating another.' });
    }

    const newKey = await DeveloperKey.create({
      key: generatedKey,
      label: label.trim(),
      role: ['lead_developer', 'developer', 'qa_engineer'].includes(role) ? role : 'developer',
      createdBy: 'Primary Developer',
      isActive: true
    });

    return res.status(201).json({
      success: true,
      message: `Master key created successfully for ${label}!`,
      key: newKey
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.toggleDevKey = async (req, res) => {
  try {
    const { id } = req.params;
    const keyRecord = await DeveloperKey.findById(id);
    if (!keyRecord) {
      return res.status(404).json({ success: false, message: 'Developer key not found.' });
    }
    keyRecord.isActive = !keyRecord.isActive;
    await keyRecord.save();

    return res.json({
      success: true,
      message: `Key ${keyRecord.isActive ? 'activated' : 'revoked'} successfully.`,
      key: keyRecord
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.deleteDevKey = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await DeveloperKey.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Developer key not found.' });
    }
    return res.json({ success: true, message: 'Developer key deleted permanently.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
