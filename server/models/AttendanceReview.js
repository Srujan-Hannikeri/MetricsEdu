const mongoose = require('mongoose');

const boxSchema = new mongoose.Schema({
  x: Number, y: Number, width: Number, height: Number
}, { _id: false });
const correctionSchema = new mongoose.Schema({
  box: { type: boxSchema, required: true },
  action: { type: String, enum: ['remove', 'clear', 'assign'], required: true },
  regionSignature: { type: String, default: '' },
  faceDescriptor: { type: [Number], default: [] },
  studentId: { type: String, default: null }
}, { _id: false });

const schema = new mongoose.Schema({
  _id: { type: String },
  course: { type: mongoose.Schema.Types.ObjectId, default: null },
  scope: { type: String, required: true, index: true },
  kind: { type: String, enum: ['photo'], default: 'photo' },
  reference: { type: String, required: true },
  signature: { type: String, default: '' },
  corrections: { type: [correctionSchema], default: [] }
}, { timestamps: true });
schema.index({ scope: 1, kind: 1, reference: 1 }, { unique: true });
module.exports = mongoose.model('AttendanceReview', schema);
