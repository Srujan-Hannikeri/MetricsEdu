export function getSubjectTeacherId(course, subjects = [], division = 'A') {
  if (!course) return '';
  const normalize = value => String(value || '').trim().toUpperCase();
  const code = normalize(course.code);
  const section = normalize(division);
  const subject = subjects.find(item => {
    const titleSection = String(item.title || '').match(/\bSection\s+([A-F])$/i)?.[1];
    const subjectSection = normalize(item.division || titleSection);
    const subjectCode = titleSection
      ? normalize(item.code).replace(new RegExp(`[-_ ]?${titleSection}$`, 'i'), '')
      : normalize(item.code);
    return (subjectCode === code || normalize(item.code) === code) &&
      (!subjectSection || subjectSection === section);
  });
  const teacher = subject ? subject.teacher : course.teacher;
  return String(teacher?._id || teacher || '');
}
