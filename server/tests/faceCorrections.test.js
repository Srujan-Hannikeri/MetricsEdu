const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const deepface = require('../services/deepfaceService');
const { learnDescriptor } = require('../controllers/studentController');

test('teacher corrections persist positive and rejected examples separately', async () => {
  const originals = { findOne: User.findOne, updateOne: User.updateOne,
    findByIdAndUpdate: User.findByIdAndUpdate, represent: deepface.represent };
  const descriptor = Array(128).fill(0.1);
  const embedding = Array(512).fill(0.2);
  let update;
  User.findOne = () => ({ select: () => ({ lean: async () => ({
    name: 'Test', faceDescriptorVariants: [], learnedDeepFaceVariants: []
  }) }) });
  User.updateOne = async (filter, value) => { update = value; };
  User.findByIdAndUpdate = (id, value) => {
    update = value;
    return { select: () => ({ lean: async () => ({ faceDescriptorVariants: [descriptor] }) }) };
  };
  deepface.represent = async () => [{ embedding }];
  const invoke = async (action) => {
    let result;
    const res = { status() { return this; }, json(value) { result = value; return this; } };
    await learnDescriptor({ user: { role: 'teacher' },
      body: { studentId: 'test', descriptor, faceCropBase64: 'test', action } }, res);
    return result;
  };
  try {
    assert.equal((await invoke('reject')).success, true);
    assert.equal(update.$push.rejectedFaceDescriptors.$each.length, 1);
    assert.equal(update.$push.rejectedDeepFaceVariants.$each.length, 1);
    const result = await invoke('learn');
    assert.equal(result.deepfaceVerified, true);
    assert.equal(update.$push.faceDescriptorVariants.$each.length, 1);
    assert.equal(update.$push.learnedDeepFaceVariants.$each.length, 1);
  } finally {
    User.findOne = originals.findOne;
    User.updateOne = originals.updateOne;
    User.findByIdAndUpdate = originals.findByIdAndUpdate;
    deepface.represent = originals.represent;
  }
});
