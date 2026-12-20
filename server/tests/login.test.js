const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { login } = require('../controllers/authController');

const response = () => ({
  statusCode: 200, headers: {},
  status(code) { this.statusCode = code; return this; },
  append(name, value) { this.headers[name] = value; return this; },
  json(body) { this.body = body; return this; }
});

test('login returns photo status without transferring angle photos', async t => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-only-secret';
  t.after(() => { if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  const password = await bcrypt.hash('test-password', 4);
  let pipeline, fields;
  t.mock.method(User, 'aggregate', async stages => {
    pipeline = stages;
    return [{ _id: '000000000000000000000001', password, isActive: true,
      photoAngleStatus: { front: true, left: true, right: false, top: false, bottom: false } }];
  });
  t.mock.method(User, 'findOneAndUpdate', () => ({
    select(value) { fields = value; return this; },
    lean: async () => ({ _id: '000000000000000000000001', role: 'teacher', email: 'teacher@example.com' })
  }));
  const res = response();
  await login({ body: { identifier: 'teacher@example.com', password: 'test-password', role: 'teacher' } }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.token);
  assert.equal(res.body.user.photoAngleStatus.left, true);
  assert.equal(res.body.user.profileAngles, undefined);
  assert.ok(!fields.split(' ').includes('profileAngles'));
  assert.ok(pipeline[2].$project.photoAngleStatus);
  assert.ok(res.headers['Server-Timing'].includes('password;dur='));
});

test('recent sessions still require explicit takeover', async t => {
  const password = await bcrypt.hash('test-password', 4);
  t.mock.method(User, 'aggregate', async () => [{
    _id: '000000000000000000000001', password, isActive: true,
    currentSessionId: 'existing', lastActiveAt: new Date()
  }]);
  const update = t.mock.method(User, 'findOneAndUpdate');
  const res = response();
  await login({ body: { identifier: 'T001', password: 'test-password', role: 'teacher' } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(update.mock.callCount(), 0);
});
