const test = require('node:test');
const assert = require('node:assert/strict');
const { matchClassroomPhoto } = require('../services/deepfaceService');

const vector = (angle) => [Math.cos(angle), Math.sin(angle), ...Array(510).fill(0)];
const student = (id, angle, rejected = []) => ({
  _id: id, name: id, faceDescriptor: vector(angle),
  rejectedDeepFaceVariants: rejected.map(vector),
  deepFaceProfileSignature: JSON.stringify(['Facenet512', '', '', '', '', '', '']),
  profileDeepFaceVariants: []
});

test('matching respects rejection, ambiguity and the distance threshold', async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url) => ({
    ok: true,
    json: async () => url.endsWith('/represent')
      ? { results: [{ embedding: vector(0), facial_area: { x: 1, y: 2, w: 40, h: 40 } }] }
      : { deepface_installed: true }
  });
  try {
    const scan = (students) => matchClassroomPhoto(Buffer.from('test'), students);
    assert.deepEqual((await scan([student('A', 0.1)])).matchedStudentIds, ['A']);
    assert.deepEqual((await scan([student('A', 0.1, [0])])).matchedStudentIds, []);
    assert.deepEqual((await scan([student('A', 0.4), student('B', 0.45)])).matchedStudentIds, []);
    assert.deepEqual((await scan([student('A', 0.8)])).matchedStudentIds, []);
  } finally {
    global.fetch = originalFetch;
  }
});
