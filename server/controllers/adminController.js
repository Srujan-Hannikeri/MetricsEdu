const User = require('../models/User');
const AttendanceSession = require('../models/AttendanceSession');
const Course = require('../models/Course');
const Timetable = require('../models/Timetable');
const OnlineClass = require('../models/OnlineClass');
const Semester = require('../models/Semester');
const {
  getInstitutionTypeFilter,
  getStudentCohortFilter,
  getTenantAdminId,
  isSameInstitution,
  normalizeInstitutionType,
  dedupCourses
} = require('../config/institutions');

const SCHEDULE_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function normalizeCourseIdentity(code, title) {
  const sectionMatch = String(title || '').trim().match(/^(.*?)(?:\s*-\s*|\s+)Section\s+([A-F])$/i);
  if (!sectionMatch) return { code: String(code || '').trim().toUpperCase(), title: String(title || '').trim(), division: '' };
  const division = sectionMatch[2].toUpperCase();
  return {
    code: String(code || '').trim().toUpperCase().replace(new RegExp(`[-_ ]?${division}$`), ''),
    title: sectionMatch[1].trim(),
    division
  };
}

function getSemesterWeeks(semester) {
  if (!semester) return 16;
  const start = new Date(semester?.startDate);
  const end = new Date(semester?.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    throw new Error('The semester needs valid start and end dates before course hours can be scheduled.');
  }
  return Math.max(1, Math.ceil((end.getTime() - start.getTime() + 86400000) / (7 * 86400000)));
}

function getDailyHourTargets(weeklyHours, dayOffset = 0) {
  const total = Math.max(0, Math.round(weeklyHours));
  const base = Math.floor(total / SCHEDULE_DAYS.length);
  const extra = total % SCHEDULE_DAYS.length;
  const targets = SCHEDULE_DAYS.map((_, index) =>
    base + (Math.round((index + 1) * extra / SCHEDULE_DAYS.length) >
      Math.round(index * extra / SCHEDULE_DAYS.length) ? 1 : 0)
  );
  return SCHEDULE_DAYS.map((_, index) =>
    targets[(index - dayOffset + SCHEDULE_DAYS.length) % SCHEDULE_DAYS.length]
  );
}

const adminStatsCache = new Map();
const ADMIN_STATS_CACHE_TTL_MS = 20000;

// ─── System-wide statistics — scoped to admin's own institution ──────────────
exports.getAdminStats = async (req, res) => {
  try {
    const instType = req.user.institutionType || 'institute';
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });

    const includePhotos = req.query.includePhotos === 'true';
    const cacheKey = `${tenantAdminId.toString()}:${instType}:${includePhotos}`;
    const cached = adminStatsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < ADMIN_STATS_CACHE_TTL_MS) {
      res.set('Cache-Control', 'private, max-age=10, stale-while-revalidate=60');
      return res.json({ success: true, stats: cached.stats });
    }

    const typeFilter = getInstitutionTypeFilter(instType);

    const tenantUsers = { createdByAdmin: tenantAdminId, institutionType: typeFilter };
    const [totalStudents, totalTeachers, totalAdmins, studentsWithFace, courseIds] = await Promise.all([
      User.countDocuments({ ...tenantUsers, role: 'student' }),
      User.countDocuments({ ...tenantUsers, role: 'teacher' }),
      User.countDocuments({
        role: 'admin',
        institutionType: typeFilter,
        $or: [{ _id: tenantAdminId }, { createdByAdmin: tenantAdminId }]
      }),
      User.countDocuments({ ...tenantUsers, role: 'student', faceRegistered: true }),
      Course.find({ createdByAdmin: tenantAdminId }).distinct('_id')
    ]);
    const sessionFilter = { course: { $in: courseIds } };
    const totalCourses  = courseIds.length;
    const [totalSessions, totalTimetableSlots, attendanceStats, recentSessions] = await Promise.all([
      AttendanceSession.countDocuments(sessionFilter),
      Timetable.countDocuments({ course: { $in: courseIds }, institutionType: typeFilter }),
      AttendanceSession.aggregate([
        { $match: sessionFilter },
        { $group: { _id: null, average: { $avg: '$attendancePercentage' } } }
      ]),
      AttendanceSession.find(sessionFilter)
        .select(`course teacher sessionDate timeSlot attendancePercentage totalPresent totalEnrolled totalAbsent${includePhotos ? ' classPhoto teacherPhoto' : ''}`)
        .populate('course', 'code title')
        .populate('teacher', 'name')
        .sort({ sessionDate: -1 })
        .limit(15)
        .lean()
    ]);
    const avgAttendance = Math.round(attendanceStats[0]?.average || 0);
    const statsPayload = {
      totalStudents, totalTeachers, totalAdmins, studentsWithFace,
      faceRegistrationRate: totalStudents > 0 ? Math.round((studentsWithFace / totalStudents) * 100) : 0,
      totalCourses, totalSessions, totalTimetableSlots, avgAttendance, recentSessions
    };
    adminStatsCache.set(cacheKey, { stats: statsPayload, ts: Date.now() });

    res.set('Cache-Control', 'private, max-age=10, stale-while-revalidate=60');
    return res.json({
      success: true,
      stats: statsPayload
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════
//  TIME HELPERS
// ═══════════════════════════════════════════════════════════════════

function parseTimeToMinutes(t) {
  if (!t) return 0;
  let str = t.trim().toLowerCase();
  const isPM = str.includes('pm');
  const isAM = str.includes('am');
  str = str.replace(/[ap]m/g, '').trim();
  const parts = str.split(':');
  let h = parseInt(parts[0], 10) || 0;
  let m = parseInt(parts[1], 10) || 0;
  if (isPM && h < 12) h += 12;
  if (isAM && h === 12) h = 0;
  if (!isPM && !isAM && h >= 1 && h <= 6) h += 12;
  return h * 60 + m;
}

function parseSlotTimes(slotStr) {
  if (!slotStr) return null;
  const parts = slotStr.split(/\s*(?:-|–|—|to)\s*/i);
  if (parts.length < 2) return null;
  const start = parseTimeToMinutes(parts[0]);
  const end = parseTimeToMinutes(parts[1]);
  if (end <= start) return null;
  return { start, end, rawStart: parts[0].trim(), rawEnd: parts[1].trim() };
}

function getTimetableSlotTimes(slot) {
  if (slot.startMinutes > 0 && slot.endMinutes > slot.startMinutes) {
    return { start: slot.startMinutes, end: slot.endMinutes };
  }
  const parsed = parseSlotTimes(slot.timeSlot);
  return parsed ? { start: parsed.start, end: parsed.end } : null;
}

function getCurrentISTDayAndMinutes(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hours = Number(map.hour) % 24;
  const minutes = Number(map.minute);
  return {
    todayName: map.weekday,
    nowMinutes: hours * 60 + minutes,
    timeLabel: `${hours}:${String(minutes).padStart(2, '0')}`
  };
}

function checkTeacherBreakViolation(newSlotStr, existingSlots, teacherName, context = {}) {
  const newTimes = parseSlotTimes(newSlotStr);
  if (!newTimes) return null;

  const duration = newTimes.end - newTimes.start;
  if (duration > 120) {
    return `Duration Constraint: A teacher's class cannot exceed 2 hours. Selected slot is ${duration} mins.`;
  }

  const dailyMinutes = existingSlots.reduce((total, slot) => {
    const times = getTimetableSlotTimes(slot);
    return total + (times ? times.end - times.start : 0);
  }, 0);
  if (dailyMinutes + duration > 120) {
    return `Daily Load Constraint: ${teacherName} can teach at most 2 hours per day (including labs). This assignment would total ${dailyMinutes + duration} mins.`;
  }

  for (const s of existingSlots) {
    const sTimes = parseSlotTimes(s.timeSlot);
    if (!sTimes) continue;

    if (newTimes.start < sTimes.end && newTimes.end > sTimes.start) {
      return `Overlap: ${teacherName} is already teaching during ${s.timeSlot} on ${s.day} (Div ${s.division}).`;
    }
    const sCourseId = (s.course?._id || s.course || '').toString();
    const isSameSubjectContinuation = Boolean(
      context.courseId &&
      sCourseId === String(context.courseId) &&
      (s.division || '').toUpperCase() === String(context.division || '').toUpperCase()
    );
    const gapAfter = newTimes.start - sTimes.end;
    if (gapAfter >= 0 && gapAfter < 15 && !(isSameSubjectContinuation && gapAfter === 0)) {
      return `Break Constraint: ${teacherName} needs at least a 15-minute break between separate classes. The previous class ended at ${sTimes.rawEnd} on ${s.day} (gap: ${gapAfter} min).`;
    }
    const gapBefore = sTimes.start - newTimes.end;
    if (gapBefore >= 0 && gapBefore < 15 && !(isSameSubjectContinuation && gapBefore === 0)) {
      return `Break Constraint: ${teacherName} needs at least a 15-minute break between separate classes. The next class starts at ${sTimes.rawStart} on ${s.day} (gap: ${gapBefore} min).`;
    }
  }
  return null;
}

function getAdjacentContinuation(slots, courseId, division, timeSlot) {
  const targetTimes = parseSlotTimes(timeSlot);
  if (!targetTimes) return null;
  return slots.find(slot => {
    const slotCourseId = (slot.course?._id || slot.course || '').toString();
    const times = getTimetableSlotTimes(slot);
    return slotCourseId === String(courseId) &&
      (slot.division || '').toUpperCase() === String(division || '').toUpperCase() &&
      times && (times.end === targetTimes.start || targetTimes.end === times.start);
  }) || null;
}

// ═══════════════════════════════════════════════════════════════════
//  TIMETABLE COLLISION SANITIZER (Auto-resolves existing teacher overlaps)
// ═══════════════════════════════════════════════════════════════════

async function sanitizeTimetableTeacherCollisions(tenantAdminId, instType) {
  try {
    const instFilter = getInstitutionTypeFilter(instType);
    const allSlots = await Timetable.find({
      institutionType: instFilter
    }).populate('course', 'code title semester standard pucYear branch').populate('teacher', 'name');

    const teacherMap = new Map();
    for (const slot of allSlots) {
      const tid = (slot.teacher?._id || slot.teacher)?.toString();
      if (!tid) continue;
      if (!teacherMap.has(tid)) teacherMap.set(tid, []);
      teacherMap.get(tid).push(slot);
    }

    const standardSlots = [
      { slot: '08:30 AM - 09:25 AM', start: 510, end: 565 },
      { slot: '09:25 AM - 10:20 AM', start: 565, end: 620 },
      { slot: '10:50 AM - 11:45 AM', start: 650, end: 705 },
      { slot: '11:45 AM - 12:40 PM', start: 705, end: 760 },
      { slot: '01:30 PM - 03:30 PM', start: 810, end: 930 }
    ];

    for (const [tid, tSlots] of teacherMap.entries()) {
      const dayMap = {};
      for (const s of tSlots) {
        if (!dayMap[s.day]) dayMap[s.day] = [];
        dayMap[s.day].push(s);
      }

      for (const day of Object.keys(dayMap)) {
        const slotsOnDay = dayMap[day];
        slotsOnDay.sort((a, b) => (a.startMinutes || 0) - (b.startMinutes || 0));

        for (let i = 0; i < slotsOnDay.length; i++) {
          for (let j = i + 1; j < slotsOnDay.length; j++) {
            const s1 = slotsOnDay[i];
            const s2 = slotsOnDay[j];

            const times1 = parseSlotTimes(s1.timeSlot) || { start: s1.startMinutes, end: s1.endMinutes };
            const times2 = parseSlotTimes(s2.timeSlot) || { start: s2.startMinutes, end: s2.endMinutes };

            const isOverlap = (s1.timeSlot && s2.timeSlot && s1.timeSlot.trim() === s2.timeSlot.trim()) ||
              (times1 && times2 && times1.start < times2.end && times1.end > times2.start);

            if (isOverlap) {
              // We have a collision! s1 keeps its slot; s2 is relocated to a free slot on that day
              const otherDivSlots = await Timetable.find({
                day,
                division: s2.division,
                semester: s2.semester,
                branch: s2.branch,
                institutionType: instFilter,
                _id: { $ne: s2._id }
              });

              const allTeacherSlotsOnDay = await Timetable.find({
                day,
                teacher: tid,
                institutionType: instFilter,
                _id: { $ne: s2._id }
              });

              let resolvedSlot = null;
              for (const cand of standardSlots) {
                const divBusy = otherDivSlots.some(os => os.timeSlot && os.timeSlot.trim() === cand.slot.trim());
                if (divBusy) continue;

                const teacherBusy = allTeacherSlotsOnDay.some(ts => {
                  if (ts.timeSlot && ts.timeSlot.trim() === cand.slot.trim()) return true;
                  const tTimes = parseSlotTimes(ts.timeSlot);
                  return tTimes && cand.start < tTimes.end && cand.end > tTimes.start;
                });
                if (teacherBusy) continue;

                const breakErr = checkTeacherBreakViolation(cand.slot, allTeacherSlotsOnDay, s2.teacher?.name || 'Teacher');
                if (breakErr) continue;

                resolvedSlot = cand;
                break;
              }

              if (resolvedSlot) {
                await Timetable.findByIdAndUpdate(s2._id, {
                  timeSlot: resolvedSlot.slot,
                  startMinutes: resolvedSlot.start,
                  endMinutes: resolvedSlot.end
                });
                s2.timeSlot = resolvedSlot.slot;
                s2.startMinutes = resolvedSlot.start;
                s2.endMinutes = resolvedSlot.end;
              } else {
                await Timetable.findByIdAndDelete(s2._id);
                slotsOnDay.splice(j, 1);
                j--;
              }
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('Sanitize timetable collision warning:', err);
  }
}

// ═══════════════════════════════════════════════════════════════════
//  TIMETABLE CRUD
// ═══════════════════════════════════════════════════════════════════

async function syncSetupTeachers(tenantAdminId, institutionType, scope = {}) {
  const key = JSON.stringify([String(tenantAdminId), institutionType, Object.entries(scope).sort(([a], [b]) => a.localeCompare(b))]);
  if (!setupSyncRequests.has(key)) {
    const operation = runSetupTeacherSync(tenantAdminId, institutionType, scope)
      .finally(() => setupSyncRequests.delete(key));
    setupSyncRequests.set(key, operation);
  }
  return setupSyncRequests.get(key);
}

const setupSyncRequests = new Map();
const TIMETABLE_COURSE_FIELDS = 'code title department branch semester standard pucYear pucDept teacher';

async function hasPendingTimetableSetup(tenantAdminId, institutionType, scope) {
  return Boolean(await Semester.exists({
    adminId: tenantAdminId, institutionType: getInstitutionTypeFilter(institutionType),
    isActive: true, ...scope,
    $expr: { $ne: [{ $ifNull: ['$syncedAssignmentRevision', -1] }, { $ifNull: ['$assignmentRevision', 0] }] }
  }));
}

async function hydrateTimetableSlots(slots, courses, knownTeachers = []) {
  const courseById = new Map(courses.map(course => [String(course._id), course]));
  const teacherById = new Map(knownTeachers.map(teacher => [
    String(teacher._id), { _id: teacher._id, name: teacher.name, teacherId: teacher.teacherId }
  ]));
  const missing = [...new Set(slots.map(slot => String(slot.teacher || '')).filter(id => id && !teacherById.has(id)))];
  if (missing.length) {
    const teachers = await User.find({ _id: { $in: missing } }).select('name teacherId').lean();
    teachers.forEach(teacher => teacherById.set(String(teacher._id), teacher));
  }
  return slots.map(slot => ({
    ...slot,
    course: courseById.get(String(slot.course)) || null,
    teacher: teacherById.get(String(slot.teacher)) || null
  }));
}
async function runSetupTeacherSync(tenantAdminId, institutionType, scope) {
  const { ensureCoursesForSemester } = require('./semesterController');
  const semesters = await Semester.find({
    adminId: tenantAdminId,
    institutionType: getInstitutionTypeFilter(institutionType),
    isActive: true,
    ...scope
  }).select('branch semesterNumber standard pucYear pucDept assignmentRevision syncedAssignmentRevision')
    .sort({ createdAt: -1 }).lean();
  const seen = new Set();
  const pending = [];
  for (const semester of semesters) {
    const key = JSON.stringify([semester.branch, semester.semesterNumber, semester.standard, semester.pucYear, semester.pucDept]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (semester.syncedAssignmentRevision !== (semester.assignmentRevision || 0)) pending.push(semester._id);
  }
  if (!pending.length) return;
  const configurations = await Semester.find({ _id: { $in: pending }, adminId: tenantAdminId });
  // Limit parallel repairs to avoid exhausting the serverless connection pool.
  for (let index = 0; index < configurations.length; index += 3) {
    await Promise.all(configurations.slice(index, index + 3).map(semester => ensureCoursesForSemester(semester, tenantAdminId)));
  }
}

exports.getTimetables = async (req, res) => {
  try {
    const { division, day, semester, branch, standard, institutionType, pucYear, pucDept } = req.query;
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }

    const filter = { institutionType: getInstitutionTypeFilter(actorType) };

    if (institutionType && normalizeInstitutionType(institutionType) !== actorType) {
      return res.status(403).json({ success: false, message: 'Timetables are restricted to your institution.' });
    }

    if (req.user.role === 'student') {
      // Read the student's cohort first. Setup reconciliation is only needed for an empty legacy schedule.
      const readStudentSlots = async () => {
        const cohort = getStudentCohortFilter(req.user);
        const courses = await Course.find({ ...cohort, createdByAdmin: tenantAdminId })
          .select(TIMETABLE_COURSE_FIELDS).lean();
        if (!courses.length) return [];
        const slots = await Timetable.find({
          ...cohort, course: { $in: courses.map(c => c._id) },
          division: String(req.user.division || req.user.section || division || 'A').toUpperCase(),
          ...(day ? { day } : {})
        }).sort({ day: 1, timeSlot: 1 }).lean();
        return hydrateTimetableSlots(slots, courses);
      };
      const { institutionType: ignored, semester: studentSemester, ...cohort } = getStudentCohortFilter(req.user);
      const scope = { ...cohort, ...(studentSemester ? { semesterNumber: studentSemester } : {}) };
      const [slots, pending] = await Promise.all([
        readStudentSlots(), hasPendingTimetableSetup(tenantAdminId, actorType, scope)
      ]);
      if (slots.length && !pending) {
        return res.json({ success: true, slots });
      }
      // Retain the existing repair path for older or incomplete configurations.
    }
    const setupScope = req.user.role === 'student'
      ? (() => {
          const { institutionType: ignored, semester: studentSemester, ...cohort } = getStudentCohortFilter(req.user);
          return { ...cohort, ...(studentSemester ? { semesterNumber: studentSemester } : {}) };
        })()
      : {
          ...(branch ? { branch } : {}),
          ...(semester ? { semesterNumber: Number(semester) } : {}),
          ...(standard ? { standard } : {}),
          ...(pucYear ? { pucYear } : {}),
          ...(pucDept ? { pucDept } : {}),
          ...(req.user.role === 'teacher' && ['institute', 'diploma'].includes(actorType)
            ? { branch: req.user.branch || req.user.department } : {})
        };
    await syncSetupTeachers(tenantAdminId, actorType, setupScope);
    const tenantCourseIds = await Course.find({ createdByAdmin: tenantAdminId }).distinct('_id');
    filter.course = { $in: tenantCourseIds };
    if (req.user.role === 'teacher') filter.teacher = req.user._id;

    if (division) filter.division = division.toUpperCase();
    if (day) filter.day = day;
    if (req.user.role === 'student') {
      Object.assign(filter, getStudentCohortFilter(req.user));
      filter.division = (req.user.division || req.user.section || division || 'A').toUpperCase();
    } else {
      if (semester) filter.semester = Number(semester);
      if (branch) filter.branch = branch;
      if (standard) filter.standard = standard;
      if (actorType === 'pu_college') {
        if (req.user.role === 'admin') {
          if (pucYear) filter.pucYear = pucYear;
          if (pucDept) filter.pucDept = pucDept;
        } else {
          filter.pucDept = req.user.pucDept;
          if (req.user.pucYear) filter.pucYear = req.user.pucYear;
        }
      } else if (actorType === 'school' && req.user.role === 'teacher' && req.user.standard) {
        filter.standard = req.user.standard;
      } else if (req.user.role === 'teacher' && (actorType === 'institute' || actorType === 'diploma')) {
        const teacherBranch = req.user.branch || req.user.department;
        if (branch && branch !== teacherBranch) {
          return res.status(403).json({ success: false, message: 'Timetables are restricted to your department.' });
        }
        filter.branch = teacherBranch;
      }
    }

    const slots = await Timetable.find(filter)
      .populate('course', 'code title department branch')
      .populate('teacher', 'name teacherId email')
      .sort({ day: 1, timeSlot: 1 })
      .lean();

    res.set('Cache-Control', 'private, no-store');
    return res.json({ success: true, slots });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.createTimetableEntry = async (req, res) => {
  try {
    const { day, timeSlot, courseId, teacherId, division, classroom, semester, branch,
      standard, pucYear, pucDept } = req.body;
    const effectiveInstitutionType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }

    if (!day || !timeSlot || !courseId || !teacherId)
      return res.status(400).json({ success: false, message: 'Day, timeSlot, course, and teacher are required.' });

    const [course, teacher] = await Promise.all([
      Course.findOne({ _id: courseId, createdByAdmin: tenantAdminId }),
      User.findOne({
        _id: teacherId,
        role: 'teacher',
        createdByAdmin: tenantAdminId,
        institutionType: getInstitutionTypeFilter(effectiveInstitutionType)
      })
    ]);
    if (!course || !teacher || !isSameInstitution(course, req.user) || !isSameInstitution(teacher, req.user)) {
      return res.status(400).json({ success: false, message: 'Choose a course and teacher from your institution.' });
    }
    if (!course.teacher) {
      return res.status(400).json({ success: false, message: 'Assign a teacher in subject setup before scheduling this subject.' });
    }
    if (course.teacher.toString() !== teacher._id.toString()) {
      return res.status(400).json({ success: false, message: 'The selected teacher is not assigned to this course.' });
    }
    if ((effectiveInstitutionType === 'institute' || effectiveInstitutionType === 'diploma') &&
        semester && Number(semester) !== Number(course.semester)) {
      return res.status(400).json({ success: false, message: 'The selected semester does not match the course.' });
    }

    const trimmedSlot = timeSlot.trim();
    const trimmedRoom = (classroom || 'Smart Lecture Hall LH-301').trim();
    const targetDiv = division ? division.toUpperCase() : 'A';
    const targetSem = course.semester;
    const targetBranch = course.branch || course.department || branch || '';
    const targetStandard = course.standard || standard || '';
    const targetPucYear = course.pucYear || pucYear || '';
    const targetPucDept = course.pucDept || teacher.pucDept || pucDept || '';
    const tenantCourseIds = await Course.find({ createdByAdmin: tenantAdminId }).distinct('_id');
    if (((effectiveInstitutionType === 'institute' || effectiveInstitutionType === 'diploma') &&
          (teacher.branch || teacher.department) !== targetBranch) ||
        (effectiveInstitutionType === 'pu_college' && teacher.pucDept !== targetPucDept)) {
      return res.status(400).json({ success: false, message: 'The selected teacher does not belong to this department.' });
    }
    if ((branch && targetBranch && branch !== targetBranch) ||
        (standard && targetStandard && standard !== targetStandard) ||
        (pucYear && targetPucYear && pucYear !== targetPucYear) ||
        (pucDept && targetPucDept && pucDept !== targetPucDept)) {
      return res.status(400).json({ success: false, message: 'The timetable cohort does not match the selected course.' });
    }

    // 1. Same division/semester clash
    const classConflict = await Timetable.findOne({
      day, timeSlot: trimmedSlot, division: targetDiv, semester: targetSem,
      branch: targetBranch, standard: targetStandard, pucYear: targetPucYear, pucDept: targetPucDept,
      institutionType: getInstitutionTypeFilter(effectiveInstitutionType),
      course: { $in: tenantCourseIds }
    }).populate('course', 'code title');
    if (classConflict && classConflict.course && classConflict.course._id.toString() !== courseId) {
      return res.status(400).json({
        success: false,
        message: `Conflict: Division ${targetDiv} already has "${classConflict.course.code}" on ${day} at ${trimmedSlot}.`
      });
    }

    // 2. Teacher double-booking check: A teacher CANNOT be assigned to two classes at the same time
    const targetSlotTimes = parseSlotTimes(trimmedSlot);
    const teacherExistingSlots = await Timetable.find({
      day,
      teacher: teacherId,
      institutionType: getInstitutionTypeFilter(effectiveInstitutionType)
    }).populate('course', 'code title');

    const adjacentContinuation = getAdjacentContinuation(
      await Timetable.find({ day, course: courseId, division: targetDiv, institutionType: getInstitutionTypeFilter(effectiveInstitutionType) }).select('course teacher division timeSlot startMinutes endMinutes'),
      courseId, targetDiv, trimmedSlot
    );
    if (adjacentContinuation && String(adjacentContinuation.teacher) !== String(teacherId)) {
      return res.status(400).json({ success: false, message: 'A continuation of the same subject must stay assigned to the same teacher.' });
    }

    const teacherOverlap = teacherExistingSlots.find(s => {
      if (s.timeSlot === trimmedSlot) return true;
      if (targetSlotTimes) {
        const sTimes = parseSlotTimes(s.timeSlot);
        if (sTimes) {
          return targetSlotTimes.start < sTimes.end && targetSlotTimes.end > sTimes.start;
        }
      }
      return false;
    });

    if (teacherOverlap) {
      return res.status(400).json({
        success: false,
        message: `Teacher Conflict: "${teacher.name}" is already assigned to Division ${teacherOverlap.division || 'A'} (${teacherOverlap.course?.code || 'Course'}) on ${day} at ${teacherOverlap.timeSlot}. A teacher cannot be assigned to two classes at the same time.`
      });
    }

    // 3. Teacher break rule
    const breakError = checkTeacherBreakViolation(trimmedSlot, teacherExistingSlots, teacher.name || 'Teacher', {
      courseId,
      division: targetDiv
    });
    if (breakError) return res.status(400).json({ success: false, message: breakError });

    // 3. Classroom clash
    const roomConflict = await Timetable.findOne({
      day, timeSlot: trimmedSlot, classroom: trimmedRoom,
      institutionType: getInstitutionTypeFilter(effectiveInstitutionType),
      course: { $in: tenantCourseIds }
    });
    if (roomConflict && (roomConflict.division !== targetDiv || roomConflict.semester !== targetSem)) {
      return res.status(400).json({
        success: false,
        message: `Classroom "${trimmedRoom}" is already occupied on ${day} at ${trimmedSlot} by Division ${roomConflict.division}.`
      });
    }

    const slotTimes = parseSlotTimes(trimmedSlot) || { start: 0, end: 0 };
    const newSlot = new Timetable({
      day, timeSlot: trimmedSlot, course: courseId, teacher: teacherId,
      division: targetDiv, classroom: trimmedRoom, semester: targetSem,
      branch: targetBranch,
      startMinutes: slotTimes.start, endMinutes: slotTimes.end,
      institutionType: effectiveInstitutionType,
      standard: targetStandard,
      pucYear: targetPucYear,
      pucDept: targetPucDept
    });
    await newSlot.save();
    const populated = await Timetable.findById(newSlot._id)
      .populate('course', 'code title department branch')
      .populate('teacher', 'name teacherId email');
    return res.status(201).json({ success: true, message: 'Timetable entry added.', slot: populated });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.updateTimetableEntry = async (req, res) => {
  try {
    const { id } = req.params;
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const institutionFilter = getInstitutionTypeFilter(actorType);
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    const existing = await Timetable.findOne({ _id: id, institutionType: institutionFilter });
    if (!existing) return res.status(404).json({ success: false, message: 'Entry not found.' });
    if (!(await Course.exists({ _id: existing.course, createdByAdmin: tenantAdminId }))) {
      return res.status(404).json({ success: false, message: 'Entry not found.' });
    }

    const targetDay = req.body.day || existing.day;
    const targetSlot = (req.body.timeSlot || existing.timeSlot).trim();
    const targetCourse = req.body.courseId || req.body.course || existing.course;
    const targetTeacher = req.body.teacherId || req.body.teacher || existing.teacher;
    const targetRoom = (req.body.classroom || existing.classroom).trim();
    const targetDiv = (req.body.division || existing.division).toUpperCase();
    const [course, teacher] = await Promise.all([
      Course.findOne({ _id: targetCourse, createdByAdmin: tenantAdminId }),
      User.findOne({
        _id: targetTeacher,
        role: 'teacher',
        createdByAdmin: tenantAdminId,
        institutionType: institutionFilter
      })
    ]);
    if (!course || !teacher || !isSameInstitution(course, req.user) || !isSameInstitution(teacher, req.user)) {
      return res.status(400).json({ success: false, message: 'Choose a course and teacher from your institution.' });
    }
    if (!course.teacher) {
      return res.status(400).json({ success: false, message: 'Assign a teacher in subject setup before scheduling this subject.' });
    }
    if (course.teacher.toString() !== teacher._id.toString()) {
      return res.status(400).json({ success: false, message: 'The selected teacher is not assigned to this course.' });
    }
    if ((actorType === 'institute' || actorType === 'diploma') &&
        req.body.semester && Number(req.body.semester) !== Number(course.semester)) {
      return res.status(400).json({ success: false, message: 'The selected semester does not match the course.' });
    }
    const targetSem = course.semester;
    const targetBranch = course.branch || course.department || '';
    const targetStandard = course.standard || '';
    const targetPucYear = course.pucYear || '';
    const targetPucDept = course.pucDept || teacher.pucDept || '';
    const tenantCourseIds = await Course.find({ createdByAdmin: tenantAdminId }).distinct('_id');
    if (((actorType === 'institute' || actorType === 'diploma') &&
          (teacher.branch || teacher.department) !== targetBranch) ||
        (actorType === 'pu_college' && teacher.pucDept !== targetPucDept)) {
      return res.status(400).json({ success: false, message: 'The selected teacher does not belong to this department.' });
    }
    if ((req.body.branch && req.body.branch !== targetBranch) ||
        (req.body.standard && req.body.standard !== targetStandard) ||
        (req.body.pucYear && req.body.pucYear !== targetPucYear) ||
        (req.body.pucDept && req.body.pucDept !== targetPucDept)) {
      return res.status(400).json({ success: false, message: 'The timetable cohort does not match the selected course.' });
    }

    if (targetCourse) {
      const classConflict = await Timetable.findOne({
        _id: { $ne: id }, day: targetDay, timeSlot: targetSlot,
        division: targetDiv, semester: targetSem, branch: targetBranch,
        standard: targetStandard, pucYear: targetPucYear, pucDept: targetPucDept,
        institutionType: institutionFilter,
        course: { $in: tenantCourseIds }
      }).populate('course', 'code title');
      if (classConflict && classConflict.course && classConflict.course._id.toString() !== targetCourse.toString()) {
        return res.status(400).json({
          success: false,
          message: `Conflict: Division ${targetDiv} already has "${classConflict.course.code}" on ${targetDay} at ${targetSlot}.`
        });
      }
    }

    if (targetTeacher) {
      const targetSlotTimes = parseSlotTimes(targetSlot);
      const teacherExistingSlots = await Timetable.find({
        _id: { $ne: id },
        day: targetDay,
        teacher: targetTeacher,
        institutionType: institutionFilter
      }).populate('course', 'code title');

      const adjacentContinuation = getAdjacentContinuation(
        await Timetable.find({ _id: { $ne: id }, day: targetDay, course: targetCourse, division: targetDiv, institutionType: institutionFilter }).select('course teacher division timeSlot startMinutes endMinutes'),
        targetCourse, targetDiv, targetSlot
      );
      if (adjacentContinuation && String(adjacentContinuation.teacher) !== String(targetTeacher)) {
        return res.status(400).json({ success: false, message: 'A continuation of the same subject must stay assigned to the same teacher.' });
      }

      const teacherOverlap = teacherExistingSlots.find(s => {
        if (s.timeSlot === targetSlot) return true;
        if (targetSlotTimes) {
          const sTimes = parseSlotTimes(s.timeSlot);
          if (sTimes) {
            return targetSlotTimes.start < sTimes.end && targetSlotTimes.end > sTimes.start;
          }
        }
        return false;
      });

      if (teacherOverlap) {
        return res.status(400).json({
          success: false,
          message: `Teacher Conflict: "${teacher.name}" is already assigned to Division ${teacherOverlap.division || 'A'} (${teacherOverlap.course?.code || 'Course'}) on ${targetDay} at ${teacherOverlap.timeSlot}. A teacher cannot be assigned to two classes at the same time.`
        });
      }

      const breakError = checkTeacherBreakViolation(targetSlot, teacherExistingSlots, teacher.name || 'Teacher', {
        courseId: targetCourse,
        division: targetDiv
      });
      if (breakError) return res.status(400).json({ success: false, message: breakError });
    }

    if (targetRoom) {
      const roomConflict = await Timetable.findOne({
        _id: { $ne: id }, day: targetDay, timeSlot: targetSlot, classroom: targetRoom,
        institutionType: institutionFilter,
        course: { $in: tenantCourseIds }
      });
      if (roomConflict && roomConflict.division !== targetDiv) {
        return res.status(400).json({
          success: false,
          message: `Classroom "${targetRoom}" is already booked by Division ${roomConflict.division} on ${targetDay} at ${targetSlot}.`
        });
      }
    }

    const slotTimes = parseSlotTimes(targetSlot) || { start: 0, end: 0 };
    const updateData = {
      ...req.body,
      course: targetCourse,
      teacher: targetTeacher,
      branch: targetBranch,
      semester: targetSem,
      standard: targetStandard,
      pucYear: targetPucYear,
      pucDept: targetPucDept,
      institutionType: actorType,
      startMinutes: slotTimes.start,
      endMinutes: slotTimes.end
    };
    const updated = await Timetable.findOneAndUpdate(
      { _id: id, institutionType: institutionFilter },
      { $set: updateData },
      { new: true }
    )
      .populate('course', 'code title department branch')
      .populate('teacher', 'name teacherId email');
    return res.json({ success: true, message: 'Timetable entry updated.', slot: updated });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.saveTimetableChanges = async (req, res) => {
  const fail = (message, status = 400) => { const error = new Error(message); error.status = status; throw error; };
  let session;
  try {
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    const changes = req.body.changes;
    if (!Array.isArray(changes) || !changes.length) return res.status(400).json({ success: false, message: 'No timetable changes supplied.' });
    const institutionType = normalizeInstitutionType(req.user.institutionType || 'institute');
    session = await Timetable.startSession();
    const applyChanges = async activeSession => {
      const courses = await Course.find({ createdByAdmin: tenantAdminId, institutionType: getInstitutionTypeFilter(institutionType) })
        .select('_id code teacher branch department pucDept pucYear standard semester section').session(activeSession).lean();
      const courseMap = new Map(courses.map(course => [String(course._id), course]));
      const affectedDays = [...new Set(changes.filter(c => !c.deleteSlot).map(c => c.day).filter(Boolean))];
      const changedIds = changes.filter(c => !c.isNew && /^[a-f\d]{24}$/i.test(String(c.slotId || ''))).map(c => c.slotId);
      const originalSlots = await Timetable.find({
        course: { $in: [...courseMap.keys()] }, institutionType: getInstitutionTypeFilter(institutionType),
        $or: [{ day: { $in: affectedDays } }, { _id: { $in: changedIds } }]
      }).session(activeSession).lean();
      const originalMap = new Map(originalSlots.map(slot => [String(slot._id), slot]));
      const finalMap = new Map(originalMap);
      const operations = [];
      const seen = new Set();
      const teacherIds = [...new Set(changes.filter(change => !change.deleteSlot).map(change => String(change.teacherId || '')).filter(Boolean))];
      if (teacherIds.some(id => !/^[a-f\d]{24}$/i.test(id))) fail('Select a valid teacher for each class.');
      const teachers = await User.find({ _id: { $in: teacherIds }, role: 'teacher', createdByAdmin: tenantAdminId, institutionType: getInstitutionTypeFilter(institutionType) })
        .select('_id name branch department pucDept').session(activeSession).lean();
      const teacherMap = new Map(teachers.map(teacher => [String(teacher._id), teacher]));
      for (const change of changes) {
        const id = change.isNew ? String(new Timetable()._id) : String(change.slotId || '');
        if (!/^[a-f\d]{24}$/i.test(id) || seen.has(id)) fail('A timetable slot is invalid or duplicated.');
        seen.add(id);
        const original = originalMap.get(id);
        if (!change.isNew && !original) fail('A slot no longer exists. Reload the timetable and review your changes.', 409);
        if (change.deleteSlot) {
          if (!original) fail('Only saved slots can be deleted.');
          finalMap.delete(id);
          operations.push({ original, next: null });
          continue;
        }
        const course = courseMap.get(String(change.courseId || ''));
        const teacher = teacherMap.get(String(change.teacherId || ''));
        if (!course || !teacher) fail('Choose a course and teacher from your institution for each class.');
        if (!course.teacher) fail(`Assign a teacher to ${course.code} in subject setup first.`);
        if (String(course.teacher) !== String(teacher._id)) fail(`The selected teacher is not assigned to ${course.code}.`);
        if (((institutionType === 'institute' || institutionType === 'diploma') && (teacher.branch || teacher.department) !== (course.branch || course.department)) ||
            (institutionType === 'pu_college' && teacher.pucDept !== course.pucDept)) fail(`The teacher for ${course.code} belongs to another department.`);
        const division = String(change.division || original?.division || 'A').toUpperCase();
        if (!/^[A-F]$/.test(division) || (course.section && String(course.section).toUpperCase() !== division)) fail(`Course ${course.code} does not belong to Division ${division}.`);
        const times = parseSlotTimes(change.timeSlot);
        if (!times || times.start < 0 || times.end > 1440 || times.end - times.start > 120 || !SCHEDULE_DAYS.includes(change.day)) fail('Choose a valid day and class time of at most 2 hours.');
        const fields = change.cohortFields || {};
        if ((fields.semester && Number(fields.semester) !== Number(course.semester)) ||
            (fields.branch && fields.branch !== (course.branch || course.department)) ||
            (fields.standard && fields.standard !== course.standard) || (fields.pucYear && fields.pucYear !== course.pucYear) ||
            (fields.pucDept && fields.pucDept !== course.pucDept)) fail(`Course ${course.code} does not match the selected cohort.`);
        const next = { ...(original || new Timetable({ _id: id }).toObject()), _id: id,
          day: change.day, timeSlot: change.timeSlot.trim(), startMinutes: times.start, endMinutes: times.end,
          course: course._id, teacher: teacher._id, division, classroom: String(change.classroom || original?.classroom || 'Class Room: AS-11').trim(),
          semester: course.semester, branch: course.branch || course.department || '', standard: course.standard || '',
          pucYear: course.pucYear || '', pucDept: course.pucDept || '', institutionType };
        finalMap.set(id, next);
        operations.push({ original: original || null, next });
      }
      const finalSlots = [...finalMap.values()];
      const sameCohort = (a, b) => ['division', 'semester', 'branch', 'standard', 'pucYear', 'pucDept'].every(key => String(a[key] ?? '') === String(b[key] ?? ''));
      for (const { next } of operations) {
        if (!next) continue;
        const others = finalSlots.filter(slot => String(slot._id) !== String(next._id) && slot.day === next.day);
        const nextTimes = getTimetableSlotTimes(next);
        const overlap = slot => { const times = getTimetableSlotTimes(slot); return times && nextTimes.start < times.end && nextTimes.end > times.start; };
        if (others.some(slot => sameCohort(slot, next) && overlap(slot))) fail(`Division ${next.division} has overlapping classes on ${next.day} at ${next.timeSlot}.`);
        const teacherSlots = others.filter(slot => String(slot.teacher) === String(next.teacher));
        const violation = checkTeacherBreakViolation(next.timeSlot, teacherSlots, teacherMap.get(String(next.teacher))?.name || 'The assigned teacher', { courseId: next.course, division: next.division });
        if (violation) fail(violation);
        const adjacent = getAdjacentContinuation(others, next.course, next.division, next.timeSlot);
        if (adjacent && String(adjacent.teacher) !== String(next.teacher)) fail('A continuation must keep the same teacher.');
        if (others.some(slot => slot.classroom === next.classroom && slot.division !== next.division && overlap(slot))) fail(`Classroom ${next.classroom} is already occupied on ${next.day} at ${next.timeSlot}.`);
      }
      const completed = [];
      if (activeSession) {
        const writes = operations.map(({ original, next }) => {
          if (!original) return { insertOne: { document: next } };
          const filter = { _id: original._id, course: original.course, teacher: original.teacher, day: original.day, timeSlot: original.timeSlot };
          return next ? { replaceOne: { filter, replacement: next } } : { deleteOne: { filter } };
        });
        if (writes.length) {
          const result = await Timetable.bulkWrite(writes, { session: activeSession, ordered: true });
          const expected = operations.filter(op => op.original).length;
          if (result.matchedCount + result.deletedCount !== expected) fail('A slot changed while saving. Review the timetable and try again.', 409);
        }
        return operations;
      }
      try {
        for (const operation of operations) {
          const { original, next } = operation;
          const guard = original && { _id: original._id, course: original.course, teacher: original.teacher, day: original.day, timeSlot: original.timeSlot };
          if (!original) await Timetable.create([next], { session: activeSession });
          else {
            const result = next ? await Timetable.replaceOne(guard, next, { session: activeSession }) : await Timetable.deleteOne(guard, { session: activeSession });
            if ((next ? result.matchedCount : result.deletedCount) !== 1) fail('A slot changed while saving. Review the timetable and try again.', 409);
          }
          completed.push(operation);
        }
      } catch (error) {
        if (!activeSession) {
          try {
            for (const { original, next } of completed.reverse()) {
              if (!original) await Timetable.deleteOne({ _id: next._id });
              else if (!next) await Timetable.create(original);
              else await Timetable.replaceOne({ _id: next._id, course: next.course, teacher: next.teacher, day: next.day, timeSlot: next.timeSlot }, original);
            }
          } catch (rollbackError) { fail('A concurrent edit interrupted saving. Review the timetable before trying again.', 409); }
        }
        throw error;
      }
      return operations;
    };
    let savedOperations;
    try {
      await session.withTransaction(async () => { savedOperations = await applyChanges(session); });
    } catch (error) {
      if (error.code !== 20 && !/Transaction numbers are only allowed|replica set/i.test(error.message || '')) throw error;
      savedOperations = await applyChanges(null);
    }
    return res.json({
      success: true, message: 'All timetable changes saved.',
      slots: savedOperations.map(op => op.next).filter(Boolean),
      deletedIds: savedOperations.filter(op => !op.next).map(op => op.original._id)
    });
  } catch (error) {
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Could not save the timetable. Please try again.' });
  } finally {
    if (session) await session.endSession();
  }
};

exports.swapTimetableSlots = async (req, res) => {
  const session = await Timetable.startSession();
  try {
    const { firstIds, secondIds } = req.body;
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    const ids = [...(Array.isArray(firstIds) ? firstIds : []), ...(Array.isArray(secondIds) ? secondIds : [])];
    if (!Array.isArray(firstIds) || !firstIds.length || !Array.isArray(secondIds) || !secondIds.length ||
        ids.length > 12 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id))) {
      return res.status(400).json({ success: false, message: 'Select two different saved class blocks.' });
    }
    const performSwitch = async activeSession => {
      const courseIds = await Course.find({ createdByAdmin: tenantAdminId }).distinct('_id').session(activeSession);
      const filter = { course: { $in: courseIds }, institutionType: getInstitutionTypeFilter(normalizeInstitutionType(req.user.institutionType || 'institute')) };
      const pair = await Timetable.find({ ...filter, _id: { $in: ids } }).session(activeSession).lean();
      const byId = new Map(pair.map(slot => [String(slot._id), slot]));
      const first = firstIds.map(id => byId.get(id));
      const second = secondIds.map(id => byId.get(id));
      const fail = message => { const error = new Error(message); error.status = 400; throw error; };
      if ([...first, ...second].some(slot => !slot)) fail('One of the slots no longer exists. Reload the timetable.');
      const reference = first[0];
      if ([...first, ...second].some(slot => ['division', 'semester', 'branch', 'standard', 'pucYear', 'pucDept'].some(field => String(slot[field] ?? '') !== String(reference[field] ?? '')))) {
        fail('Switch slots within the same division and cohort.');
      }
      const validateBlock = block => {
        const sorted = [...block].sort((a, b) => (getTimetableSlotTimes(a)?.start || 0) - (getTimetableSlotTimes(b)?.start || 0));
        if (sorted.some((slot, index) => slot.day !== sorted[0].day || String(slot.course) !== String(sorted[0].course) ||
          String(slot.teacher) !== String(sorted[0].teacher) || (index > 0 && getTimetableSlotTimes(sorted[index - 1])?.end !== getTimetableSlotTimes(slot)?.start))) {
          fail('Each class block must be a consecutive continuation with the same teacher.');
        }
        return sorted.reduce((total, slot) => { const times = getTimetableSlotTimes(slot); return total + (times ? times.end - times.start : 0); }, 0);
      };
      validateBlock(first);
      validateBlock(second);
      const proposed = [
        ...first.map(slot => ({ ...slot, course: second[0].course, teacher: second[0].teacher })),
        ...second.map(slot => ({ ...slot, course: first[0].course, teacher: first[0].teacher }))
      ];
      const otherSlots = await Timetable.find({ ...filter, day: { $in: [first[0].day, second[0].day] }, _id: { $nin: ids } })
        .populate('course', '_id').session(activeSession).lean();
      for (let index = 0; index < proposed.length; index++) {
        const slot = proposed[index];
        const remaining = [...otherSlots, ...proposed.filter((_, otherIndex) => otherIndex !== index)];
        const teacherSlots = remaining.filter(item => item.day === slot.day && String(item.teacher) === String(slot.teacher));
        const violation = checkTeacherBreakViolation(slot.timeSlot, teacherSlots, 'The assigned teacher', { courseId: slot.course, division: slot.division });
        if (violation) fail(violation);
        const adjacent = getAdjacentContinuation(remaining.filter(item => item.day === slot.day), slot.course, slot.division, slot.timeSlot);
        if (adjacent && String(adjacent.teacher) !== String(slot.teacher)) fail('A continuation must keep the same teacher.');
      }
      if (activeSession) {
        await Timetable.bulkWrite(proposed.map(slot => ({ updateOne: { filter: { _id: slot._id }, update: { $set: { course: slot.course, teacher: slot.teacher } } } })), { session: activeSession });
      } else {
        // Standalone MongoDB does not support transactions. Guard each write against
        // concurrent edits and restore completed writes if a later write fails.
        const completed = [];
        try {
          for (const slot of proposed) {
            const original = byId.get(String(slot._id));
            const result = await Timetable.updateOne({ _id: slot._id, course: original.course, teacher: original.teacher, day: original.day, timeSlot: original.timeSlot },
              { $set: { course: slot.course, teacher: slot.teacher } });
            if (result.matchedCount !== 1) fail('A slot changed while switching. Reload the timetable and try again.');
            completed.push({ slot, original });
          }
        } catch (error) {
          for (const { slot, original } of completed.reverse()) {
            const restored = await Timetable.updateOne({ _id: slot._id, course: slot.course, teacher: slot.teacher },
              { $set: { course: original.course, teacher: original.teacher } });
            if (restored.matchedCount !== 1) {
              const conflict = new Error('A concurrent edit prevented restoring a slot. Review the timetable before saving.');
              conflict.status = 409;
              throw conflict;
            }
          }
          throw error;
        }
      }
    };
    try {
      await session.withTransaction(() => performSwitch(session));
    } catch (error) {
      if (error.code !== 20 && !/Transaction numbers are only allowed|replica set/i.test(error.message || '')) throw error;
      await performSwitch(null);
    }
    return res.json({ success: true, message: 'Timetable subjects switched.' });
  } catch (error) {
    const transactionUnavailable = error.code === 20 || /Transaction numbers are only allowed|replica set/i.test(error.message || '');
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : transactionUnavailable
      ? 'Switching requires MongoDB transaction support. Configure a replica set or use MongoDB Atlas.'
      : 'Could not switch slots. Please try again.' });
  } finally {
    await session.endSession();
  }
};

exports.deleteTimetableEntry = async (req, res) => {
  try {
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    const tenantCourseIds = await Course.find({ createdByAdmin: tenantAdminId }).distinct('_id');
    await Timetable.findOneAndDelete({
      _id: req.params.id,
      institutionType: getInstitutionTypeFilter(normalizeInstitutionType(req.user.institutionType || 'institute')),
      course: { $in: tenantCourseIds }
    });
    return res.json({ success: true, message: 'Timetable entry deleted.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════
//  ADVANCED SCHEDULING ALGORITHM (Constraint-Based)
//
//  Constraints enforced:
//  1. A teacher cannot teach 2 subjects in the same semester (1 subject per teacher per semester)
//  2. A teacher cannot be scheduled in 2 classes at the same time
//  3. A teacher must have ≥15 min break between consecutive classes on the same day
//  4. A division cannot have 2 subjects at the same time slot
//  5. Classroom double-booking prevention
//  6. Max 2 consecutive periods before a break for a teacher
//  7. Saturday has limited slots (no afternoon)
//  8. Generates independently for each requested division
// ═══════════════════════════════════════════════════════════════════

exports.autoGenerateTimetable = async (req, res) => {
  try {
    const {
      divisions, division, semester, branch, institutionType, standard,
      pucYear, pucDept, semesterId, classrooms
    } = req.body;

    // Accept either a single division or an array of divisions
    const targetDivs = divisions
      ? (Array.isArray(divisions) ? divisions.map(d => d.toUpperCase()) : [divisions.toUpperCase()])
      : [(division || 'A').toUpperCase()];

    const instType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    if (institutionType && normalizeInstitutionType(institutionType) !== instType) {
      return res.status(403).json({ success: false, message: 'Timetables are restricted to your institution.' });
    }

    const semDoc = semesterId
      ? await Semester.findOne({
          _id: semesterId,
          adminId: tenantAdminId,
          institutionType: getInstitutionTypeFilter(instType)
        }).populate('subjects.teacher')
      : null;
    if (semesterId && !semDoc) {
      return res.status(404).json({ success: false, message: 'Semester configuration not found for your institution.' });
    }

    const targetBranch = branch || semDoc?.branch || '';
    const targetStandard = standard || semDoc?.standard || '';
    const targetPucYear = pucYear || semDoc?.pucYear || '';
    const targetPucDept = pucDept || semDoc?.pucDept || '';
    const targetSem = Number(semester) || semDoc?.semesterNumber ||
      (instType === 'school' ? Math.max(1, Number(targetStandard.match(/^\d+/)?.[0]) || 1) :
        instType === 'pu_college' ? (targetPucYear === '2nd PUC' ? 2 : 1) : 5);

    if (semDoc && (
      (semDoc.branch && semDoc.branch !== targetBranch) ||
      (semDoc.standard && semDoc.standard !== targetStandard) ||
      (semDoc.pucYear && semDoc.pucYear !== targetPucYear) ||
      (semDoc.pucDept && semDoc.pucDept !== targetPucDept) ||
      (semDoc.semesterNumber && semDoc.semesterNumber !== targetSem)
    )) {
      return res.status(400).json({ success: false, message: 'The selected semester does not match the requested cohort.' });
    }

    // ── Load subjects for this semester ──────────────────────────────────────
    // Priority: use Semester document subjects if semesterId given, else fall back to Courses
    let subjectsWithTeachers = [];

    if (semDoc) {
      if (semDoc.subjects.length > 0) {
        const semesterWeeks = getSemesterWeeks(semDoc);
        for (const div of targetDivs) {
          const divisionSubjects = semDoc.subjects.filter(subject => {
            const identity = normalizeCourseIdentity(subject.code, subject.title);
            return String(subject.division || identity.division).toUpperCase() === div;
          });
          const sourceSubjects = divisionSubjects.length
            ? divisionSubjects
            : semDoc.subjects.filter(subject => {
                const identity = normalizeCourseIdentity(subject.code, subject.title);
                return !String(subject.division || identity.division).trim();
              });
          const uniqueSubjects = new Map();
          sourceSubjects.filter(subject => subject.teacher).forEach(subject => {
            const identity = normalizeCourseIdentity(subject.code, subject.title);
            if (uniqueSubjects.has(identity.code)) return;
            const semesterHours = Number(subject.semesterHours) || null;
            const weeklyHours = semesterHours
              ? semesterHours / semesterWeeks
              : Number(subject.weeklyHours) || 4;
            uniqueSubjects.set(identity.code, {
              subjectCode: identity.code,
              subjectTitle: identity.title,
              semesterHours,
              weeklyHours,
              division: div,
              dailyHourTargets: getDailyHourTargets(weeklyHours, uniqueSubjects.size),
              teacher: subject.teacher,
              courseId: null
            });
          });
          subjectsWithTeachers.push(...uniqueSubjects.values());
        }

        // Try to map to existing Course documents
        for (const sub of subjectsWithTeachers) {
          const course = await Course.findOne({
            code: sub.subjectCode,
            createdByAdmin: tenantAdminId,
            institutionType: getInstitutionTypeFilter(instType),
            branch: targetBranch,
            standard: targetStandard,
            pucYear: targetPucYear,
            pucDept: targetPucDept,
            semester: targetSem,
            section: sub.division
          });
          if (course) {
            course.code = sub.subjectCode;
            course.title = sub.subjectTitle;
            course.teacher = sub.teacher._id;
            course.semesterHours = sub.semesterHours;
            course.section = sub.division;
            await course.save();
            sub.courseId = course._id;
          }
          else {
            const newCourse = new Course({
              code: sub.subjectCode,
              title: sub.subjectTitle,
              department: targetBranch,
              branch: targetBranch,
              semester: targetSem,
              teacher: sub.teacher._id,
              semesterHours: sub.semesterHours,
              section: sub.division,
              institutionType: instType,
              standard: targetStandard,
              pucYear: targetPucYear,
              pucDept: targetPucDept,
              createdByAdmin: tenantAdminId,
              semesterRef: semDoc._id
            });
            await newCourse.save();
            sub.courseId = newCourse._id;
          }
        }
      }
    }

    // Fallback: load from Course model
    if (subjectsWithTeachers.length === 0) {
      const query = {
        semester: targetSem,
        institutionType: getInstitutionTypeFilter(instType),
        createdByAdmin: tenantAdminId,
        branch: targetBranch,
        standard: targetStandard,
        pucYear: targetPucYear,
        pucDept: targetPucDept
      };

      const courses = await Course.find(query).populate('teacher');
      for (const div of targetDivs) {
        const divisionCourses = courses.filter(course => {
          const identity = normalizeCourseIdentity(course.code, course.title);
          return String(course.section || identity.division).toUpperCase() === div;
        });
        const sourceCourses = divisionCourses.length ? divisionCourses : courses.filter(course => {
          const identity = normalizeCourseIdentity(course.code, course.title);
          return !String(course.section || identity.division).trim();
        });
        const uniqueSubjects = new Map();
        sourceCourses.filter(course => course.teacher).forEach(course => {
          const identity = normalizeCourseIdentity(course.code, course.title);
          if (uniqueSubjects.has(identity.code)) return;
          const semesterHours = Number(course.semesterHours) || null;
          const weeklyHours = semesterHours && semDoc
            ? semesterHours / getSemesterWeeks(semDoc)
            : 4;
          uniqueSubjects.set(identity.code, {
            subjectCode: identity.code,
            subjectTitle: identity.title,
            semesterHours,
            weeklyHours,
            division: div,
            dailyHourTargets: getDailyHourTargets(weeklyHours, uniqueSubjects.size),
            teacher: course.teacher,
            courseId: course._id
          });
        });
        subjectsWithTeachers.push(...uniqueSubjects.values());
      }
    }

    if (subjectsWithTeachers.length === 0) {
      return res.status(400).json({
        success: false,
        message: `No subjects with assigned teachers found for ${targetBranch} Semester ${targetSem}. Please add subjects and assign teachers first.`
      });
    }
    const divisionsWithoutAssignments = targetDivs.filter(div =>
      !subjectsWithTeachers.some(subject => subject.division === div)
    );
    if (divisionsWithoutAssignments.length) {
      return res.status(400).json({
        success: false,
        message: `Assign at least one subject teacher for Division(s) ${divisionsWithoutAssignments.join(', ')} before generating the timetable.`
      });
    }

    for (const subject of subjectsWithTeachers) {
      const teacher = subject.teacher;
      const teacherBranch = teacher.branch || teacher.department;
      if (teacher.createdByAdmin?.toString() !== tenantAdminId.toString() ||
          !isSameInstitution(teacher, req.user) ||
          ((instType === 'institute' || instType === 'diploma') && teacherBranch !== targetBranch) ||
          (instType === 'pu_college' &&
            (teacher.pucDept !== targetPucDept || (teacher.pucYear && teacher.pucYear !== targetPucYear)))) {
        return res.status(400).json({
          success: false,
          message: `Teacher assigned to ${subject.subjectCode} does not belong to the selected institution and department.`
        });
      }
    }

    // ── Time slots & days setup ───────────────────────────────────────────────
    const days = SCHEDULE_DAYS;
    const timeSlots = [
      { slot: '08:30 AM - 09:25 AM', start: parseTimeToMinutes('08:30 AM'), end: parseTimeToMinutes('09:25 AM') },
      { slot: '09:25 AM - 10:20 AM', start: parseTimeToMinutes('09:25 AM'), end: parseTimeToMinutes('10:20 AM') },
      { slot: '10:50 AM - 11:45 AM', start: parseTimeToMinutes('10:50 AM'), end: parseTimeToMinutes('11:45 AM') },
      { slot: '11:45 AM - 12:40 PM', start: parseTimeToMinutes('11:45 AM'), end: parseTimeToMinutes('12:40 PM') },
      { slot: '01:30 PM - 02:45 PM', start: parseTimeToMinutes('01:30 PM'), end: parseTimeToMinutes('02:45 PM') }
    ];

    const generatedSlots = [];
    const errors = [];
    const allTenantCourseIds = await Course.find({
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(instType)
    }).distinct('_id');

    const ownedCourseIds = await Course.find({
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(instType),
      branch: targetBranch,
      semester: targetSem,
      standard: targetStandard,
      pucYear: targetPucYear,
      pucDept: targetPucDept
    }).distinct('_id');

    // ── Delete existing timetable for all target divisions ────────────────────
    await Timetable.deleteMany({
      division: { $in: targetDivs },
      semester: targetSem,
      branch: targetBranch,
      standard: targetStandard,
      pucYear: targetPucYear,
      pucDept: targetPucDept,
      institutionType: getInstitutionTypeFilter(instType),
      course: { $in: ownedCourseIds }
    });

    // ── ALGORITHM: O(1)-Indexed Priority Constraint Scheduler ─────────────────
    const subjectWeekHours = {};
    const subjectDayHours = {};
    const subjectUsedSlots = new Map(); // `${code}:${div}` -> Set(slot)
    const divDaySlotFilled = new Set(); // `${div}:${day}:${slot}`
    const roomDaySlotUsed = new Set();  // `${room}:${day}:${slot}`
    const teacherDayIntervals = new Map(); // `${tid}:${day}` -> [{ start, end }]

    const addTeacherInterval = (tid, day, start, end) => {
      const key = `${tid}:${day}`;
      if (!teacherDayIntervals.has(key)) teacherDayIntervals.set(key, []);
      teacherDayIntervals.get(key).push({ start, end });
    };

    const isTeacherAvailable = (tid, day, slotStart, slotEnd) => {
      const duration = slotEnd - slotStart;
      if (duration > 120) return false;
      const intervals = teacherDayIntervals.get(`${tid}:${day}`);
      if (!intervals || intervals.length === 0) return true;
      const dailyMinutes = intervals.reduce((total, interval) => total + interval.end - interval.start, 0);
      if (dailyMinutes + duration > 120) return false;
      for (const iv of intervals) {
        if (slotStart < iv.end && slotEnd > iv.start) return false;
        const gapAfter = slotStart - iv.end;
        if (gapAfter >= 0 && gapAfter < 15) return false;
        const gapBefore = iv.start - slotEnd;
        if (gapBefore >= 0 && gapBefore < 15) return false;
      }
      return true;
    };

    // Classroom assignment per division
    const divClassrooms = {};
    const defaultRooms = ['Smart Lecture Hall LH-301', 'Smart Lecture Hall LH-302', 'Class Room: AS-11', 'Class Room: AS-12', 'Class Room: AS-13'];
    for (let i = 0; i < targetDivs.length; i++) {
      const div = targetDivs[i];
      divClassrooms[div] = (classrooms && classrooms[div]) || defaultRooms[i % defaultRooms.length];
    }

    // Pre-index already-scheduled slots for teachers across this institution
    const allTeacherIds = [...new Set(subjectsWithTeachers.map(s => s.teacher?._id?.toString()).filter(Boolean))];
    const allExistingTeacherSlots = await Timetable.find({
      course: { $in: allTenantCourseIds },
      institutionType: getInstitutionTypeFilter(instType),
      teacher: { $in: allTeacherIds },
      day: { $in: days }
    }).select('day timeSlot teacher startMinutes endMinutes').lean();

    for (const s of allExistingTeacherSlots) {
      const tid = s.teacher?.toString();
      if (!tid) continue;
      const parsed = (s.startMinutes && s.endMinutes)
        ? { start: s.startMinutes, end: s.endMinutes }
        : parseSlotTimes(s.timeSlot);
      if (parsed) addTeacherInterval(tid, s.day, parsed.start, parsed.end);
    }

    const placeCandidate = (div, day, slotObj, candidate, coordinator, classroom) => {
      const { slot, start: slotStart, end: slotEnd } = slotObj;
      const slotHours = Math.max(1, Math.round((slotEnd - slotStart) / 60));
      const tid = candidate.teacher._id.toString();
      const subjectDivisionKey = `${candidate.subjectCode}:${div}`;
      const subjectDayKey = `${subjectDivisionKey}:${day}`;

      const newSlot = {
        day, timeSlot: slot,
        course: candidate.courseId,
        teacher: candidate.teacher._id,
        division: div,
        classroom,
        semester: targetSem,
        branch: targetBranch,
        startMinutes: slotStart,
        endMinutes: slotEnd,
        institutionType: instType,
        standard: targetStandard,
        pucYear: targetPucYear,
        pucDept: targetPucDept,
        classCoordinator: coordinator,
        semesterRef: semDoc?._id || null
      };

      generatedSlots.push(newSlot);
      addTeacherInterval(tid, day, slotStart, slotEnd);
      divDaySlotFilled.add(`${div}:${day}:${slot}`);
      roomDaySlotUsed.add(`${classroom}:${day}:${slot}`);
      if (!subjectUsedSlots.has(subjectDivisionKey)) subjectUsedSlots.set(subjectDivisionKey, new Set());
      subjectUsedSlots.get(subjectDivisionKey).add(slot);
      subjectWeekHours[subjectDivisionKey] = (subjectWeekHours[subjectDivisionKey] || 0) + slotHours;
      subjectDayHours[subjectDayKey] = (subjectDayHours[subjectDayKey] || 0) + slotHours;
    };

    const getCoordinator = (div) => (
      div === 'A' ? 'Prof. Pavan K.K'
        : div === 'B' ? 'Dr. A.A. Quazi'
          : div === 'C' ? 'Prof. Nandini C.V'
            : 'Class Coordinator'
    );

    // Pass 1: Respect daily targets & avoid same-day / same-period-row repeats, prioritizing most-remaining hours
    for (const div of targetDivs) {
      const divisionSubjects = subjectsWithTeachers.filter(subject => subject.division === div);
      const coordinator = getCoordinator(div);
      const classroom = divClassrooms[div];

      for (let dayIdx = 0; dayIdx < days.length; dayIdx++) {
        const day = days[dayIdx];
        const slotsForDay = day === 'Saturday' ? timeSlots.slice(0, 3) : timeSlots;

        for (const slotObj of slotsForDay) {
          const { slot, start: slotStart, end: slotEnd } = slotObj;
          if (divDaySlotFilled.has(`${div}:${day}:${slot}`)) continue;
          if (roomDaySlotUsed.has(`${classroom}:${day}:${slot}`)) continue;
          const slotHours = Math.max(1, Math.round((slotEnd - slotStart) / 60));

          const ranked = divisionSubjects
            .map(candidate => {
              const subjectDivisionKey = `${candidate.subjectCode}:${div}`;
              const subjectDayKey = `${subjectDivisionKey}:${day}`;
              const weeklyTarget = Math.round(candidate.weeklyHours);
              const currentWeek = subjectWeekHours[subjectDivisionKey] || 0;
              const remaining = weeklyTarget - currentWeek;
              if (remaining <= 0) return null;

              const dailyTarget = candidate.dailyHourTargets[dayIdx];
              const currentDay = subjectDayHours[subjectDayKey] || 0;
              if (dailyTarget <= 0 || currentDay + slotHours > dailyTarget) return null;

              const tid = candidate.teacher._id.toString();
              if (!isTeacherAvailable(tid, day, slotStart, slotEnd)) return null;

              const usedSameRow = subjectUsedSlots.get(subjectDivisionKey)?.has(slot) ? 1 : 0;
              const usedToday = currentDay > 0 ? 1 : 0;
              const score = (usedToday * 100) + (usedSameRow * 25) - remaining;
              return { candidate, score };
            })
            .filter(Boolean)
            .sort((a, b) => a.score - b.score);

          if (ranked.length > 0) {
            placeCandidate(div, day, slotObj, ranked[0].candidate, coordinator, classroom);
          }
        }
      }
    }

    // Pass 2: Fill any remaining weekly hours into empty cells while keeping hard teacher/room/division constraints
    for (const div of targetDivs) {
      const divisionSubjects = subjectsWithTeachers.filter(subject => subject.division === div);
      const coordinator = getCoordinator(div);
      const classroom = divClassrooms[div];

      for (const day of days) {
        const slotsForDay = day === 'Saturday' ? timeSlots.slice(0, 3) : timeSlots;
        for (const slotObj of slotsForDay) {
          const { slot, start: slotStart, end: slotEnd } = slotObj;
          if (divDaySlotFilled.has(`${div}:${day}:${slot}`)) continue;
          if (roomDaySlotUsed.has(`${classroom}:${day}:${slot}`)) continue;
          const slotHours = Math.max(1, Math.round((slotEnd - slotStart) / 60));

          const ranked = divisionSubjects
            .map(candidate => {
              const subjectDivisionKey = `${candidate.subjectCode}:${div}`;
              const subjectDayKey = `${subjectDivisionKey}:${day}`;
              const weeklyTarget = Math.round(candidate.weeklyHours);
              const currentWeek = subjectWeekHours[subjectDivisionKey] || 0;
              const remaining = weeklyTarget - currentWeek;
              if (remaining <= 0) return null;

              const tid = candidate.teacher._id.toString();
              if (!isTeacherAvailable(tid, day, slotStart, slotEnd)) return null;

              const currentDay = subjectDayHours[subjectDayKey] || 0;
              const usedSameRow = subjectUsedSlots.get(subjectDivisionKey)?.has(slot) ? 1 : 0;
              const score = ((currentDay + slotHours > 1) ? 100 : 0) + (usedSameRow * 25) - remaining;
              return { candidate, score };
            })
            .filter(Boolean)
            .sort((a, b) => a.score - b.score);

          if (ranked.length > 0) {
            placeCandidate(div, day, slotObj, ranked[0].candidate, coordinator, classroom);
          }
        }
      }
    }

    // Pass 3: Fill any remaining empty lecture slots across all subjects (balanced fewest-first)
    // so the timetable has no unnecessary empty gaps and every subject is represented.
    for (const div of targetDivs) {
      const divisionSubjects = subjectsWithTeachers.filter(subject => subject.division === div);
      const coordinator = getCoordinator(div);
      const classroom = divClassrooms[div];

      for (const day of days) {
        const slotsForDay = day === 'Saturday' ? timeSlots.slice(0, 3) : timeSlots;
        for (const slotObj of slotsForDay) {
          const { slot, start: slotStart, end: slotEnd } = slotObj;
          if (divDaySlotFilled.has(`${div}:${day}:${slot}`)) continue;
          if (roomDaySlotUsed.has(`${classroom}:${day}:${slot}`)) continue;

          const ranked = divisionSubjects
            .map(candidate => {
              const subjectDivisionKey = `${candidate.subjectCode}:${div}`;
              const subjectDayKey = `${subjectDivisionKey}:${day}`;
              const tid = candidate.teacher._id.toString();
              if (!isTeacherAvailable(tid, day, slotStart, slotEnd)) return null;

              const totalPlaced = subjectWeekHours[subjectDivisionKey] || 0;
              const currentDay = subjectDayHours[subjectDayKey] || 0;
              const usedSameRow = subjectUsedSlots.get(subjectDivisionKey)?.has(slot) ? 1 : 0;
              const score = (currentDay * 100) + (usedSameRow * 25) + totalPlaced;
              return { candidate, score };
            })
            .filter(Boolean)
            .sort((a, b) => a.score - b.score);

          if (ranked.length > 0) {
            placeCandidate(div, day, slotObj, ranked[0].candidate, coordinator, classroom);
          }
        }
      }
    }

    for (const div of targetDivs) {
      for (const subject of subjectsWithTeachers.filter(item => item.division === div)) {
        const subjectDivisionKey = `${subject.subjectCode}:${div}`;
        const targetHours = Math.round(subject.weeklyHours);
        const scheduledHours = subjectWeekHours[subjectDivisionKey] || 0;
        if (scheduledHours < targetHours) {
          errors.push(`Division ${div}: ${subject.subjectTitle} scheduled for ${scheduledHours} of ${targetHours} weekly hours.`);
        }
      }
    }

    // ── Bulk insert ───────────────────────────────────────────────────────────
    if (generatedSlots.length > 0) {
      await Timetable.insertMany(generatedSlots);
    }

    const filter = {
      semester: targetSem,
      branch: targetBranch,
      standard: targetStandard,
      pucYear: targetPucYear,
      pucDept: targetPucDept,
      institutionType: getInstitutionTypeFilter(instType),
      division: { $in: targetDivs },
      course: { $in: ownedCourseIds }
    };
    const generated = await Timetable.find(filter)
      .populate('course', 'code title department branch')
      .populate('teacher', 'name teacherId email');

    return res.json({
      success: true,
      message: `Timetable generated for Division(s) ${targetDivs.join(', ')} — ${targetBranch} Sem ${targetSem}. Total ${generatedSlots.length} slots created with 0 teacher/room conflicts.`,
      slots: generated,
      warnings: errors
    });
  } catch (error) {
    console.error('Timetable generation error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════
//  DIVISION ALLOCATION
// ═══════════════════════════════════════════════════════════════════

exports.allocateDivisions = async (req, res) => {
  try {
    const {
      mode, semester, standard, branch, pucYear, pucDept,
      divisionsList, allocations
    } = req.body;
    if (mode === 'auto') {
      // Scope to the admin's own institution type
      const adminUser = await User.findById(req.user._id);
      const instType = normalizeInstitutionType(adminUser?.institutionType || 'institute');
      const typeFilter = getInstitutionTypeFilter(instType);

      const tenantAdminId = getTenantAdminId(req.user);
      if (!tenantAdminId) {
        return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
      }
      const query = {
        role: 'student',
        institutionType: typeFilter,
        createdByAdmin: tenantAdminId
      };
      if (semester) query.semester = Number(semester);
      if (standard) query.standard = standard;
      if (branch)   query.branch = branch;
      if (pucYear) query.pucYear = pucYear;
      if (pucDept) query.pucDept = pucDept;

      const targetStudents = await User.find(query).sort({ usn: 1, name: 1 });
      if (targetStudents.length === 0) {
        return res.status(400).json({ success: false, message: 'No students found for the selected criteria.' });
      }

      const divs = Array.isArray(divisionsList)
        ? [...new Set(divisionsList.map(d => String(d).trim().toUpperCase()).filter(Boolean))]
        : [];
      if (divs.length === 0) {
        return res.status(400).json({ success: false, message: 'Select at least one division before allocating students.' });
      }

      const divisionSummary = {};
      const updates = targetStudents.map((student, index) => {
        const assignedDiv = divs[index % divs.length];
        divisionSummary[assignedDiv] = (divisionSummary[assignedDiv] || 0) + 1;
        return {
          updateOne: {
            filter: { _id: student._id, createdByAdmin: tenantAdminId, role: 'student' },
            update: { $set: { division: assignedDiv, section: assignedDiv, divisionAllocated: true } }
          }
        };
      });
      await User.bulkWrite(updates, { ordered: true });

      const summaryText = Object.entries(divisionSummary).map(([d, c]) => `Div ${d}: ${c}`).join(', ');
      return res.json({
        success: true,
        message: `Auto-allocated ${targetStudents.length} students: ${summaryText}.`,
        summary: divisionSummary
      });
    } else {
      if (!allocations || !Array.isArray(allocations))
        return res.status(400).json({ success: false, message: 'Allocations array required for manual mode.' });
      const updates = allocations.filter(item => item.studentId && item.division).map(item => ({
        updateOne: {
          filter: {
            _id: item.studentId, role: 'student',
            institutionType: getInstitutionTypeFilter(normalizeInstitutionType(req.user.institutionType || 'institute')),
            createdByAdmin: getTenantAdminId(req.user)
          },
          update: { $set: { division: item.division.toUpperCase(), section: item.division.toUpperCase(), divisionAllocated: true } }
        }
      }));
      const result = updates.length ? await User.bulkWrite(updates, { ordered: true }) : { matchedCount: 0 };
      return res.json({ success: true, updatedCount: result.matchedCount, message: `Updated divisions for ${result.matchedCount} students.` });
    }
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════
//  TEACHER & COURSE MANAGEMENT
// ═══════════════════════════════════════════════════════════════════

exports.assignTeacherToCourse = async (req, res) => {
  try {
    const { courseId, teacherId } = req.body;
    if (!courseId || !teacherId)
      return res.status(400).json({ success: false, message: 'courseId and teacherId are required.' });

    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    const targetCourse = await Course.findOne({ _id: courseId, createdByAdmin: tenantAdminId });
    if (!targetCourse) return res.status(404).json({ success: false, message: 'Course not found or access denied.' });

    const adminType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const teacher = await User.findOne({
      _id: teacherId,
      role: 'teacher',
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(adminType)
    });
    if (!teacher) {
      return res.status(400).json({ success: false, message: 'Choose a teacher from your institution.' });
    }
    if (((adminType === 'institute' || adminType === 'diploma') &&
          (teacher.branch || teacher.department) !== (targetCourse.branch || targetCourse.department)) ||
        (adminType === 'pu_college' &&
          (teacher.pucDept !== targetCourse.pucDept ||
            (teacher.pucYear && teacher.pucYear !== targetCourse.pucYear)))) {
      return res.status(400).json({ success: false, message: 'The teacher must belong to the course department.' });
    }

    const identity = normalizeCourseIdentity(targetCourse.code, targetCourse.title);
    const sectionedTitle = String(targetCourse.title || '').match(/^(.*?)(?:\s*-\s*|\s+)Section\s+([A-F])$/i);
    const targetDivision = String(targetCourse.section || sectionedTitle?.[2] || '').toUpperCase();
    const relatedCourseIds = [targetCourse._id];

    // Validate that the assigned teacher does not collide with existing scheduled timetable slots
    const existingCourseSlots = await Timetable.find({
      course: { $in: relatedCourseIds },
      institutionType: getInstitutionTypeFilter(adminType)
    });
    for (const slot of existingCourseSlots) {
      const slotTimes = parseSlotTimes(slot.timeSlot);
      const teacherSlotsOnDay = await Timetable.find({
        _id: { $nin: existingCourseSlots.map(s => s._id) },
        day: slot.day,
        teacher: teacherId,
        institutionType: getInstitutionTypeFilter(adminType)
      }).populate('course', 'code title');

      const collision = teacherSlotsOnDay.find(ts => {
        if (ts.timeSlot === slot.timeSlot) return true;
        if (slotTimes) {
          const tsTimes = parseSlotTimes(ts.timeSlot);
          if (tsTimes) return slotTimes.start < tsTimes.end && slotTimes.end > tsTimes.start;
        }
        return false;
      });

      if (collision) {
        const teacherObj = await User.findById(teacherId).select('name');
        return res.status(400).json({
          success: false,
          message: `Cannot assign teacher: "${teacherObj?.name || 'This teacher'}" already has a class in Division ${collision.division || 'A'} (${collision.course?.code || 'Class'}) on ${slot.day} at ${collision.timeSlot}. A teacher cannot be assigned to two classes at the same time.`
        });
      }
    }

    await Course.updateOne({ _id: targetCourse._id, createdByAdmin: tenantAdminId }, {
      $set: { teacher: teacherId, code: identity.code, title: identity.title, section: targetDivision }
    });
    if (targetCourse.semesterRef) {
      const semesterConfig = await Semester.findOne({ _id: targetCourse.semesterRef, adminId: tenantAdminId });
      if (semesterConfig) {
        const subject = semesterConfig.subjects.find(item =>
          normalizeCourseIdentity(item.code, item.title).code === identity.code &&
          String(item.division || normalizeCourseIdentity(item.code, item.title).division).toUpperCase() === targetDivision
        );
        if (subject) {
          subject.teacher = teacherId;
          semesterConfig.assignmentRevision = (semesterConfig.assignmentRevision || 0) + 1;
          semesterConfig.syncedAssignmentRevision = -1;
        }
        await semesterConfig.save();
      }
    }
    const updated = await Course.findById(courseId)
      .populate('teacher', 'name teacherId email');
    await Timetable.updateMany({
      course: { $in: relatedCourseIds },
      institutionType: getInstitutionTypeFilter(adminType)
    }, { $set: { teacher: teacherId } });
    return res.json({
      success: true,
      message: `Assigned ${updated.teacher?.name} to ${identity.code}${targetDivision ? ` for Division ${targetDivision}` : ''}.`,
      course: updated
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.getUsers = async (req, res) => {
  try {
    // Always scope to logged-in admin's institution type — never mix types
    const adminInstType = req.user.institutionType || 'institute';
    const typeFilter = adminInstType === 'institute' || adminInstType === 'college'
      ? { $in: ['institute', 'college'] }
      : adminInstType;

    const { role, semester, standard, branch, division, pucYear, pucDept, search } = req.query;
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    const filter = { institutionType: typeFilter, createdByAdmin: tenantAdminId };
    if (role) filter.role = role;
    if (role === 'admin') {
      filter.$or = [{ createdByAdmin: tenantAdminId }, { _id: tenantAdminId }];
    }
    if (semester) filter.semester = Number(semester);
    if (standard) filter.standard = standard;
    if (branch) filter.branch = branch;
    if (division) filter.division = division.toUpperCase();
    if (pucYear) filter.pucYear = pucYear;
    if (pucDept) filter.pucDept = pucDept;

    if (search?.trim()) {
      const escapedSearch = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(escapedSearch, 'i');
      filter.$and = [{
        $or: [
        { name: searchRegex },
        { email: searchRegex },
        { usn: searchRegex },
        { teacherId: searchRegex },
        { adminId: searchRegex }
        ]
      }];
    }

    const projection = 'name email role adminId teacherId usn branch department semester standard pucYear pucDept section division faceRegistered profileAngles isActive createdAt';
    const directoryUser = user => {
      const angles = ['front', 'left', 'right', 'top', 'bottom'];
      const uploaded = angles.filter(angle => Boolean(user.profileAngles?.[angle]));
      const { profileAngles, ...safe } = user;
      return { ...safe, photoAngleStatus: { uploaded, count: uploaded.length, complete: uploaded.length === angles.length } };
    };
    const paginated = req.query.page !== undefined || req.query.limit !== undefined;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const query = User.find(filter).select(projection).sort({ usn: 1, name: 1, createdAt: -1, _id: 1 }).lean();
    if (role === 'student') query.collation({ locale: 'en', numericOrdering: true, strength: 2 });

    if (paginated) {
      const [users, total] = await Promise.all([
        query.skip((page - 1) * limit).limit(limit),
        User.countDocuments(filter)
      ]);
      return res.json({
        success: true,
        users: users.map(directoryUser),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
      });
    }

    const users = await query;
    return res.json({ success: true, users: users.map(directoryUser) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.toggleUserStatus = async (req, res) => {
  try {
    const adminType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    const user = await User.findOne({
      _id: req.params.userId,
      institutionType: getInstitutionTypeFilter(adminType),
      createdByAdmin: tenantAdminId,
      role: { $in: ['student', 'teacher'] }
    });
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });
    user.isActive = !user.isActive;
    await user.save();
    return res.json({ success: true, message: `${user.name} is now ${user.isActive ? 'Active' : 'Deactivated'}.`, user: user.toSafeObject() });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.createCourse = async (req, res) => {
  try {
    const adminUser = await User.findById(req.user._id);
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    const { code, title, department, branch, semester, teacherId, section,
            standard, pucYear, pucDept } = req.body;
    if (!code || !title) return res.status(400).json({ success: false, message: 'Code and title are required.' });
    const identity = normalizeCourseIdentity(code, title);
    if (!identity.code || !identity.title) {
      return res.status(400).json({ success: false, message: 'Course code and title must remain non-empty after removing any division suffix.' });
    }

    const instType = adminUser?.institutionType || 'institute';
    const targetBranch = instType === 'school' || instType === 'pu_college'
      ? ''
      : branch || department || '';
    const targetSemester = Number(semester) || 6;
    const existingCourses = await Course.find({
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(instType),
      branch: targetBranch,
      semester: targetSemester,
      standard: standard || '',
      pucYear: pucYear || '',
      pucDept: pucDept || '',
      section: String(section || '').toUpperCase()
    }).select('code title');
    const existing = existingCourses.find(course => {
      const currentIdentity = normalizeCourseIdentity(course.code, course.title);
      return currentIdentity.code === identity.code && currentIdentity.title.toLowerCase() === identity.title.toLowerCase();
    });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `This semester already has the course "${identity.title}" with code ${identity.code}.`
      });
    }

    let targetTeacher = null;
    if (teacherId) {
      targetTeacher = await User.findOne({
        _id: teacherId,
        role: 'teacher',
        createdByAdmin: tenantAdminId,
        institutionType: getInstitutionTypeFilter(instType)
      });
      if (!targetTeacher) {
        return res.status(400).json({ success: false, message: 'Choose a teacher from your institution.' });
      }
      if (((instType === 'institute' || instType === 'diploma') &&
            (targetTeacher.branch || targetTeacher.department) !== targetBranch) ||
          (instType === 'pu_college' && targetTeacher.pucDept !== pucDept)) {
        return res.status(400).json({ success: false, message: 'The teacher must belong to the course department.' });
      }
      const conflict = await Course.findOne({
        teacher: teacherId, semester: targetSemester,
        branch: targetBranch,
        standard: standard || '',
        pucYear: pucYear || '',
        pucDept: pucDept || '',
        section: String(section || '').toUpperCase(),
        institutionType: getInstitutionTypeFilter(instType),
        createdByAdmin: tenantAdminId
      });
      if (conflict) {
        const teacher = await User.findById(teacherId).select('name');
        return res.status(400).json({
          success: false,
          message: `${teacher?.name} is already assigned to "${conflict.code}" in Semester ${targetSemester}.`
        });
      }
    }

    const newCourse = new Course({
      code: identity.code,
      title: identity.title,
      department: instType === 'school' ? '' : instType === 'pu_college' ? pucDept || '' : targetBranch,
      branch: targetBranch,
      semester: targetSemester,
      section: String(section || '').toUpperCase(),
      teacher: targetTeacher?._id || null,
      institutionType: instType,
      standard: standard || '',
      pucYear: pucYear || '',
      pucDept: pucDept || '',
      createdByAdmin: tenantAdminId
    });
    await newCourse.save();
    return res.status(201).json({ success: true, message: 'Course created.', course: newCourse });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.getCourses = async (req, res) => {
  try {
    // Only return courses created by THIS admin — no cross-institution leakage
    const { branch, semester, standard, pucYear, pucDept, section } = req.query;
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) return res.status(403).json({ success: false, message: 'Institution ownership is required.' });

    const setupScope = {
      ...(branch ? { branch } : {}),
      ...(semester ? { semesterNumber: Number(semester) } : {}),
      ...(standard ? { standard } : {}),
      ...(pucYear ? { pucYear } : {}),
      ...(pucDept ? { pucDept } : {})
    };
    await syncSetupTeachers(tenantAdminId, normalizeInstitutionType(req.user.institutionType), setupScope);

    const filter = { createdByAdmin: tenantAdminId };
    if (branch) filter.branch = branch;
    if (semester) filter.semester = Number(semester);
    if (standard) filter.standard = standard;
    if (pucYear) filter.pucYear = pucYear;
    if (pucDept) filter.pucDept = pucDept;
    if (section) filter.section = String(section).toUpperCase();

    const rawCourses = await Course.find(filter)
      .select('-enrolledStudents')
      .populate('teacher', 'name teacherId email')
      .lean();
    return res.json({ success: true, courses: dedupCourses(rawCourses) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET Teacher's Timetable (for teacher dashboard) ─────────────────────────
exports.getTeacherTimetable = async (req, res) => {
  try {
    const teacherId = req.params.teacherId || req.user._id;
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    if (req.user.role === 'teacher' && teacherId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'You can only view your own timetable.' });
    }

    const teacher = req.user.role === 'teacher'
      ? req.user
      : await User.findOne({
          _id: teacherId,
          role: 'teacher',
          createdByAdmin: tenantAdminId,
          institutionType: getInstitutionTypeFilter(actorType)
        }).select('name teacherId branch department pucDept standard').lean();
    if (!teacher) return res.status(404).json({ success: false, message: 'Teacher not found in your institution.' });

    const includeDepartment = req.query.includeDepartment === 'true';
    const setupScope = ['institute', 'diploma'].includes(actorType)
      ? { branch: teacher.branch || teacher.department }
      : actorType === 'pu_college' ? { pucDept: teacher.pucDept || teacher.department }
      : teacher.standard ? { standard: teacher.standard } : {};

    const courseScope = { createdByAdmin: tenantAdminId, institutionType: getInstitutionTypeFilter(actorType) };
    const departmentScope = actorType === 'institute' || actorType === 'diploma'
      ? { branch: teacher.branch || teacher.department }
      : actorType === 'pu_college' ? { pucDept: teacher.pucDept || teacher.department }
      : teacher.standard ? { standard: teacher.standard } : {};
    const [courses, pendingSetup] = await Promise.all([Course.find({
      ...courseScope, ...(includeDepartment
        ? { $or: [{ teacher: teacherId }, departmentScope] }
        : { teacher: teacherId })
    }).select(TIMETABLE_COURSE_FIELDS).lean(),
      hasPendingTimetableSetup(tenantAdminId, actorType, setupScope)]);
    if (courses.length && !pendingSetup) {
      const assignedIds = new Set(courses.filter(c => String(c.teacher) === String(teacherId)).map(c => String(c._id)));
      const departmentIds = new Set(includeDepartment ? courses.filter(c =>
        Object.entries(departmentScope).every(([key, value]) => c[key] === value)
      ).map(c => String(c._id)) : []);
      const slots = await Timetable.find({
        institutionType: getInstitutionTypeFilter(actorType),
        $or: [
          { teacher: teacherId, course: { $in: [...assignedIds] } },
          ...(includeDepartment ? [{ course: { $in: [...departmentIds] } }] : [])
        ]
      }).sort({ semester: 1, standard: 1, pucYear: 1, division: 1, day: 1, startMinutes: 1 }).lean();
      if (!pendingSetup) {
        const hydrated = await hydrateTimetableSlots(slots, courses, [teacher]);
        return res.json({
          success: true,
          slots: hydrated.filter(s => String(s.teacher?._id) === String(teacherId) && assignedIds.has(String(s.course?._id))),
          departmentSlots: includeDepartment ? hydrated.filter(s => departmentIds.has(String(s.course?._id))) : []
        });
      }
    }
    // Repair legacy setup only when there is no assigned timetable to display.
    await syncSetupTeachers(tenantAdminId, actorType, setupScope);
    const assignedCourseIds = await Course.find({ teacher: teacherId, createdByAdmin: tenantAdminId }).distinct('_id');

    const slotsPromise = Timetable.find({
      teacher: teacherId,
      course: { $in: assignedCourseIds },
      institutionType: getInstitutionTypeFilter(actorType)
    })
      .populate('course', 'code title department branch semester standard pucYear pucDept')
      .populate('teacher', 'name teacherId')
      .sort({ semester: 1, standard: 1, pucYear: 1, division: 1, day: 1, startMinutes: 1 })
      .lean();

    let departmentSlotsPromise = Promise.resolve([]);
    if (includeDepartment) {
      const departmentCourseFilter = {
        createdByAdmin: tenantAdminId,
        institutionType: getInstitutionTypeFilter(actorType)
      };
      if (actorType === 'institute' || actorType === 'diploma') {
        departmentCourseFilter.branch = teacher.branch || teacher.department;
      } else if (actorType === 'pu_college') {
        departmentCourseFilter.pucDept = teacher.pucDept || teacher.department;
      } else if (teacher.standard) {
        departmentCourseFilter.standard = teacher.standard;
      }
      departmentSlotsPromise = Course.find(departmentCourseFilter)
        .distinct('_id')
        .then(departmentCourseIds =>
          Timetable.find({
            course: { $in: departmentCourseIds },
            institutionType: getInstitutionTypeFilter(actorType)
          })
            .populate('course', 'code title department branch semester standard pucYear pucDept')
            .populate('teacher', 'name teacherId')
            .sort({ semester: 1, standard: 1, pucYear: 1, division: 1, day: 1, startMinutes: 1 })
            .lean()
        );
    }

    const [slots, departmentSlots] = await Promise.all([slotsPromise, departmentSlotsPromise]);
    return res.json({ success: true, slots, departmentSlots });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ─── GET Current active slot for a teacher (for attendance locking) ──────────
exports.getTeacherActiveSlot = async (req, res) => {
  try {
    const teacherId = req.params.teacherId || req.user._id;
    const actorType = normalizeInstitutionType(req.user.institutionType || 'institute');
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    if (req.user.role === 'teacher' && teacherId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'You can only view your own timetable.' });
    }
    const teacher = req.user.role === 'teacher' ? req.user : await User.findOne({
      _id: teacherId,
      role: 'teacher',
      createdByAdmin: tenantAdminId,
      institutionType: getInstitutionTypeFilter(actorType)
    });
    if (!teacher) return res.status(404).json({ success: false, message: 'Teacher not found in your institution.' });

    const { todayName, nowMinutes } = getCurrentISTDayAndMinutes();
    const courseIds = await Course.find({ teacher: teacherId, createdByAdmin: tenantAdminId }).distinct('_id');

    const todaySlots = await Timetable.find({
      teacher: teacherId,
      course: { $in: courseIds },
      day: todayName,
      institutionType: getInstitutionTypeFilter(actorType)
    })
      .populate('course', 'code title department branch semester')
      .sort({ startMinutes: 1 });

    let activeSlot = null;
    let upcomingSlot = null;

    for (const slot of todaySlots) {
      const times = getTimetableSlotTimes(slot);
      if (!times) continue;
      const { start, end } = times;
      const graceEnd = end + 30; // 30 min grace period for attendance

      if (nowMinutes >= start && nowMinutes <= graceEnd) {
        activeSlot = slot;
        break;
      }
      if (nowMinutes < start && !upcomingSlot) {
        upcomingSlot = slot;
      }
    }

    return res.json({ success: true, activeSlot, upcomingSlot, todaySlots });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ═══════════════════════════════════════════════════════════════════
//  SEED DEMO DATA
// ═══════════════════════════════════════════════════════════════════

// ── helper: random Indian name ───────────────────────────────────────────────
// ─── FACULTY LOCATION TRACKER ────────────────────────────────────────────────
// Returns real-time location of every teacher:
//   • "In Class"  – if they have a timetable slot matching today + current time
//   • "In Cabin"  – if no active slot right now
exports.getFacultyTracker = async (req, res) => {
  try {
    const adminInstType = req.user.institutionType || 'institute';
    const tenantAdminId = getTenantAdminId(req.user);
    if (!tenantAdminId) {
      return res.status(403).json({ success: false, message: 'Institution ownership is required.' });
    }
    const typeFilter = getInstitutionTypeFilter(adminInstType);
    const courseIds = await Course.find({ createdByAdmin: tenantAdminId }).distinct('_id');

    const { todayName, nowMinutes: nowMin, timeLabel } = getCurrentISTDayAndMinutes();

    // Only teachers of this admin's institution type
    const teachers = await User.find({
      role: 'teacher',
      isActive: true,
      institutionType: typeFilter,
      createdByAdmin: tenantAdminId
    })
      .select('name teacherId email department branch profileImage')
      .sort({ department: 1, name: 1 });

    // Today's timetable slots scoped to this institution type
    const todaySlots = await Timetable.find({
      day: todayName,
      institutionType: typeFilter,
      course: { $in: courseIds }
    })
      .populate('course', 'code title semester branch')
      .populate('teacher', '_id');

    const heartbeatCutoff = new Date(Date.now() - 2 * 60 * 1000);
    const liveClasses = await OnlineClass.find({
      teacher: { $in: teachers.map(t => t._id) },
      status: 'live',
      $or: [{ lastTeacherHeartbeatAt: { $gte: heartbeatCutoff } },
        { lastTeacherHeartbeatAt: null, startedAt: { $gte: heartbeatCutoff } }]
    }).select('teacher courseCode courseTitle title semester branch department division startedAt')
      .sort({ startedAt: -1 }).lean();
    const liveByTeacher = new Map();
    for (const session of liveClasses) {
      const key = String(session.teacher);
      if (!liveByTeacher.has(key)) liveByTeacher.set(key, session);
    }

    const result = teachers.map(t => {
      const tid = t._id.toString();
      const online = liveByTeacher.get(tid);
      const activeSlot = todaySlots.find(s => {
        const assignedTeacherId = s.teacher?._id || s.teacher;
        if (!assignedTeacherId || assignedTeacherId.toString() !== tid) return false;
        const times = getTimetableSlotTimes(s);
        if (!times) return false;
        const { start, end } = times;
        return nowMin >= start && nowMin <= end;
      });

      const todaySchedule = todaySlots
        .filter(s => {
          const assignedTeacherId = s.teacher?._id || s.teacher;
          return assignedTeacherId && assignedTeacherId.toString() === tid;
        })
        .map(s => {
          const times = getTimetableSlotTimes(s);
          return {
            timeSlot: s.timeSlot,
            subject: s.course?.code + ' — ' + s.course?.title,
            semester: s.course?.semester,
            branch: s.branch || s.course?.branch,
            division: s.division,
            classroom: s.classroom,
            startMinutes: times?.start ?? null,
            endMinutes: times?.end ?? null,
            isActive: Boolean(times && nowMin >= times.start && nowMin <= times.end)
          };
        })
        .sort((a, b) => (a.startMinutes || 0) - (b.startMinutes || 0));

      return {
        _id: t._id, name: t.name, teacherId: t.teacherId, email: t.email,
        department: t.department || t.branch, profileImage: t.profileImage,
        status: online ? 'online_class' : activeSlot ? 'in_class' : 'in_cabin',
        statusLabel: online ? 'Teaching online' : activeSlot ? 'In Class' : 'In Cabin',
        activeClass: online ? {
          subject: [online.courseCode, online.courseTitle || online.title].filter(Boolean).join(' — '),
          semester: online.semester, branch: online.branch || online.department,
          division: online.division, classroom: 'Online', timeSlot: 'Online class in progress'
        } : activeSlot ? {
          timeSlot: activeSlot.timeSlot,
          subject: activeSlot.course?.code + ' — ' + activeSlot.course?.title,
          semester: activeSlot.course?.semester,
          branch: activeSlot.branch || activeSlot.course?.branch,
          division: activeSlot.division,
          classroom: activeSlot.classroom
        } : null,
        todaySchedule
      };
    });

    return res.json({ success: true, teachers: result, day: todayName, time: timeLabel });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
