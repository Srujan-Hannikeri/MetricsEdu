const mongoose = require('mongoose');

const institutionCodeSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  institutionName: { type: String, required: true },
  admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
}, { timestamps: true });

module.exports = mongoose.model('InstitutionCode', institutionCodeSchema);
