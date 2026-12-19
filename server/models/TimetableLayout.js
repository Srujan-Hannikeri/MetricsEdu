const mongoose = require('mongoose');

const rowSchema = new mongoose.Schema({
  id: { type: String, required: true },
  type: { type: String, enum: ['period', 'break'], required: true },
  time: { type: String, required: true },
  label: { type: String, required: true }
}, { _id: false });

module.exports = mongoose.model('TimetableLayout', new mongoose.Schema({
  _id: { type: String, required: true },
  rows: { type: [rowSchema], required: true },
  updatedAt: { type: Date, default: Date.now }
}));
