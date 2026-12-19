const crypto = require('crypto');
const Layout = require('../models/TimetableLayout');
const { INSTITUTIONS, normalizeInstitutionType, getTenantAdminId } = require('../config/institutions');

function layoutKey(user, input) {
  const tenant = getTenantAdminId(user);
  const type = normalizeInstitutionType(user.institutionType || 'institute');
  const config = INSTITUTIONS[type];
  const division = String(input.division || '').toUpperCase();
  if (!tenant || !config || !/^[A-F]$/.test(division)) return null;
  let cohort;
  if (config.branches) {
    const semester = Number(input.semester);
    if (!config.branches.includes(input.branch) || !config.semesters.includes(semester)) return null;
    cohort = [input.branch, semester];
  } else if (config.standards) {
    if (!config.standards.includes(input.standard)) return null;
    cohort = [input.standard];
  } else {
    if (!config.pucYears.includes(input.pucYear) || !config.pucDepts.includes(input.pucDept)) return null;
    cohort = [input.pucYear, input.pucDept];
  }
  if (user.role === 'student') {
    const ownDivision = String(user.division || user.section || 'A').toUpperCase();
    const ownCohort = config.branches ? [user.branch || user.department, Number(user.semester)]
      : config.standards ? [user.standard] : [user.pucYear, user.pucDept];
    if (division !== ownDivision || JSON.stringify(cohort) !== JSON.stringify(ownCohort)) return null;
  }
  if (user.role === 'teacher') {
    if (config.branches && input.branch !== (user.branch || user.department)) return null;
    if (config.standards && user.standard && input.standard !== user.standard) return null;
    if (config.pucYears && input.pucDept !== (user.pucDept || user.department)) return null;
  }
  return crypto.createHash('sha256').update(JSON.stringify([String(tenant), type, cohort, division])).digest('hex');
}

exports.get = async (req, res) => {
  const key = layoutKey(req.user, req.query);
  if (!key) return res.status(403).json({ success: false, message: 'Invalid timetable scope.' });
  const layout = await Layout.findById(key).lean();
  return res.json({ success: true, rows: layout?.rows || null });
};

exports.save = async (req, res) => {
  const key = layoutKey(req.user, req.body);
  const rows = req.body.rows;
  if (!key || !Array.isArray(rows) || !rows.length || rows.length > 40 || rows.some(row =>
    !row || typeof row.id !== 'string' || !['period', 'break'].includes(row.type) ||
    typeof row.time !== 'string' || !/^\d{1,2}:\d{2}\s*(?:AM|PM)?\s*[-–—]\s*\d{1,2}:\d{2}\s*(?:AM|PM)?$/i.test(row.time) ||
    typeof row.label !== 'string' || !row.label.trim() || row.label.length > 100)) {
    return res.status(400).json({ success: false, message: 'Invalid timetable rows or scope.' });
  }
  await Layout.findByIdAndUpdate(key, { $set: { rows, updatedAt: new Date() } }, { upsert: true });
  return res.json({ success: true });
};
