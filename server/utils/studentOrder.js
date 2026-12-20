const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function compareStudentUsn(a, b) {
  const usnA = String(a?.usn || a?.studentUsn || a?.student?.usn || '').trim();
  const usnB = String(b?.usn || b?.studentUsn || b?.student?.usn || '').trim();
  if (Boolean(usnA) !== Boolean(usnB)) return usnA ? -1 : 1;
  return collator.compare(usnA, usnB)
    || collator.compare(String(a?.name || a?.studentName || ''), String(b?.name || b?.studentName || ''))
    || String(a?._id || a?.studentId || '').localeCompare(String(b?._id || b?.studentId || ''));
}

module.exports = { compareStudentUsn };
