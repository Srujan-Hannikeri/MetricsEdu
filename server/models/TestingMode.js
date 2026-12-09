const mongoose = require('mongoose');

const testingModeSchema = new mongoose.Schema({
  _id: {
    type: String,
    default: 'testing-mode'
  },
  enabled: {
    type: Boolean,
    default: false
  }
}, { timestamps: true });

module.exports = mongoose.model('TestingMode', testingModeSchema);
