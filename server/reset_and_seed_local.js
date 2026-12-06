require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const bcrypt = require('bcryptjs');
const fs = require('fs');
const mongoose = require('mongoose');
const path = require('path');
const User = require('./models/User');
const Course = require('./models/Course');
const Timetable = require('./models/Timetable');
const AttendanceSession = require('./models/AttendanceSession');
const Semester = require('./models/Semester');
const StudentMark = require('./models/StudentMark');
const { INSTITUTIONS } = require('./config/institutions');

const DATABASE_NAME = 'metricsedu';
const DEMO_PASSWORDS = {
  admin: 'f16a0ebd7af064ecc61bd25291c7976617d14f4748482039',
  teacher: 'fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0',
  student: '3a759955767ccec4e5693e5cacae4d45775479232c5529c6'
};
const STUDENTS_PER_DIVISION = 60;
const STUDENTS_PER_COHORT = STUDENTS_PER_DIVISION * 3;
const TEACHERS_PER_DEPARTMENT = 30;
const DIVISIONS = ['A', 'B', 'C'];
const SUBJECTS_BY_TYPE = {
  institute: {
    1: ['Mathematics I', 'Engineering Physics', 'Introduction to Programming', 'Engineering Graphics', 'Basic Electrical Engineering'],
    2: ['Mathematics II', 'Engineering Chemistry', 'Data Structures', 'Engineering Mechanics', 'Communication Skills'],
    default: ['Mathematics', 'Programming Fundamentals', 'Data Structures', 'Digital Systems', 'Laboratory Practice']
  },
  diploma: {
    1: ['Applied Mathematics I', 'Engineering Science', 'Electrical Fundamentals', 'Engineering Drawing', 'Workshop Practice I'],
    2: ['Applied Mathematics II', 'Engineering Chemistry', 'Digital Electronics', 'Programming in C', 'Workshop Practice II'],
    default: ['Applied Mathematics', 'Engineering Science', 'Core Engineering', 'Programming', 'Workshop Practice']
  },
  school: {
    1: ['Kannada', 'English', 'Mathematics', 'Environmental Studies', 'Art and Craft'],
    2: ['Kannada Reading', 'English Reading', 'Mathematics', 'Environmental Science', 'Art and Physical Education'],
    default: ['Kannada', 'English', 'Mathematics', 'Science', 'Social Studies']
  },
  pu_college: {
    Science: {
      1: ['Physics I', 'Chemistry I', 'Mathematics I', 'Biology I', 'English I'],
      2: ['Physics II', 'Chemistry II', 'Mathematics II', 'Biology II', 'English II']
    },
    Arts: {
      1: ['History I', 'Economics I', 'Political Science I', 'Sociology I', 'English I'],
      2: ['History II', 'Economics II', 'Political Science II', 'Sociology II', 'English II']
    },
    Commerce: {
      1: ['Accountancy I', 'Business Studies I', 'Economics I', 'Statistics I', 'English I'],
      2: ['Accountancy II', 'Business Studies II', 'Economics II', 'Statistics II', 'English II']
    }
  }
};
const SUBJECTS_PER_COHORT = 5;
const CLASS_TIMES = [
  ['08:30 AM - 09:25 AM', 510, 565],
  ['09:25 AM - 10:20 AM', 565, 620],
  ['10:50 AM - 11:45 AM', 650, 705],
  ['11:45 AM - 12:40 PM', 705, 760]
];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const CLASSROOM_IMAGE = '/demo-classroom-placeholder.svg';

const ADMIN_DEFINITIONS = {
  institute: {
    name: 'Demo College Admin',
    email: 'admin@demo.metricsedu.local',
    adminId: 'ADM-DEMO-001',
    institutionName: 'MetricsEdu Demo Engineering College',
    department: 'Administration'
  },
  diploma: {
    name: 'Demo Diploma Admin',
    email: 'diploma-admin@demo.metricsedu.local',
    adminId: 'ADM-DIP-001',
    institutionName: 'MetricsEdu Demo Polytechnic',
    department: 'Administration'
  },
  school: {
    name: 'Demo School Admin',
    email: 'school-admin@demo.metricsedu.local',
    adminId: 'ADM-SCH-001',
    institutionName: 'MetricsEdu Demo School',
    department: 'Administration'
  },
  pu_college: {
    name: 'Demo PU College Admin',
    email: 'puc-admin@demo.metricsedu.local',
    adminId: 'ADM-PUC-001',
    institutionName: 'MetricsEdu Demo PU College',
    department: 'Administration'
  }
};

function assertSafeTarget(uri) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to reset a database while NODE_ENV=production.');
  }
  if (!uri) throw new Error('MONGO_URI is not configured.');

  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('MONGO_URI is not a valid MongoDB URL.');
  }

  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (parsed.protocol !== 'mongodb:' || !localHosts.has(parsed.hostname.toLowerCase()) ||
      databaseName !== DATABASE_NAME) {
    throw new Error(`Refusing reset: only loopback MongoDB database "${DATABASE_NAME}" is allowed.`);
  }
}

function normalizeMongoUri(uri) {
  if (typeof uri !== 'string' || !uri.trim()) {
    throw new Error('Set MONGO_URI to the hosted MongoDB connection string.');
  }

  let normalized = uri.trim();
  if ((normalized.startsWith('"') && normalized.endsWith('"')) ||
      (normalized.startsWith("'") && normalized.endsWith("'"))) {
    normalized = normalized.slice(1, -1).trim();
  }

  let schemeMatch = normalized.match(/^(mongodb(?:\+srv)?:\/\/)(.*)$/i);
  if (!schemeMatch && /^[^/@\s]+:[^/@\s]+@[^/\s]+\.mongodb\.net(?:[/?#]|$)/i.test(normalized)) {
    normalized = `mongodb+srv://${normalized}`;
    schemeMatch = normalized.match(/^(mongodb(?:\+srv)?:\/\/)(.*)$/i);
  }
  if (!schemeMatch) {
    const looksLikeHostOnly = /^[^/@\s]+\.mongodb\.net(?:[/?#]|$)/i.test(normalized);
    const looksLikeCredentialsAndHost =
      /^[^/@\s]+:[^/@\s]+@[^/\s]+\.mongodb\.net(?:[/?#]|$)/i.test(normalized);
    throw new Error(looksLikeHostOnly
      ? 'MONGO_URI contains only the Atlas hostname. Enter the complete driver URI, including username and password, starting with mongodb+srv://.'
      : looksLikeCredentialsAndHost
        ? 'MONGO_URI is missing the mongodb+srv:// prefix. Copy the complete Atlas driver URI, including that prefix.'
        : 'MONGO_URI input is not a recognizable Atlas URI (mongodb+srv:// prefix: ' +
          `${/^mongodb\+srv:\/\//i.test(normalized)}, ` +
          `Atlas host suffix: ${/\.mongodb\.net(?:[/?#]|$)/i.test(normalized)}, ` +
          `credentials separator: ${normalized.includes('@')}). ` +
          'Paste the full Atlas driver URI from Connect → Drivers; do not paste a masked value or only one URI component.');
  }

  const scheme = schemeMatch[1];
  const remainder = schemeMatch[2];
  const credentialsEndInRemainder = remainder.lastIndexOf('@');
  const hostStart = credentialsEndInRemainder === -1 ? 0 : credentialsEndInRemainder + 1;
  const hostSuffixStart = remainder.slice(hostStart).search(/[/?#]/);
  const authorityEnd = hostSuffixStart === -1 ? -1 : hostStart + hostSuffixStart;
  const authority = authorityEnd === -1 ? remainder : remainder.slice(0, authorityEnd);
  let suffix = authorityEnd === -1 ? '' : remainder.slice(authorityEnd);
  const credentialsEnd = authority.lastIndexOf('@');
  let normalizedAuthority = authority;

  if (credentialsEnd !== -1) {
    const credentials = authority.slice(0, credentialsEnd);
    const separator = credentials.indexOf(':');
    if (separator === -1) {
      throw new Error('MONGO_URI credentials must include both username and password.');
    }

    const encodeCredential = value => {
      try {
        return encodeURIComponent(decodeURIComponent(value));
      } catch {
        return encodeURIComponent(value);
      }
    };
    normalizedAuthority =
      `${encodeCredential(credentials.slice(0, separator))}:` +
      `${encodeCredential(credentials.slice(separator + 1))}@` +
      authority.slice(credentialsEnd + 1);
  }

  if (!suffix || suffix.startsWith('?')) {
    suffix = `/metricsedu${suffix}`;
  } else if (/^\/(?:[?#]|$)/.test(suffix)) {
    suffix = `/metricsedu${suffix.slice(1)}`;
  }

  normalized = `${scheme}${normalizedAuthority}${suffix}`;
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('MONGO_URI is still invalid. Copy the Atlas driver URI and check its cluster hostname.');
  }

  if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol)) {
    throw new Error('MONGO_URI must use mongodb:// or mongodb+srv://.');
  }
  return normalized;
}

function assertSafeRemoteSeedTarget(uri) {
  if (process.env.VERCEL) {
    throw new Error('Run the remote seed command from your local computer, not a Vercel Function.');
  }
  if (!uri) throw new Error('Set MONGO_URI to the hosted MongoDB connection string.');

  const parsed = new URL(uri);

  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!['mongodb:', 'mongodb+srv:'].includes(parsed.protocol) ||
      localHosts.has(parsed.hostname.toLowerCase()) ||
      databaseName !== DATABASE_NAME) {
    throw new Error(`Refusing remote seed: use a hosted MongoDB URI that explicitly targets "${DATABASE_NAME}".`);
  }
}

function makeCohorts() {
  const cohorts = [];
  for (const branch of INSTITUTIONS.institute.branches) {
    for (const semester of INSTITUTIONS.institute.semesters) {
      cohorts.push({ institutionType: 'institute', branch, semester });
    }
  }
  for (const branch of INSTITUTIONS.diploma.branches) {
    for (const semester of INSTITUTIONS.diploma.semesters) {
      cohorts.push({ institutionType: 'diploma', branch, semester });
    }
  }
  for (const standard of INSTITUTIONS.school.standards) {
    cohorts.push({ institutionType: 'school', standard });
  }
  for (const pucYear of INSTITUTIONS.pu_college.pucYears) {
    for (const pucDept of INSTITUTIONS.pu_college.pucDepts) {
      cohorts.push({ institutionType: 'pu_college', pucYear, pucDept });
    }
  }
  return cohorts;
}

function branchCode(branch, institutionType) {
  const codes = institutionType === 'institute'
    ? ['CS', 'AIML', 'DS', 'IS', 'EC', 'EE', 'ME', 'CV', 'CH', 'BT']
    : ['DCS', 'DIS', 'DEC', 'DEE', 'DME', 'DCV'];
  const branches = INSTITUTIONS[institutionType].branches;
  return codes[branches.indexOf(branch)];
}

function teacherPoolKey(cohort) {
  const department = cohort.institutionType === 'school' ? 'all'
    : cohort.institutionType === 'pu_college' ? cohort.pucDept : cohort.branch;
  return `${cohort.institutionType}:${department}`;
}

function cohortKey(cohort) {
  if (cohort.institutionType === 'school') return `school-${cohort.standard}`;
  if (cohort.institutionType === 'pu_college') {
    return `puc-${cohort.pucYear}-${cohort.pucDept}`;
  }
  return `${cohort.institutionType}-${cohort.branch}-${cohort.semester}`;
}

function cohortDivisionKey(cohort, division) {
  const fields = cohortFields(cohort);
  return JSON.stringify([
    cohort.institutionType,
    cohort.branch || '',
    fields.semester,
    cohort.standard || '',
    cohort.pucYear || '',
    cohort.pucDept || '',
    division
  ]);
}

function matchesCohort(record, cohort) {
  const fields = cohortFields(cohort);
  return record.institutionType === cohort.institutionType &&
    record.semester === fields.semester &&
    record.division !== undefined &&
    (!cohort.branch || record.branch === cohort.branch) &&
    (!cohort.standard || record.standard === cohort.standard) &&
    (!cohort.pucYear || record.pucYear === cohort.pucYear) &&
    (!cohort.pucDept || record.pucDept === cohort.pucDept);
}

function cohortFields(cohort) {
  if (cohort.institutionType === 'school') {
    return { standard: cohort.standard, semester: Number(cohort.standard.match(/^\d+/)[0]) };
  }
  if (cohort.institutionType === 'pu_college') {
    return {
      pucYear: cohort.pucYear,
      pucDept: cohort.pucDept,
      semester: cohort.pucYear === '2nd PUC' ? 2 : 1
    };
  }
  return { branch: cohort.branch, department: cohort.branch, semester: cohort.semester };
}

function makeAdminDocs(passwordHash) {
  return Object.entries(ADMIN_DEFINITIONS).map(([institutionType, definition]) => ({
    _id: new mongoose.Types.ObjectId(),
    ...definition,
    email: definition.email.toLowerCase(),
    password: passwordHash,
    role: 'admin',
    institutionType,
    institutionName: definition.institutionName,
    branch: '',
    standard: '',
    pucYear: '',
    pucDept: '',
    createdByAdmin: null,
    isActive: true,
    createdAt: new Date()
  }));
}

function makeTeachers(passwordHash, institutionType, cohort, createdByAdmin) {
  const typeCode = institutionType === 'institute' ? 'INST'
    : institutionType === 'pu_college' ? 'PUC'
      : institutionType === 'diploma' ? 'DIP'
      : institutionType.toUpperCase();
  const department = institutionType === 'school' ? '' :
    institutionType === 'pu_college' ? cohort.pucDept : cohort.branch;
  const code = institutionType === 'school' ? 'SCH'
    : institutionType === 'pu_college' ? cohort.pucDept.slice(0, 3).toUpperCase()
      : branchCode(cohort.branch, institutionType);
  const firstNames = ['Asha', 'Bharath', 'Charan', 'Deepa', 'Esha', 'Farhan', 'Girish', 'Hema', 'Ishaan', 'Jyoti'];
  const lastNames = ['Sharma', 'Rao', 'Patel', 'Nair', 'Kumar', 'Shetty', 'Hegde', 'Joshi', 'Iyer', 'Menon'];

  return Array.from({ length: TEACHERS_PER_DEPARTMENT }, (_, index) => {
    const serial = String(index + 1).padStart(2, '0');
    let teacherId = `TCH-${typeCode}-${code}-${serial}`;
    if (institutionType === 'institute' && code === 'CS' && index === 0) teacherId = 'TCH-101';
    if (institutionType === 'school') teacherId = `TCH-SCH-${serial}`;
    if (institutionType === 'pu_college') teacherId = `TCH-PUC-${code}-${serial}`;

    return {
      _id: new mongoose.Types.ObjectId(),
      name: `${['Prof.', 'Dr.', 'Ms.'][index % 3]} ${firstNames[index % firstNames.length]} ${lastNames[Math.floor(index / 3) % lastNames.length]}`,
      email: `teacher-${typeCode.toLowerCase()}-${code.toLowerCase()}-${serial}@metricsedu.local`,
      password: passwordHash,
      role: 'teacher',
      teacherId,
      institutionType,
      createdByAdmin,
      department,
      branch: institutionType === 'institute' || institutionType === 'diploma' ? cohort.branch : '',
      standard: '',
      pucYear: '',
      pucDept: institutionType === 'pu_college' ? cohort.pucDept : '',
      profileImage: '',
      isActive: true,
      createdAt: new Date()
    };
  });
}

function makeStudentUsn(cohort, serial, code) {
  const paddedSerial = String(serial).padStart(3, '0');
  if (cohort.institutionType === 'institute') {
    if (code === 'CS' && cohort.semester === 5 && serial === 1) return '1MS22CS001';
    return `1MS26${code}${cohort.semester}${paddedSerial}`;
  }
  if (cohort.institutionType === 'diploma') {
    if (code === 'DCS' && cohort.semester === 1 && serial === 1) return 'DIP-DCS-001';
    return `DIP-${code}-${cohort.semester}-${paddedSerial}`;
  }
  if (cohort.institutionType === 'school') {
    const standardNumber = Number(cohort.standard.match(/^\d+/)[0]);
    if (standardNumber === 10 && serial === 1) return 'SCH-10-001';
    return `SCH-${standardNumber}-${paddedSerial}`;
  }

  const yearIndex = cohort.pucYear === '2nd PUC' ? 2 : 1;
  const deptCode = cohort.pucDept === 'Science' ? 'S'
    : cohort.pucDept === 'Arts' ? 'A' : 'C';
  if (yearIndex === 1 && cohort.pucDept === 'Science' && serial === 1) return 'PUC-1PUC-S-001';
  return `PUC-${yearIndex}-${deptCode}-${paddedSerial}`;
}

function makeStudentName(index) {
  const first = ['Aarav', 'Aditi', 'Ananya', 'Arjun', 'Diya', 'Ishaan', 'Kavya', 'Meera', 'Rohan', 'Saanvi'];
  const last = ['Patel', 'Sharma', 'Rao', 'Nair', 'Kumar', 'Shetty', 'Hegde', 'Joshi', 'Iyer', 'Menon'];
  return `${first[index % first.length]} ${last[Math.floor(index / first.length) % last.length]}`;
}

function makeSubjects(cohort) {
  const semester = cohortFields(cohort).semester;
  if (cohort.institutionType === 'pu_college') {
    return SUBJECTS_BY_TYPE.pu_college[cohort.pucDept][semester];
  }
  const subjects = SUBJECTS_BY_TYPE[cohort.institutionType];
  return subjects[semester] || subjects.default;
}

function timeToMinutes(value) {
  const [time, meridiem] = value.trim().split(/\s+/);
  let [hours, minutes] = time.split(':').map(Number);
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

function makeDataset(passwordHashes) {
  const cohortSpecs = makeCohorts();
  const adminDocs = makeAdminDocs(passwordHashes.admin);
  const adminsByType = Object.fromEntries(adminDocs.map(admin => [admin.institutionType, admin]));
  const teacherDocs = [];
  const teacherPools = new Map();

  for (const type of Object.keys(ADMIN_DEFINITIONS)) {
    const representatives = type === 'institute' || type === 'diploma'
      ? INSTITUTIONS[type].branches
      : type === 'school' ? ['all'] : INSTITUTIONS.pu_college.pucDepts;
    for (const department of representatives) {
      const sampleCohort = type === 'school'
        ? { institutionType: type, standard: INSTITUTIONS.school.standards[0] }
        : type === 'pu_college'
          ? { institutionType: type, pucDept: department }
          : { institutionType: type, branch: department };
      const teachers = makeTeachers(passwordHashes.teacher, type, sampleCohort, adminsByType[type]._id);
      teacherDocs.push(...teachers);
      teacherPools.set(teacherPoolKey(sampleCohort), teachers);
    }
  }

  const students = [];
  const courses = [];
  const timetables = [];
  const semesters = [];
  const attendanceSessions = [];
  const studentMarks = [];
  const year = new Date().getFullYear();
  const cohortStudents = new Map();

  for (let cohortIndex = 0; cohortIndex < cohortSpecs.length; cohortIndex++) {
    const cohort = cohortSpecs[cohortIndex];
    const key = cohortKey(cohort);
    const fields = cohortFields(cohort);
    const type = cohort.institutionType;
    const code = type === 'school' ? 'SCH'
      : type === 'pu_college' ? cohort.pucDept.slice(0, 3).toUpperCase()
        : branchCode(cohort.branch, type);
    const teachers = teacherPools.get(teacherPoolKey(cohort));
    const studentsByDivision = Object.fromEntries(DIVISIONS.map(division => [division, []]));

    for (let index = 0; index < STUDENTS_PER_COHORT; index++) {
      const division = DIVISIONS[Math.floor(index / (STUDENTS_PER_COHORT / DIVISIONS.length))];
      const usn = makeStudentUsn(cohort, index + 1, code);
      const student = {
        _id: new mongoose.Types.ObjectId(),
        name: makeStudentName(index + cohortIndex * STUDENTS_PER_COHORT),
        usn,
        email: `${usn.toLowerCase()}@metricsedu.local`,
        password: passwordHashes.student,
        role: 'student',
        institutionType: type,
        createdByAdmin: adminsByType[type]._id,
        department: type === 'school' ? '' : type === 'pu_college' ? cohort.pucDept : cohort.branch,
        branch: type === 'institute' || type === 'diploma' ? cohort.branch : '',
        semester: fields.semester,
        semesterHours: 60,
        standard: cohort.standard || '',
        pucYear: cohort.pucYear || '',
        pucDept: cohort.pucDept || '',
        division,
        section: division,
        divisionAllocated: true,
        profileImage: '',
        faceRegistered: false,
        faceppToken: '',
        faceDescriptor: [],
        lastConfidenceScore: 98,
        photoUpdateRequired: false,
        isActive: true,
        createdAt: new Date()
      };
      students.push(student);
      studentsByDivision[division].push(student);
    }
    cohortStudents.set(key, studentsByDivision);

    const semesterDoc = {
      _id: new mongoose.Types.ObjectId(),
      institutionType: type,
      adminId: adminsByType[type]._id,
      branch: cohort.branch || '',
      semesterNumber: type === 'institute' || type === 'diploma' ? cohort.semester : fields.semester,
      standard: cohort.standard || '',
      pucYear: cohort.pucYear || '',
      pucDept: cohort.pucDept || '',
      startDate: new Date(year, 0, 1),
      endDate: new Date(year, 11, 31, 23, 59, 59),
      academicYear: `${year}-${String(year + 1).slice(-2)}`,
      isActive: true,
      isLocked: false,
      subjects: [],
      createdAt: new Date()
    };
    semesters.push(semesterDoc);

    const subjects = makeSubjects(cohort);
    const coursesByDivision = Object.fromEntries(DIVISIONS.map(division => [division, []]));
    for (let subjectIndex = 0; subjectIndex < subjects.length; subjectIndex++) {
      const subjectCode = `${code}${fields.semester}${String(subjectIndex + 1).padStart(2, '0')}`;
      for (let divisionIndex = 0; divisionIndex < DIVISIONS.length; divisionIndex++) {
        const division = DIVISIONS[divisionIndex];
        const teacher = teachers[(cohortIndex + subjectIndex + divisionIndex) % teachers.length];
        const course = {
          _id: new mongoose.Types.ObjectId(),
          code: subjectCode,
          title: subjects[subjectIndex],
          department: type === 'school' ? '' : type === 'pu_college' ? cohort.pucDept : cohort.branch,
          branch: type === 'institute' || type === 'diploma' ? cohort.branch : '',
          semester: fields.semester,
          institutionType: type,
          standard: cohort.standard || '',
          pucYear: cohort.pucYear || '',
          pucDept: cohort.pucDept || '',
          section: division,
          semesterRef: semesterDoc._id,
          createdByAdmin: adminsByType[type]._id,
          teacher: teacher._id,
          enrolledStudents: studentsByDivision[division].map(student => student._id),
          totalClassesHeld: 0,
          createdAt: new Date()
        };
        courses.push(course);
        for (let studentIndex = 0; studentIndex < studentsByDivision[division].length; studentIndex++) {
          const student = studentsByDivision[division][studentIndex];
          const score = 55 + ((studentIndex + subjectIndex * 11 + cohortIndex * 13) % 46);
          const grade = StudentMark.calculateGrade(score, 100);
          studentMarks.push({
            _id: new mongoose.Types.ObjectId(),
            adminId: adminsByType[type]._id,
            institutionType: type,
            course: course._id,
            courseCode: course.code,
            courseTitle: course.title,
            teacher: teacher._id,
            teacherName: teacher.name,
            student: student._id,
            studentName: student.name,
            studentUsn: student.usn,
            division,
            semester: fields.semester,
            branch: cohort.branch,
            assessmentName: 'Midterm 1',
            assessmentType: 'midterm',
            score,
            maxScore: 100,
            ...grade,
            remarks: 'Synthetic demo assessment data.',
            examDate: new Date(year, 2, 15)
          });
        }
        semesterDoc.subjects.push({
          code: subjectCode,
          title: course.title,
          semesterHours: 60,
          weeklyHours: 4,
          division,
          teacher: teacher._id
        });
        coursesByDivision[division].push({ course, teacher, subjectIndex, divisionIndex, subjectCode });
        const [timeSlot, startMinutes, endMinutes] = CLASS_TIMES[divisionIndex];
        timetables.push({
          _id: new mongoose.Types.ObjectId(),
          day: DAYS[subjectIndex],
          timeSlot,
          startMinutes,
          endMinutes,
          course: course._id,
          teacher: teacher._id,
          division,
          classroom: `${code}-${fields.semester}-${division}`,
          semester: fields.semester,
          branch: type === 'institute' || type === 'diploma' ? cohort.branch : '',
          institutionType: type,
          standard: cohort.standard || '',
          pucYear: cohort.pucYear || '',
          pucDept: cohort.pucDept || '',
          department: course.department,
          semesterRef: semesterDoc._id,
          isLocked: false,
          createdAt: new Date()
        });
      }
    }

    for (let divisionIndex = 0; divisionIndex < DIVISIONS.length; divisionIndex++) {
      const division = DIVISIONS[divisionIndex];
      const demoCourse = coursesByDivision[division][0];
      const records = studentsByDivision[division].map((student, studentIndex) => {
        const present = studentIndex % 5 !== 0;
        return {
          student: student._id,
          usn: student.usn,
          name: student.name,
          status: present ? 'Present' : 'Absent',
          confidence: 0,
          detectedBox: { x: 0, y: 0, width: 0, height: 0 },
          isManuallyOverridden: true
        };
      });
      attendanceSessions.push({
        _id: new mongoose.Types.ObjectId(),
        course: demoCourse.course._id,
        teacher: demoCourse.teacher._id,
        institutionType: type,
        division,
        classroom: `${code}-${fields.semester}-${division}`,
        sessionDate: new Date(Date.now() - (cohortIndex % 14) * 86400000),
        classPhoto: CLASSROOM_IMAGE,
        teacherPhoto: '',
        teacherAttendanceStatus: 'Present',
        timeSlot: CLASS_TIMES[divisionIndex][0],
        detectedFacesCount: 0,
        matchedStudentsCount: 0,
        records,
        totalEnrolled: records.length,
        totalPresent: records.filter(record => record.status === 'Present').length,
        totalAbsent: records.filter(record => record.status === 'Absent').length,
        attendancePercentage: Math.round(
          (records.filter(record => record.status === 'Present').length / records.length) * 100
        ),
        status: 'Finalized',
        notes: 'Synthetic demo attendance data; no faces were detected or matched.',
        createdAt: new Date()
      });
    }
  }

  return {
    admins: adminDocs,
    teachers: teacherDocs,
    students,
    courses,
    timetables,
    semesters,
    attendanceSessions,
    studentMarks,
    cohortSpecs
  };
}

function validateDataset(dataset) {
  const expectedStudentCount = dataset.cohortSpecs.length * STUDENTS_PER_COHORT;
  const expectedCourseCount = dataset.cohortSpecs.length * SUBJECTS_PER_COHORT * DIVISIONS.length;
  const expectedMarkCount = expectedCourseCount * STUDENTS_PER_DIVISION;
  const expectedTeacherCount = (
    INSTITUTIONS.institute.branches.length +
    INSTITUTIONS.diploma.branches.length +
    1 +
    INSTITUTIONS.pu_college.pucDepts.length
  ) * TEACHERS_PER_DEPARTMENT;
  if (dataset.students.length !== expectedStudentCount ||
      dataset.teachers.length !== expectedTeacherCount ||
      dataset.admins.length !== Object.keys(ADMIN_DEFINITIONS).length ||
      dataset.courses.length !== expectedCourseCount ||
      dataset.timetables.length !== expectedCourseCount ||
      dataset.semesters.length !== dataset.cohortSpecs.length ||
      dataset.attendanceSessions.length !== dataset.cohortSpecs.length * DIVISIONS.length ||
      dataset.studentMarks.length !== expectedMarkCount) {
    throw new Error('Generated data did not match the requested dataset sizes.');
  }

  const users = [...dataset.admins, ...dataset.teachers, ...dataset.students];
  const adminsByType = new Map(dataset.admins.map(admin => [admin.institutionType, admin._id.toString()]));
  for (const field of ['email', 'adminId', 'teacherId', 'usn']) {
    const values = users.map(user => user[field]).filter(Boolean);
    if (new Set(values).size !== values.length) {
      throw new Error(`Generated user ${field} values are not unique.`);
    }
  }
  for (const user of [...dataset.teachers, ...dataset.students]) {
    if (user.createdByAdmin?.toString() !== adminsByType.get(user.institutionType)) {
      throw new Error(`Generated ${user.role} is not assigned to its institution admin.`);
    }
  }

  if (dataset.admins[0].institutionName !== 'MetricsEdu Demo Engineering College' ||
      dataset.students.some(student => student.profileImage || student.faceRegistered || student.faceppToken)) {
    throw new Error('The seed must retain the demo engineering college and contain no student face images or face tokens.');
  }

  const teacherGroups = new Map();
  for (const teacher of dataset.teachers) {
    const departmentKey = teacher.institutionType === 'school'
      ? 'school:all'
      : teacher.institutionType === 'pu_college'
        ? `pu_college:${teacher.pucDept}`
        : `${teacher.institutionType}:${teacher.branch}`;
    teacherGroups.set(departmentKey, (teacherGroups.get(departmentKey) || 0) + 1);
  }
  for (const count of teacherGroups.values()) {
    if (count !== TEACHERS_PER_DEPARTMENT) {
      throw new Error(`Expected ${TEACHERS_PER_DEPARTMENT} teachers per department, found ${count}.`);
    }
  }

  for (const cohort of dataset.cohortSpecs) {
    const semester = cohortFields(cohort).semester;
    const cohortCourses = dataset.courses.filter(course =>
      course.institutionType === cohort.institutionType &&
      course.semester === semester &&
      (cohort.branch ? course.branch === cohort.branch : true) &&
      (cohort.standard ? course.standard === cohort.standard : true) &&
      (cohort.pucYear ? course.pucYear === cohort.pucYear : true) &&
      (cohort.pucDept ? course.pucDept === cohort.pucDept : true)
    );
    const subjectTitles = [...new Set(cohortCourses.map(course => course.title))].sort();
    const subjectCodes = [...new Set(cohortCourses.map(course => course.code))];
    if (cohortCourses.length !== SUBJECTS_PER_COHORT * DIVISIONS.length ||
        cohortCourses.some(course => /(?:^|\s)-?\s*Section\s+[A-F]$/i.test(course.title) ||
          /[A-F]$/i.test(course.code) || !DIVISIONS.includes(course.section)) ||
        subjectTitles.length !== SUBJECTS_PER_COHORT || subjectCodes.length !== SUBJECTS_PER_COHORT ||
        subjectCodes.some(code => DIVISIONS.some(division =>
          cohortCourses.filter(course => course.code === code && course.section === division).length !== 1
        ))) {
      throw new Error(`Expected each common subject and course code to have one course per division for ${cohortKey(cohort)}.`);
    }

    for (const division of DIVISIONS) {
      const studentsInDivision = dataset.students.filter(student =>
        matchesCohort(student, cohort) && student.division === division
      );
      if (studentsInDivision.length !== STUDENTS_PER_DIVISION) {
        throw new Error(`Expected ${STUDENTS_PER_DIVISION} students in ${cohortKey(cohort)} division ${division}.`);
      }
    }
  }

  const demoTeacherIds = ['TCH-101', 'TCH-DIP-DCS-01', 'TCH-SCH-01', 'TCH-PUC-SCI-01'];
  const demoStudentIds = ['1MS22CS001', 'DIP-DCS-001', 'SCH-10-001', 'PUC-1PUC-S-001'];
  if (demoTeacherIds.some(id => !dataset.teachers.some(teacher => teacher.teacherId === id)) ||
      demoStudentIds.some(id => !dataset.students.some(student => student.usn === id))) {
    throw new Error('A public demo teacher or student account is missing from the generated dataset.');
  }

  const placeholderPath = path.join(__dirname, '..', 'client', 'public', 'demo-classroom-placeholder.svg');
  if (!fs.existsSync(placeholderPath)) {
    throw new Error(`Classroom placeholder is missing: ${placeholderPath}`);
  }
}

async function insertInBatches(Model, documents, batchSize = 1000) {
  for (let offset = 0; offset < documents.length; offset += batchSize) {
    await Model.insertMany(documents.slice(offset, offset + batchSize), { ordered: true });
  }
}

async function deleteSeedDocuments(Model, documents, batchSize = 1000) {
  for (let offset = 0; offset < documents.length; offset += batchSize) {
    const ids = documents.slice(offset, offset + batchSize).map(document => document._id);
    await Model.deleteMany({ _id: { $in: ids } });
  }
}

async function initializeModels() {
  await Promise.all([
    User.init(), Course.init(), Timetable.init(), AttendanceSession.init(),
    Semester.init(), StudentMark.init()
  ]);
}

async function insertDataset(dataset) {
  await insertInBatches(User, [...dataset.admins, ...dataset.teachers, ...dataset.students]);
  await insertInBatches(Semester, dataset.semesters);
  await insertInBatches(Course, dataset.courses);
  await insertInBatches(Timetable, dataset.timetables);
  await insertInBatches(AttendanceSession, dataset.attendanceSessions);
  await insertInBatches(StudentMark, dataset.studentMarks);
}

function makeAdditionalSectorDataset(dataset) {
  const isAdditionalSector = document => document.institutionType !== 'institute';
  return {
    admins: dataset.admins.filter(isAdditionalSector),
    teachers: dataset.teachers.filter(isAdditionalSector),
    students: dataset.students.filter(isAdditionalSector),
    courses: dataset.courses.filter(isAdditionalSector),
    timetables: dataset.timetables.filter(isAdditionalSector),
    semesters: dataset.semesters.filter(isAdditionalSector),
    attendanceSessions: dataset.attendanceSessions.filter(isAdditionalSector),
    studentMarks: dataset.studentMarks.filter(isAdditionalSector),
    cohortSpecs: dataset.cohortSpecs.filter(isAdditionalSector)
  };
}

async function assertExistingDemoCollegeBeforeAppend() {
  const additionalTypes = ['diploma', 'school', 'pu_college'];
  const [adminCount, teacherCount, studentCount, courseCount, timetableCount, semesterCount,
    sessionCount, studentMarkCount, additionalTypeCounts] = await Promise.all([
    User.countDocuments({ role: 'admin', institutionType: 'institute', adminId: 'ADM-DEMO-001' }),
    User.countDocuments({ role: 'teacher', institutionType: 'institute' }),
    User.countDocuments({ role: 'student', institutionType: 'institute' }),
    Course.countDocuments({ institutionType: 'institute' }),
    Timetable.countDocuments({ institutionType: 'institute' }),
    Semester.countDocuments({ institutionType: 'institute' }),
    AttendanceSession.countDocuments({ institutionType: 'institute' }),
    StudentMark.countDocuments({ institutionType: 'institute' }),
    Promise.all([
      User.countDocuments({ institutionType: { $in: additionalTypes } }),
      Course.countDocuments({ institutionType: { $in: additionalTypes } }),
      Timetable.countDocuments({ institutionType: { $in: additionalTypes } }),
      Semester.countDocuments({ institutionType: { $in: additionalTypes } }),
      AttendanceSession.countDocuments({ institutionType: { $in: additionalTypes } }),
      StudentMark.countDocuments({ institutionType: { $in: additionalTypes } })
    ])
  ]);
  if (adminCount !== 1 || teacherCount !== 300 || studentCount !== 14400 ||
      courseCount !== 1200 || timetableCount !== 1200 || semesterCount !== 80 ||
      sessionCount !== 240 || studentMarkCount !== 72000 ||
      additionalTypeCounts.some(count => count !== 0)) {
    throw new Error(
      'Add-only seed requires the original 14,400-student demo engineering college and no existing Diploma, School, or PU College records. No data was changed.'
    );
  }
}

async function verifyDeveloperInstitutionCounts(dataset) {
  const tenantAdmins = await User.find({ role: 'admin', createdByAdmin: null })
    .select('institutionType institutionName')
    .lean();
  if (tenantAdmins.length !== dataset.admins.length) {
    throw new Error(`Developer page should list ${dataset.admins.length} demo institutions, found ${tenantAdmins.length}.`);
  }

  const institutions = await Promise.all(tenantAdmins.map(async admin => {
    const [students, teachers, activeUsers] = await Promise.all([
      User.countDocuments({ createdByAdmin: admin._id, role: 'student' }),
      User.countDocuments({ createdByAdmin: admin._id, role: 'teacher' }),
      User.countDocuments({ createdByAdmin: admin._id, isActive: true })
    ]);
    const expectedStudents = dataset.students.filter(user =>
      user.institutionType === admin.institutionType
    ).length;
    const expectedTeachers = dataset.teachers.filter(user =>
      user.institutionType === admin.institutionType
    ).length;
    const expectedName = dataset.admins.find(user =>
      user.institutionType === admin.institutionType
    )?.institutionName;
    if (!expectedName || admin.institutionName !== expectedName ||
        students !== expectedStudents || teachers !== expectedTeachers ||
        activeUsers !== expectedStudents + expectedTeachers) {
      throw new Error(`Developer page tenant counts are incorrect for ${admin.institutionName}.`);
    }
    return {
      institutionName: admin.institutionName,
      institutionType: admin.institutionType,
      students,
      teachers,
      activeUsers
    };
  }));
  return institutions.sort((left, right) => left.institutionType.localeCompare(right.institutionType));
}

async function verifyDataset(dataset) {
  const expectedStudentCount = dataset.cohortSpecs.length * STUDENTS_PER_COHORT;
  const [userCount, courseCount, timetableCount, semesterCount, sessionCount, studentMarkCount, studentsWithImages, studentsWithFaceRegistration] = await Promise.all([
    User.countDocuments({}),
    Course.countDocuments({}),
    Timetable.countDocuments({}),
    Semester.countDocuments({}),
    AttendanceSession.countDocuments({}),
    StudentMark.countDocuments({}),
    User.countDocuments({ role: 'student', profileImage: { $ne: '' } }),
    User.countDocuments({ role: 'student', faceRegistered: true })
  ]);
  if (userCount !== dataset.admins.length + dataset.teachers.length + expectedStudentCount ||
      courseCount !== dataset.courses.length ||
      timetableCount !== dataset.timetables.length ||
      semesterCount !== dataset.semesters.length ||
      sessionCount !== dataset.attendanceSessions.length ||
      studentMarkCount !== dataset.studentMarks.length ||
      studentsWithImages !== 0 ||
      studentsWithFaceRegistration !== 0) {
    throw new Error('Post-seed counts did not match the expected dataset.');
  }

  const divisionCounts = await User.aggregate([
    { $match: { role: 'student' } },
    {
      $group: {
        _id: {
          institutionType: '$institutionType',
          branch: '$branch',
          semester: '$semester',
          standard: '$standard',
          pucYear: '$pucYear',
          pucDept: '$pucDept',
          division: '$division'
        },
        count: { $sum: 1 }
      }
    }
  ]);
  const countsByDivision = new Map(divisionCounts.map(item => {
    const id = item._id;
    return [
      JSON.stringify([
        id.institutionType, id.branch || '', id.semester, id.standard || '',
        id.pucYear || '', id.pucDept || '', id.division
      ]),
      item.count
    ];
  }));
  for (const cohort of dataset.cohortSpecs) {
    for (const division of DIVISIONS) {
      const key = cohortDivisionKey(cohort, division);
      if (countsByDivision.get(key) !== STUDENTS_PER_DIVISION) {
        throw new Error(`Post-seed student count was incorrect for ${cohortKey(cohort)} division ${division}.`);
      }
    }
  }

  const institutions = await verifyDeveloperInstitutionCounts(dataset);
  return { userCount, courseCount, timetableCount, semesterCount, sessionCount, studentMarkCount, institutions };
}

async function main() {
  const remoteSeed = process.argv.includes('--confirm-seed-remote');
  const remoteReset = process.argv.includes('--confirm-reset-remote');
  const remoteAddSectors = process.argv.includes('--confirm-add-demo-sectors');
  const localReset = process.argv.includes('--confirm-reset');
  const dryRun = process.argv.includes('--dry-run');
  const selectedModes = [remoteSeed, remoteReset, remoteAddSectors, localReset].filter(Boolean).length;
  if (selectedModes > 1) {
    throw new Error('Choose exactly one reset or seed target.');
  }

  const remoteMode = remoteSeed || remoteReset || remoteAddSectors;
  const uri = remoteMode
    ? normalizeMongoUri(process.env.MONGO_URI || process.env.MONGODB_URI)
    : process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/metricsedu';
  if (remoteMode) {
    process.env.MONGO_URI = uri;
    assertSafeRemoteSeedTarget(process.env.MONGO_URI);
  } else {
    assertSafeTarget(uri);
  }

  if (remoteReset && !dryRun) {
    if (process.env.METRICSEDU_BACKUP_VERIFIED !== 'true' ||
        process.env.METRICSEDU_PRODUCTION_TARGET_CONFIRMED !== 'true' ||
        process.env.METRICSEDU_PRODUCTION_WIPE_CONFIRM !== 'WIPE ALL PRODUCTION DATA') {
      throw new Error('Remote reset requires a verified-backup flag, a production-target confirmation, and the exact wipe confirmation phrase.');
    }
  }

  const demoPasswords = DEMO_PASSWORDS;
  const passwordHashes = {
    admin: await bcrypt.hash(demoPasswords.admin, 10),
    teacher: await bcrypt.hash(demoPasswords.teacher, 10),
    student: await bcrypt.hash(demoPasswords.student, 10)
  };
  const dataset = makeDataset(passwordHashes);
  validateDataset(dataset);
  const additionalSectorDataset = makeAdditionalSectorDataset(dataset);

  if (dryRun) {
    console.log(remoteMode
      ? `Target: ${new URL(uri).hostname}/${DATABASE_NAME} (no connection made)`
      : `Target: loopback/${DATABASE_NAME} (no connection made)`);
    const plannedDataset = remoteAddSectors ? additionalSectorDataset : dataset;
    console.log(`${remoteAddSectors ? 'Students to append' : 'Students'}: ${plannedDataset.students.length} (${STUDENTS_PER_DIVISION} per division; divisions ${DIVISIONS.join(', ')})`);
    console.log(`${remoteAddSectors ? 'Teachers to append' : 'Teachers'}: ${plannedDataset.teachers.length}`);
    console.log(`${remoteAddSectors ? 'Courses to append' : 'Courses'}: ${plannedDataset.courses.length}`);
    console.log(`${remoteAddSectors ? 'Timetable slots to append' : 'Timetable slots'}: ${plannedDataset.timetables.length}`);
    console.log(`${remoteAddSectors ? 'Semester configs to append' : 'Semester configs'}: ${plannedDataset.semesters.length}`);
    console.log(`${remoteAddSectors ? 'Attendance sessions to append' : 'Attendance sessions'}: ${plannedDataset.attendanceSessions.length}`);
    console.log(`${remoteAddSectors ? 'Student marks to append' : 'Student marks'}: ${plannedDataset.studentMarks.length}`);
    console.log(`${remoteAddSectors ? 'Admins to append' : 'Admins'}: ${plannedDataset.admins.length}`);
    console.log(`Cohorts: ${plannedDataset.cohortSpecs.length}`);
    console.log('Institution types: Institute, Diploma, School, PU College');
    console.log('No database changes made (dry run).');
    return;
  }

  if (remoteMode) {
    await mongoose.connect(process.env.MONGO_URI, {
      dbName: DATABASE_NAME,
      serverSelectionTimeoutMS: 15000
    });
    const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
    if (mongoose.connection.name !== DATABASE_NAME ||
        localHosts.has(mongoose.connection.host.toLowerCase())) {
      throw new Error('Connected database did not pass the hosted metricsedu safety check.');
    }

    const db = mongoose.connection.db;
    const listedCollections = await db.listCollections().toArray();
    const collectionNames = listedCollections
      .filter(collection => !collection.name.startsWith('system.'))
      .map(collection => collection.name);

    if (remoteAddSectors) {
      await assertExistingDemoCollegeBeforeAppend();
      try {
        await initializeModels();
        await insertDataset(additionalSectorDataset);
        const counts = await verifyDataset(dataset);
        console.log('Demo Diploma, School, and PU College data appended without removing existing data.');
        console.log(JSON.stringify({
          database: DATABASE_NAME,
          appended: {
            institutions: additionalSectorDataset.admins.map(({ adminId, email, institutionType, institutionName }) =>
              ({ adminId, email, institutionType, institutionName })),
            users: additionalSectorDataset.admins.length +
              additionalSectorDataset.teachers.length + additionalSectorDataset.students.length,
            students: additionalSectorDataset.students.length,
            teachers: additionalSectorDataset.teachers.length,
            courses: additionalSectorDataset.courses.length,
            timetableSlots: additionalSectorDataset.timetables.length,
            semesters: additionalSectorDataset.semesters.length,
            attendanceSessions: additionalSectorDataset.attendanceSessions.length,
            studentMarks: additionalSectorDataset.studentMarks.length
          },
          totalDatabaseCounts: counts,
          demoPasswords,
          warning: 'These shared demo credentials are public. Use only with synthetic demo data; no real student photos or face templates are included.'
        }, null, 2));
      } catch (error) {
        try {
          await Promise.all([
            deleteSeedDocuments(User, [...additionalSectorDataset.admins, ...additionalSectorDataset.teachers, ...additionalSectorDataset.students]),
            deleteSeedDocuments(Semester, additionalSectorDataset.semesters),
            deleteSeedDocuments(Course, additionalSectorDataset.courses),
            deleteSeedDocuments(Timetable, additionalSectorDataset.timetables),
            deleteSeedDocuments(AttendanceSession, additionalSectorDataset.attendanceSessions),
            deleteSeedDocuments(StudentMark, additionalSectorDataset.studentMarks)
          ]);
        } catch (cleanupError) {
          throw new Error(`Add-only seed failed (${error.message}) and cleanup also failed (${cleanupError.message}). Inspect the target database before retrying.`);
        }
        throw new Error(`Add-only seed failed; inserted documents were rolled back. ${error.message}`);
      }
      return;
    }

    if (remoteReset) {
      const resetCollectionNames = listedCollections
        .filter(collection => collection.type === 'collection' && !collection.name.startsWith('system.'))
        .map(collection => collection.name);
      const collectionCounts = await Promise.all(resetCollectionNames.map(async collectionName => ({
        name: collectionName,
        count: await db.collection(collectionName).countDocuments({})
      })));
      const documentCount = collectionCounts.reduce((sum, item) => sum + item.count, 0);
      console.log(`Connected target: ${mongoose.connection.host}/${DATABASE_NAME}`);
      console.log(`Will remove ${documentCount} documents from ${resetCollectionNames.length} collections.`);

      try {
        for (const collectionName of resetCollectionNames) {
          await db.collection(collectionName).deleteMany({});
        }
        await initializeModels();
        await insertDataset(dataset);
        const counts = await verifyDataset(dataset);
        console.log('Hosted MetricsEdu production dataset reset and seeded successfully.');
        console.log(JSON.stringify({
          database: DATABASE_NAME,
          clearedCollections: resetCollectionNames.length,
          removedDocuments: documentCount,
          counts,
          studentsPerDivision: STUDENTS_PER_DIVISION,
          divisions: DIVISIONS,
          branches: INSTITUTIONS.institute.branches,
          semesters: INSTITUTIONS.institute.semesters,
          admin: { email: dataset.admins[0].email, institutionName: dataset.admins[0].institutionName },
          demoPasswords,
          warning: 'Demo passwords are shared and public. Use only with synthetic demo data; student profiles contain no real photos or face templates.'
        }, null, 2));
      } catch (error) {
        throw new Error(`Production reset/seed failed after deletion began. Restore the verified backup before retrying. ${error.message}`);
      }
      return;
    }

    for (const collectionName of collectionNames) {
      const count = await db.collection(collectionName).countDocuments({});
      if (count > 0) {
        throw new Error(`Refusing to seed a non-empty database: collection "${collectionName}" contains ${count} documents. Use a new empty metricsedu database.`);
      }
    }

    let counts;
    try {
      await initializeModels();
      await insertDataset(dataset);
      counts = await verifyDataset(dataset);
    } catch (error) {
      try {
        await Promise.all([
          deleteSeedDocuments(User, [...dataset.admins, ...dataset.teachers, ...dataset.students]),
          deleteSeedDocuments(Semester, dataset.semesters),
          deleteSeedDocuments(Course, dataset.courses),
          deleteSeedDocuments(Timetable, dataset.timetables),
          deleteSeedDocuments(AttendanceSession, dataset.attendanceSessions),
          deleteSeedDocuments(StudentMark, dataset.studentMarks)
        ]);
      } catch (cleanupError) {
        throw new Error(`Remote seed failed (${error.message}) and cleanup also failed (${cleanupError.message}). Inspect the target database before retrying.`);
      }
      throw new Error(`Remote seed failed; inserted demo documents were rolled back. ${error.message}`);
    }

    console.log('Hosted MetricsEdu demo dataset seeded successfully.');
    console.log(JSON.stringify({
      database: DATABASE_NAME,
      counts,
      studentsPerCohort: STUDENTS_PER_COHORT,
      teachersPerDepartment: TEACHERS_PER_DEPARTMENT,
      admins: dataset.admins.map(({ adminId, email, institutionType, institutionName }) =>
        ({ adminId, email, institutionType, institutionName })),
      demoPasswords,
      warning: 'Demo passwords are shared and public. Use only with synthetic demo data; student profiles contain no real photos or face templates.'
    }, null, 2));
    return;
  }

  if (!localReset) {
    throw new Error('Pass --confirm-reset for the local metricsedu database, --confirm-seed-remote for an empty hosted database, --confirm-add-demo-sectors to append the other demo institution types, or --confirm-reset-remote with the required safeguards for a hosted reset.');
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  if (mongoose.connection.name !== DATABASE_NAME ||
      !new Set(['127.0.0.1', 'localhost', '::1']).has(mongoose.connection.host.toLowerCase())) {
    throw new Error('Connected database did not pass the local reset safety check.');
  }

  const db = mongoose.connection.db;
  const collectionNames = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map(collection => collection.name);
  const appCollections = new Set([
    'users', 'courses', 'timetables', 'attendancesessions', 'semesters',
    'studentmarks', 'academicevents', 'learningposts'
  ]);
  const unexpectedCollections = collectionNames.filter(name =>
    !appCollections.has(name) && !name.startsWith('system.')
  );
  if (unexpectedCollections.length) {
    throw new Error(`Unexpected collections found; refusing reset: ${unexpectedCollections.join(', ')}`);
  }

  for (const collectionName of appCollections) {
    if (collectionNames.includes(collectionName)) {
      await db.dropCollection(collectionName);
    }
  }
  await initializeModels();
  await insertDataset(dataset);

  const counts = await verifyDataset(dataset);
  console.log('Local MetricsEdu dataset reset and seeded successfully.');
  console.log(JSON.stringify({
    database: DATABASE_NAME,
    counts,
    studentsPerCohort: STUDENTS_PER_COHORT,
    studentsPerDivision: STUDENTS_PER_DIVISION,
    teachersPerDepartment: TEACHERS_PER_DEPARTMENT,
    admins: dataset.admins.map(({ adminId, email, institutionType, institutionName }) =>
      ({ adminId, email, institutionType, institutionName })),
    demoPasswords,
    warning: 'Demo passwords are shared and public. Use only with synthetic demo data; student profiles contain no real photos or face templates.'
  }, null, 2));
}

main()
  .catch(error => {
    console.error(`Seed failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState) await mongoose.disconnect();
  });
