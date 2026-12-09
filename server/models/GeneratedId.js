const mongoose = require('mongoose');

const generatedIdSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
    uppercase: true,
    trim: true
  },
  idType: {
    type: String,
    enum: ['admin', 'teacher', 'student'],
    required: true
  },
  instituteCode: {
    type: String,
    required: true,
    uppercase: true,
    trim: true
  },
  departmentCode: {
    type: String,
    default: ''
  },
  registeredYear: {
    type: String,
    default: ''
  },
  generatedAt: {
    type: Date,
    default: Date.now
  }
});

generatedIdSchema.index({ idType: 1, id: 1 }, { unique: true });

module.exports = mongoose.model('GeneratedId', generatedIdSchema);
