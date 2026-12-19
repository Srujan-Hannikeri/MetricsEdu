const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  adminId: { type: mongoose.Schema.Types.ObjectId, required: true },
  scopeKey: { type: String, required: true },
  locked: { type: Boolean, default: false },
  saving: { type: Boolean, default: false },
  updatedAt: { type: Date, default: Date.now }
});
schema.index({ adminId: 1, scopeKey: 1 }, { unique: true });
module.exports = mongoose.model('DivisionAllocationState', schema);
