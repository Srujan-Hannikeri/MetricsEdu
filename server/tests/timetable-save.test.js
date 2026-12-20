const test = require('node:test');
const assert = require('node:assert/strict');
const Course = require('../models/Course');
const User = require('../models/User');
const Timetable = require('../models/Timetable');
const { saveTimetableChanges } = require('../controllers/adminController');

const id = n => n.toString(16).padStart(24, '0');
const course = { _id: id(1), code: 'CS1', teacher: id(2), branch: 'CS', semester: 1, section: 'A' };
const teacher = { _id: id(2), name: 'Teacher', branch: 'CS' };
const slot = { _id: id(3), course: id(1), teacher: id(2), division: 'A', semester: 1, branch: 'CS',
  day: 'Monday', timeSlot: '08:30 AM - 09:25 AM', classroom: 'Room 1' };
const query = value => ({ select() { return this; }, session() { return this; }, lean: async () => value });
const request = () => ({ user: { _id: id(4), role: 'admin', institutionType: 'institute' }, body: {
  changes: [{ slotId: id(3), day: 'Tuesday', timeSlot: slot.timeSlot, courseId: id(1), teacherId: id(2), division: 'A' }]
} });
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('timetable save returns canonical slots after a guarded transaction', async t => {
  t.mock.method(Course, 'find', () => query([course]));
  t.mock.method(User, 'find', () => query([teacher]));
  t.mock.method(Timetable, 'find', () => query([slot]));
  t.mock.method(Timetable, 'startSession', async () => ({
    withTransaction: async fn => fn(), endSession: async () => {}
  }));
  let writes;
  t.mock.method(Timetable, 'bulkWrite', async ops => { writes = ops; return { matchedCount: 1, deletedCount: 0 }; });
  const res = response();
  await saveTimetableChanges(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.slots[0].day, 'Tuesday');
  assert.equal(writes[0].replaceOne.filter.day, 'Monday');
});

test('timetable save rejects a concurrent change', async t => {
  t.mock.method(Course, 'find', () => query([course]));
  t.mock.method(User, 'find', () => query([teacher]));
  t.mock.method(Timetable, 'find', () => query([slot]));
  t.mock.method(Timetable, 'startSession', async () => ({
    withTransaction: async fn => fn(), endSession: async () => {}
  }));
  t.mock.method(Timetable, 'bulkWrite', async () => ({ matchedCount: 0, deletedCount: 0 }));
  const res = response();
  await saveTimetableChanges(request(), res);
  assert.equal(res.statusCode, 409);
});

test('standalone MongoDB uses guarded fallback and returns saved slots', async t => {
  t.mock.method(Course, 'find', () => query([course]));
  t.mock.method(User, 'find', () => query([teacher]));
  t.mock.method(Timetable, 'find', () => query([slot]));
  t.mock.method(Timetable, 'startSession', async () => ({
    withTransaction: async () => { throw Object.assign(new Error('Transactions require a replica set'), { code: 20 }); },
    endSession: async () => {}
  }));
  let guard;
  t.mock.method(Timetable, 'replaceOne', async filter => { guard = filter; return { matchedCount: 1 }; });
  const res = response();
  await saveTimetableChanges(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(guard.day, 'Monday');
  assert.equal(res.body.slots[0].day, 'Tuesday');
});
