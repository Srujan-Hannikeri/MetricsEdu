const mongoose = require('mongoose');
const User = require('../models/User');
const State = require('../models/DivisionAllocationState');
const { INSTITUTIONS, normalizeInstitutionType, getInstitutionTypeFilter, getTenantAdminId } = require('../config/institutions');

function getScope(req) {
  const adminId = getTenantAdminId(req.user);
  const type = normalizeInstitutionType(req.user.institutionType || 'institute');
  const config = INSTITUTIONS[type];
  const input = req.method === 'GET' ? req.query : req.body;
  if (!adminId || !config) return null;
  let cohort;
  if (config.branches) {
    const semester = Number(input.semester);
    if (!config.branches.includes(input.branch) || !config.semesters.includes(semester)) return null;
    cohort = { branch: input.branch, semester };
  } else if (config.standards) {
    if (!config.standards.includes(input.standard)) return null;
    cohort = { standard: input.standard };
  } else {
    if (!config.pucYears.includes(input.pucYear) || !config.pucDepts.includes(input.pucDept)) return null;
    cohort = { pucYear: input.pucYear, pucDept: input.pucDept };
  }
  const scopeKey = JSON.stringify([type, cohort]);
  return {
    state: { _id: `${adminId}:${scopeKey}`, adminId, scopeKey },
    students: { createdByAdmin: adminId, institutionType: getInstitutionTypeFilter(type), role: 'student', ...cohort }
  };
}

exports.getState = async (req, res) => {
  try {
    const scope = getScope(req);
    if (!scope) return res.status(400).json({ success: false, message: 'Select a valid academic cohort.' });
    const state = await State.findOne(scope.state).lean();
    // Existing allocations are treated as saved until explicitly reopened.
    const locked = state ? state.locked : Boolean(await User.exists({ ...scope.students, divisionAllocated: true }));
    return res.json({ success: true, locked, saving: Boolean(state?.saving) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.allocate = async (req, res) => {
  try {
    const scope = getScope(req);
    if (!scope) return res.status(400).json({ success: false, message: 'Select a valid academic cohort.' });
    const { mode } = req.body;
    if (mode === 'edit') {
      const state = await State.findOneAndUpdate(
        { ...scope.state, $or: [{ saving: { $ne: true } }, { updatedAt: { $lt: new Date(Date.now() - 120000) } }] },
        { $set: { locked: false, saving: false, updatedAt: new Date() } },
        { upsert: true, returnDocument: 'after' }
      );
      return res.json({ success: true, locked: state.locked });
    }
    const state = await State.findOne(scope.state).lean();
    const locked = state ? state.locked : Boolean(await User.exists({ ...scope.students, divisionAllocated: true }));
    if (locked || state?.saving) return res.status(409).json({ success: false, message: 'Select Edit to reopen this allocation.' });
    if (mode === 'auto') {
      const divisions = [...new Set((Array.isArray(req.body.divisionsList) ? req.body.divisionsList : []).map(value => String(value).toUpperCase()))];
      if (!divisions.length || divisions.some(value => !/^[A-F]$/.test(value))) {
        return res.status(400).json({ success: false, message: 'Select valid divisions.' });
      }
      const students = await User.find(scope.students).select('_id').sort({ usn: 1, name: 1, _id: 1 }).lean();
      return res.json({ success: true, allocations: students.map((student, index) => ({
        studentId: student._id, division: divisions[index % divisions.length]
      })) });
    }
    if (mode !== 'save' || !Array.isArray(req.body.allocations) || !req.body.allocations.length) {
      return res.status(400).json({ success: false, message: 'Provide the allocation to save.' });
    }
    const allocations = req.body.allocations;
    if (allocations.some(item => !item || typeof item !== 'object')) {
      return res.status(400).json({ success: false, message: 'Invalid allocation.' });
    }
    const ids = allocations.map(item => String(item.studentId || ''));
    if (new Set(ids).size !== ids.length || ids.some(id => !mongoose.isValidObjectId(id)) ||
        allocations.some(item => !/^[A-F]$/.test(item.division))) {
      return res.status(400).json({ success: false, message: 'Invalid student or division.' });
    }
    const [count, cohortCount] = await Promise.all([
      User.countDocuments({ ...scope.students, _id: { $in: ids } }),
      User.countDocuments(scope.students)
    ]);
    if (count !== ids.length || cohortCount !== ids.length) {
      return res.status(400).json({ success: false, message: 'The student list has changed. Reload the allocation before saving.' });
    }
    try {
      await State.findOneAndUpdate(
        { ...scope.state, locked: { $ne: true }, saving: { $ne: true } },
        { $set: { locked: true, saving: true, updatedAt: new Date() } },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ success: false, message: 'Allocation is locked. Select Edit first.' });
      throw error;
    }
    try {
      await User.bulkWrite(allocations.map(item => ({ updateOne: {
        filter: { ...scope.students, _id: item.studentId },
        update: { $set: { division: item.division, section: item.division, divisionAllocated: true } }
      } })));
      await State.updateOne(scope.state, { $set: { saving: false, locked: true, updatedAt: new Date() } });
    } catch (error) {
      await State.updateOne(scope.state, { $set: { saving: false, locked: false } });
      throw error;
    }
    return res.json({ success: true, locked: true, message: 'Division allocation saved and locked.' });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ success: false, message: 'Allocation is currently being saved.' });
    return res.status(500).json({ success: false, message: error.message });
  }
};
