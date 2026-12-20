const test = require('node:test');
const assert = require('node:assert/strict');
const { compareStudentUsn } = require('../utils/studentOrder');

test('students sort by USN numerically, ignoring case, with missing USNs last', () => {
  const students = [{ usn: 'GI24CS10' }, { studentUsn: 'GI24CS2' }, { name: 'No USN' }, { usn: 'gi24cs1' }];
  assert.deepEqual(students.sort(compareStudentUsn).map(s => s.usn || s.studentUsn || s.name),
    ['gi24cs1', 'GI24CS2', 'GI24CS10', 'No USN']);
});

test('client and server use the same student ordering', async () => {
  const client = await import('../../client/src/utils/studentOrder.js');
  const students = [{ usn: 'B10' }, { usn: 'b2' }, { studentUsn: 'A03' }, { name: 'Unknown' }];
  assert.deepEqual([...students].sort(client.compareStudentUsn), [...students].sort(compareStudentUsn));
});
