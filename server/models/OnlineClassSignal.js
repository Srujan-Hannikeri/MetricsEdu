const mongoose = require('mongoose');

const onlineClassSignalSchema = new mongoose.Schema({
  classId: {
    type: String,
    required: true,
    index: true
  },
  seq: {
    type: Number,
    required: true,
    index: true
  },
  from: {
    type: String,
    required: true
  },
  fromName: {
    type: String,
    default: ''
  },
  to: {
    type: String,
    default: 'all',
    index: true
  },
  type: {
    type: String,
    required: true
  },
  payload: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  timestamp: {
    type: Number,
    required: true
  },
  createdAt: {
    type: Date,
    default: Date.now,
    expires: 120 // Auto-delete after 120 seconds via MongoDB TTL index
  }
});

onlineClassSignalSchema.index({ classId: 1, seq: 1 });

module.exports = mongoose.model('OnlineClassSignal', onlineClassSignalSchema);
