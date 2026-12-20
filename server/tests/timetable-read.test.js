const test = require('node:test');
const assert = require('node:assert/strict');
const Course = require('../models/Course');
const User = require('../models/User');
const Semester = require('../models/Semester');
const Timetable = require('../models/Timetable');
const { getTimetables, getTeacherTimetable } = require('../controllers/adminController');

const id = n => n.toString(16).padStart(24, '0');
const course = { _id: id(1), code: 'CS1', title: 'Algorithms', teacher: id(2), branch: 'CS', semester: 1 };
const teacher = { _id: id(2), name: 'Faculty', teacherId: 'T1' };
const slot = { _id: id(3), course: id(1), teacher: id(2), day: 'Monday', division: 'A' };
const query = rows => ({ select() { return this; }, sort() { return this; }, lean: async () => rows });
const response = () => ({ statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('student timetable reads the cohort without running setup repair when current', async t => {
  const courses = t.mock.method(Course, 'find', () => query([course]));
  const slots = t.mock.method(Timetable, 'find', () => query([slot]));
  t.mock.method(Semester, 'exists', async () => null);
  t.mock.method(User, 'find', () => query([teacher]));
  const res = response();
  await getTimetables({ user: { role: 'student', createdByAdmin: id(4), institutionType: 'institute',
    branch: 'CS', semester: 1, division: 'A' }, query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.slots[0].course.code, 'CS1');
  assert.equal(res.body.slots[0].teacher.name, 'Faculty');
  assert.equal(courses.mock.callCount(), 1);
  assert.equal(slots.mock.callCount(), 1);
  assert.equal(courses.mock.calls[0].arguments[0].createdByAdmin, id(4));
});

test('teacher timetable reuses authenticated teacher details', async t => {
  t.mock.method(Course, 'find', () => query([course]));
  t.mock.method(Timetable, 'find', () => query([slot]));
  t.mock.method(Semester, 'exists', async () => null);
  const users = t.mock.method(User, 'find');
  const res = response();
  await getTeacherTimetable({ user: { ...teacher, role: 'teacher', createdByAdmin: id(4),
    institutionType: 'institute', branch: 'CS' }, params: { teacherId: id(2) }, query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.slots[0].teacher.teacherId, 'T1');
  assert.equal(users.mock.callCount(), 0);
});
