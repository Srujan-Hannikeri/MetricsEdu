const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  admin: { type: mongoose.Schema.Types.ObjectId, required: true },
  user: { type: mongoose.Schema.Types.ObjectId, required: true },
  field: { type: String, enum: ['name', 'email'], required: true },
  value: { type: String, required: true },
  originalEmail: { type: String, required: true },
  currentHash: { type: String, required: true },
  newHash: { type: String, default: '' },
  attempts: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true, index: { expires: 0 } }
});
schema.index({ admin: 1, user: 1 }, { unique: true });
module.exports = mongoose.model('AdminIdentityVerification', schema);
