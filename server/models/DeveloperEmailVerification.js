const mongoose = require('mongoose');

const developerEmailVerificationSchema = new mongoose.Schema({
  email: { type: String, required: true, lowercase: true, trim: true, unique: true },
  otpHash: { type: String, default: null },
  expiresAt: { type: Date, required: true },
  attempts: { type: Number, default: 0 },
  lastSentAt: { type: Date, default: Date.now },
  verifiedAt: { type: Date, default: null },
  tokenHash: { type: String, default: null }
}, { timestamps: true });

developerEmailVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('DeveloperEmailVerification', developerEmailVerificationSchema);
