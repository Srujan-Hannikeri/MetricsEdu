const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const Verification = require('../models/AdminIdentityVerification');
const emailService = require('../services/emailService');
const { isTestingModeEnabled } = require('../services/testingModeService');
const { getTenantAdminId, getInstitutionTypeFilter } = require('../config/institutions');

function targetFilter(req) {
  return {
    _id: req.params.userId,
    createdByAdmin: getTenantAdminId(req.user),
    institutionType: getInstitutionTypeFilter(req.user.institutionType),
    role: { $in: ['student', 'teacher'] }
  };
}

function hashCode(id, purpose, code) {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required.');
  return crypto.createHmac('sha256', process.env.JWT_SECRET)
    .update(String(id) + ':' + purpose + ':' + code).digest('hex');
}

function matchesCode(id, purpose, code, expected) {
  if (!/^\d{6}$/.test(String(code || '')) || !expected) return false;
  const actual = Buffer.from(hashCode(id, purpose, code), 'hex');
  const stored = Buffer.from(expected, 'hex');
  return actual.length === stored.length && crypto.timingSafeEqual(actual, stored);
}

exports.requestChange = async (req, res) => {
  try {
    if (!getTenantAdminId(req.user) || !mongoose.isValidObjectId(req.params.userId)) {
      return res.status(400).json({ success: false, message: 'Invalid user.' });
    }
    const { field } = req.body;
    const value = String(req.body.value || '').trim();
    if (!['name', 'email'].includes(field) || (field === 'name' && (value.length < 2 || value.length > 100)) ||
        (field === 'email' && (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)))) {
      return res.status(400).json({ success: false, message: 'Enter a valid name or email address.' });
    }
    const normalized = field === 'email' ? value.toLowerCase() : value;
    const user = await User.findOne(targetFilter(req)).select('name email').lean();
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });
    if (normalized === user[field]) return res.status(400).json({ success: false, message: 'The value is unchanged.' });
    if (field === 'email' && await User.exists({ email: normalized })) {
      return res.status(409).json({ success: false, message: 'This email is already in use.' });
    }
    if (await isTestingModeEnabled()) {
      const changes = { [field]: normalized };
      if (field === 'email') changes.currentSessionId = null;
      const result = await User.updateOne(
        { ...targetFilter(req), email: user.email },
        { $set: changes },
        { runValidators: true }
      );
      if (!result.matchedCount) return res.status(409).json({ success: false, message: 'The user changed. Try again.' });
      return res.json({ success: true, verificationSkipped: true, message: 'User updated. OTP skipped in testing mode.' });
    }
    const id = new mongoose.Types.ObjectId();
    const currentCode = crypto.randomInt(100000, 1000000).toString();
    let newCode = '';
    if (field === 'email') {
      do { newCode = crypto.randomInt(100000, 1000000).toString(); } while (newCode === currentCode);
    }
    const now = new Date();
    const record = {
      _id: id, admin: req.user._id, user: user._id, field, value: normalized,
      originalEmail: user.email, currentHash: hashCode(id, 'current', currentCode),
      newHash: newCode ? hashCode(id, 'new', newCode) : '', attempts: 0,
      createdAt: now, expiresAt: new Date(now.getTime() + 10 * 60 * 1000)
    };
    try {
      await Verification.deleteOne({
        admin: req.user._id, user: user._id, createdAt: { $lte: new Date(now.getTime() - 60000) }
      });
      await Verification.create(record);
    } catch (error) {
      if (error.code === 11000) return res.status(429).json({ success: false, message: 'Wait 60 seconds before requesting another code.' });
      throw error;
    }
    try {
      await emailService.sendPasswordResetOTP({ toEmail: user.email, recipientName: user.name, otp: currentCode, purpose: 'admin-identity' });
      if (newCode) await emailService.sendPasswordResetOTP({ toEmail: normalized, recipientName: user.name, otp: newCode, purpose: 'admin-identity' });
    } catch (error) {
      await Verification.deleteOne({ _id: id });
      return res.status(503).json({ success: false, message: 'Verification email could not be sent. Check email delivery and try again.' });
    }
    return res.json({ success: true, challengeId: id, message: field === 'email'
      ? 'Codes sent to the current and new email addresses.' : 'Code sent to the registered email address.' });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: 'This email is already in use.' });
    return res.status(500).json({ success: false, message: 'Could not request verification.' });
  }
};

exports.confirmChange = async (req, res) => {
  try {
    const { challengeId, currentOtp, newOtp } = req.body;
    if (!getTenantAdminId(req.user) || !mongoose.isValidObjectId(req.params.userId) || !mongoose.isValidObjectId(challengeId)) {
      return res.status(400).json({ success: false, message: 'Invalid verification request.' });
    }
    const filter = {
      _id: challengeId, admin: req.user._id, user: req.params.userId,
      expiresAt: { $gt: new Date() }, attempts: { $lt: 5 }
    };
    const record = await Verification.findOneAndUpdate(filter, { $inc: { attempts: 1 } }, { returnDocument: 'after' });
    if (!record || !matchesCode(record._id, 'current', currentOtp, record.currentHash) ||
        (record.field === 'email' && !matchesCode(record._id, 'new', newOtp, record.newHash))) {
      return res.status(400).json({ success: false, message: 'Incorrect or expired code. Request a new code after five attempts.' });
    }
    const user = await User.findOne({ ...targetFilter(req), email: record.originalEmail }).select('_id email').lean();
    if (!user) return res.status(409).json({ success: false, message: 'The user changed. Request a new code.' });
    const claimed = await Verification.findOneAndDelete({ _id: record._id, admin: req.user._id });
    if (!claimed) return res.status(409).json({ success: false, message: 'This code has already been used.' });
    const changes = { [record.field]: record.value };
    if (record.field === 'email') changes.currentSessionId = null;
    const updated = await User.updateOne({ ...targetFilter(req), email: record.originalEmail }, { $set: changes }, { runValidators: true });
    if (!updated.matchedCount) return res.status(409).json({ success: false, message: 'The user changed. Request a new code.' });
    return res.json({ success: true, message: record.field === 'email' ? 'Email updated and verified.' : 'Name updated and verified.' });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: 'This email is already in use.' });
    return res.status(500).json({ success: false, message: 'Could not update the user.' });
  }
};
