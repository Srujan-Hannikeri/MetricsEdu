import React, { useEffect, useRef, useState } from 'react';
import { Calendar, Clock, Edit3, ShieldCheck, Plus, CheckCircle2, Download, UserCheck, Trash2, AlertCircle, Sparkles, ArrowLeftRight } from 'lucide-react';
import { api } from '../services/api';
import { getSubjectTeacherId } from '../utils/subjectAssignment';

// Time parsing helpers for >= 15-minute teacher break validation
function parseTimeToMinutes(t) {
  if (!t) return 0;
  let str = t.trim().toLowerCase();
  let isPM = str.includes('pm');
  let isAM = str.includes('am');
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
  const parts = slotStr.split(/[-–—to]+/i);
  if (parts.length < 2) return null;
  const start = parseTimeToMinutes(parts[0]);
  const end = parseTimeToMinutes(parts[1]);
  return { start, end, rawStart: parts[0].trim(), rawEnd: parts[1].trim() };
}

function isExactSameSlot(slotA, slotB) {
  const a = parseSlotTimes(slotA);
  const b = parseSlotTimes(slotB);
  if (a && b) return a.start === b.start && a.end === b.end;
  return (slotA || '').replace(/\s+/g, '').toLowerCase() === (slotB || '').replace(/\s+/g, '').toLowerCase();
}

function isOverlappingSlot(slotA, slotB) {
  const a = parseSlotTimes(slotA);
  const b = parseSlotTimes(slotB);
  if (a && b) return a.start < b.end && a.end > b.start;
  return (slotA || '').replace(/\s+/g, '').toLowerCase() === (slotB || '').replace(/\s+/g, '').toLowerCase();
}

function isAdjacentSlot(slotA, slotB) {
  const a = parseSlotTimes(slotA);
  const b = parseSlotTimes(slotB);
  if (!a || !b) return false;
  return a.end === b.start || b.end === a.start;
}

const defaultPeriodRows = () => [
  { id: '1', type: 'period', time: '08:30-09:25', label: '08:30-09:25' },
  { id: '2', type: 'period', time: '09:25-10:20', label: '09:25-10:20' },
  { id: '3', type: 'break', label: 'TEA BREAK', time: '10:20-10:50' },
  { id: '4', type: 'period', time: '10:50-11:45', label: '10:50-11:45' },
  { id: '5', type: 'period', time: '11:45-12:40', label: '11:45-12:40' },
  { id: '6', type: 'break', label: 'LUNCH BREAK', time: '12:40-01:30' },
  { id: '7', type: 'period', time: '01:30-02:45', label: '01:30-02:45' }
];

function checkTeacherBreakViolationClient(newSlotStr, existingSlots, teacherName, context = {}) {
  const newTimes = parseSlotTimes(newSlotStr);
  if (!newTimes) return null;

  const duration = newTimes.end - newTimes.start;
  if (duration > 120) {
    return `❌ Duration Constraint: A teacher's class cannot exceed 2 hours. Selected slot is ${duration} mins.`;
  }
  const dailyMinutes = existingSlots.reduce((total, slot) => {
    const times = parseSlotTimes(slot.timeSlot);
    return total + (times ? times.end - times.start : 0);
  }, 0);
  if (dailyMinutes + duration > 120) {
    return `❌ Daily Load Constraint: A teacher can teach at most 2 hours per day. This assignment would total ${dailyMinutes + duration} minutes.`;
  }

  for (const s of existingSlots) {
    const sTimes = parseSlotTimes(s.timeSlot);
    if (!sTimes) continue;

    // Direct Overlap
    if (newTimes.start < sTimes.end && newTimes.end > sTimes.start) {
      return `❌ Schedule Overlap: ${teacherName} is already teaching on ${s.day} during ${s.timeSlot} (Div ${s.division || 'A'}). A teacher cannot teach two classes simultaneously.`;
    }

    const sCourseId = (s.course?._id || s.course || '').toString();
    const isSameSubjectContinuation = Boolean(
      context.courseId &&
      sCourseId === String(context.courseId) &&
      (s.division || '').toUpperCase() === String(context.division || '').toUpperCase()
    );

    // Class starts AFTER existing class: must have >= 15 min break (unless same-subject continuation)
    const gapAfter = newTimes.start - sTimes.end;
    if (gapAfter >= 0 && gapAfter < 15 && !(isSameSubjectContinuation && gapAfter === 0)) {
      return `❌ Teacher Break Constraint: ${teacherName} has a class ending at ${sTimes.rawEnd} on ${s.day}. Separate classes need at least a 15-minute break (Current gap: ${gapAfter} mins).`;
    }

    // Class ends BEFORE existing class: must have >= 15 min break (unless same-subject continuation)
    const gapBefore = sTimes.start - newTimes.end;
    if (gapBefore >= 0 && gapBefore < 15 && !(isSameSubjectContinuation && gapBefore === 0)) {
      return `❌ Teacher Break Constraint: ${teacherName} has a class starting at ${sTimes.rawStart} on ${s.day}. Separate classes need at least a 15-minute break (Current gap: ${gapBefore} mins).`;
    }
  }

  return null;
}

export default function TimetableTable({
  division = 'C',
  semester = 5,
  standard = '',
  institutionType = 'college',
  branch = '',
  pucDept = '',
  pucYear = '',
  classroom = 'Class Room: AS-11',
  coordinator = 'Prof. Nandini C.V',
  slots = [],
  courses = [],
  teachers = [],
  isAdmin = false,
  highlightTeacherId = null,
  semesterSubjects = [],   // subjects from Semester model (admin-added)
  onUpdateSlot,
  onSwapSlots,
  onMoveSlots,
  onDeleteSlot,
  onUpdateHeader,
  onAssignCourseTeacher
}) {
  const [editingSlot, setEditingSlot] = useState(null);
  const [editingHeader, setEditingHeader] = useState(false);
  const [roomInput, setRoomInput] = useState(classroom);
  const [coordInput, setCoordInput] = useState(coordinator);
  const [modalError, setModalError] = useState('');
  const [dragOverCell, setDragOverCell] = useState(null);
  const [switchCandidates, setSwitchCandidates] = useState(null);
  const [slotDialog, setSlotDialog] = useState(null);
  const [configuredSemester, setConfiguredSemester] = useState(null);
  const [semesterDatesLoading, setSemesterDatesLoading] = useState(false);
  const [semesterDatesError, setSemesterDatesError] = useState('');
  const configuredStartDate = semesterSubjects?.__startDate || configuredSemester?.startDate;
  const configuredEndDate = semesterSubjects?.__endDate || configuredSemester?.endDate;
  const normalizedInstitutionType = institutionType === 'college' ? 'institute' : institutionType;

  useEffect(() => {
    if (semesterSubjects?.__startDate && semesterSubjects?.__endDate) {
      setConfiguredSemester(null);
      setSemesterDatesLoading(false);
      setSemesterDatesError('');
      return;
    }

    let query;
    if (normalizedInstitutionType === 'school' && standard) {
      query = { standard };
    } else if (normalizedInstitutionType === 'pu_college' && standard) {
      query = { pucYear: standard, pucDept };
    } else if ((normalizedInstitutionType === 'institute' || normalizedInstitutionType === 'diploma') && semester && branch) {
      query = { semesterNumber: semester, branch };
    } else {
      setConfiguredSemester(null);
      setSemesterDatesLoading(false);
      setSemesterDatesError('');
      return;
    }

    let cancelled = false;
    setConfiguredSemester(null);
    setSemesterDatesLoading(true);
    setSemesterDatesError('');
    api.getSemesters(query)
      .then(response => {
        if (cancelled) return;
        const semesters = response.semesters || [];
        setConfiguredSemester(semesters.find(item => item.isActive) || semesters[0] || null);
        setSemesterDatesLoading(false);
      })
      .catch(error => {
        if (!cancelled) {
          setConfiguredSemester(null);
          setSemesterDatesLoading(false);
          setSemesterDatesError(error.message || 'Unable to load semester dates.');
        }
      });

    const labSubjects = legendSubjects.filter(subj =>
    /\blab\b|laboratory/i.test(`${subj.title || ''} ${subj.code || ''}`)
  );

  return () => { cancelled = true; };
  }, [
    normalizedInstitutionType,
    semester,
    standard,
    branch,
    pucDept,
    semesterSubjects?.__startDate,
    semesterSubjects?.__endDate
  ]);

  // 1. EDITABLE TIMINGS STATE (Persisted in localStorage)
  const [periodRows, setPeriodRows] = useState(() => {
    try {
      const saved = localStorage.getItem(`metricsedu_timings_${semester}_${division}`);
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return defaultPeriodRows();
  });
  const [editingTimingIdx, setEditingTimingIdx] = useState(null);
  const [timingInput, setTimingInput] = useState('');
  const [newTimingType, setNewTimingType] = useState('period');
  const [newTimingTime, setNewTimingTime] = useState('');
  const [rowEditor, setRowEditor] = useState(null);
  const [layoutReady, setLayoutReady] = useState(false);
  const [layoutSaving, setLayoutSaving] = useState(false);
  const [layoutError, setLayoutError] = useState('');
  const layoutScope = normalizedInstitutionType === 'school' ? { standard, division }
    : normalizedInstitutionType === 'pu_college' ? { pucYear: pucYear || standard, pucDept, division }
    : { branch, semester, division };
  const layoutScopeKey = JSON.stringify(layoutScope);
  const currentLayoutKey = useRef(layoutScopeKey);
  currentLayoutKey.current = layoutScopeKey;
  useEffect(() => {
    let active = true;
    setLayoutReady(false);
    setLayoutError('');
    setRowEditor(null);
    api.getTimingLayout(JSON.parse(layoutScopeKey)).then(result => {
      if (!active) return;
      let rows = result.rows;
      if (!rows?.length && isAdmin) {
        try { rows = JSON.parse(localStorage.getItem(`metricsedu_timings_${semester}_${division}`)); } catch (e) {}
      }
      setPeriodRows(Array.isArray(rows) && rows.length ? rows : defaultPeriodRows());
      setLayoutReady(true);
    }).catch(error => {
      if (!active) return;
      setPeriodRows(defaultPeriodRows());
      setLayoutError(`Could not load the timetable row layout. ${error.message}`);
    });
    return () => { active = false; };
  }, [layoutScopeKey]);

  // 2. LAB SUBTABLE STATE — derived from semester/division lab subjects with 3 assignable faculty per lab
  const [labAssignments, setLabAssignments] = useState(() => {
    try {
      const saved = localStorage.getItem(`metricsedu_lab_assign_${semester}_${division}`);
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return {};
  });

  const updateLabAssignment = (labCode, patch) => {
    setLabAssignments(prev => {
      const next = {
        ...prev,
        [labCode]: { ...(prev[labCode] || {}), ...patch }
      };
      try {
        localStorage.setItem(`metricsedu_lab_assign_${semester}_${division}`, JSON.stringify(next));
      } catch (e) {}
      return next;
    });
  };
  // Form state for slot modal
  const [modalDay, setModalDay] = useState('Monday');
  const [modalSlot, setModalSlot] = useState('08:30-09:25');
  const [modalCourseId, setModalCourseId] = useState('');
  const getAssignedTeacherId = (courseId) => {
    const course = courses.find(c => String(c._id) === String(courseId));
    return getSubjectTeacherId(course, semesterSubjects, division);
  };
  const modalTeacherId = getAssignedTeacherId(modalCourseId);
  const [modalClassroom, setModalClassroom] = useState(classroom);

  const days = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const fullDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const matchingDivisionCourses = courses.filter(course =>
    String(course.section || '').toUpperCase() === division.toUpperCase()
  );
  const coursesForDivision = matchingDivisionCourses.length
    ? matchingDivisionCourses
    : courses.filter(course => !course.section);

  const dayAbbrMap = {
    'MON': 'Monday',
    'TUE': 'Tuesday',
    'WED': 'Wednesday',
    'THU': 'Thursday',
    'FRI': 'Friday',
    'SAT': 'Saturday'
  };

  // Helper to find slot in array matching Day and Time
  const findSlot = (dayAbbr, timeRange) => {
    const fullDay = dayAbbrMap[dayAbbr];
    const daySlots = slots.filter(s => {
      if ((s.division || 'A').toUpperCase() !== String(division).toUpperCase()) return false;
      return (s.day || '').toLowerCase() === fullDay.toLowerCase();
    });
    const exact = daySlots.find(s => isExactSameSlot(s.timeSlot, timeRange));
    if (exact) return exact;
    const rowTimes = parseSlotTimes(timeRange);
    return rowTimes && daySlots.find(s => {
      const times = parseSlotTimes(s.timeSlot);
      return times && times.start <= rowTimes.start && times.end > rowTimes.start;
    });
  };

  const getContinuationBlock = slot => {
    if (!slot) return [];
    const courseId = String(slot.course?._id || slot.course || '');
    const candidates = slots.filter(item => item.day === slot.day &&
      String(item.division || '').toUpperCase() === String(slot.division || '').toUpperCase() &&
      String(item.course?._id || item.course || '') === courseId);
    const block = [slot];
    const ids = new Set([slot._id]);
    for (let index = 0; index < block.length; index++) {
      for (const candidate of candidates) {
        if (!ids.has(candidate._id) && isAdjacentSlot(block[index].timeSlot, candidate.timeSlot)) {
          ids.add(candidate._id);
          block.push(candidate);
        }
      }
    }
    return block.sort((a, b) => (parseSlotTimes(a.timeSlot)?.start || 0) - (parseSlotTimes(b.timeSlot)?.start || 0));
  };

  const confirmSlotSwitch = (source, target) => {
    if (String(source.course?._id || source.course || '') === String(target.course?._id || target.course || '') &&
        String(source.teacher?._id || source.teacher || '') === String(target.teacher?._id || target.teacher || '')) {
      setSlotDialog({ type: 'notice', message: 'Both classes already have the same subject and teacher.' });
      return;
    }
    const first = getContinuationBlock(source);
    const second = getContinuationBlock(target);
    if (first.some(slot => second.some(other => other._id === slot._id))) {
      setSlotDialog({ type: 'notice', message: 'These slots are part of the same subject continuation.' });
      return;
    }
    const minutes = block => block.reduce((total, slot) => {
      const times = parseSlotTimes(slot.timeSlot);
      return total + (times ? times.end - times.start : 0);
    }, 0);
    const durationWarning = minutes(first) !== minutes(second)
      ? `\n\nThese blocks are ${minutes(first)} and ${minutes(second)} minutes long. Switching changes the time allocated to each subject.`
      : '';
    setSlotDialog({ type: 'switch', first, second, durationWarning });
  };

  const chooseSlotToSwitch = source => {
    const sourceIds = new Set(getContinuationBlock(source).map(slot => slot._id));
    const blocks = [];
    for (const slot of slots) {
      if (sourceIds.has(slot._id) || blocks.some(block => block.some(item => item._id === slot._id))) continue;
      blocks.push(getContinuationBlock(slot));
    }
    const emptyPeriods = [];
    for (const day of days) {
      for (const row of periodRows.filter(item => item.type === 'period')) {
        if (!findSlot(day, row.time)) emptyPeriods.push({ day, timeSlot: row.time });
      }
    }
    setSlotDialog({ type: 'choose', source, blocks, emptyPeriods });
  };

  const prepareSlotMove = (source, dayAbbr, timeSlot) => {
    const block = getContinuationBlock(source);
    const fullDay = dayAbbrMap[dayAbbr];
    const startIndex = periodRows.findIndex(row => row.type === 'period' && isExactSameSlot(row.time, timeSlot));
    const rows = periodRows.slice(startIndex, startIndex + block.length);
    const sourceIds = new Set(block.map(slot => slot._id));
    if (startIndex < 0 || rows.length !== block.length || rows.some(row => row.type !== 'period') ||
        rows.some(row => { const existing = findSlot(dayAbbr, row.time); return existing && !sourceIds.has(existing._id); })) {
      setSlotDialog({ type: 'notice', message: 'There is not enough consecutive empty periods for this class. Choose another destination.' });
      return;
    }
    const moves = block.map((slot, index) => ({ slotId: slot._id, isNew: false, day: fullDay, timeSlot: rows[index].time,
      courseId: slot.course?._id || slot.course, teacherId: slot.teacher?._id || slot.teacher,
      classroom: slot.classroom || classroom, division, semester }));
    const remaining = slots.filter(slot => !sourceIds.has(slot._id) && slot.day === fullDay);
    const proposed = moves.map(move => ({ ...move, course: move.courseId, teacher: move.teacherId }));
    for (let index = 0; index < moves.length; index++) {
      const move = moves[index];
      if (remaining.some(slot => String(slot.division || '').toUpperCase() === String(division).toUpperCase() && isOverlappingSlot(slot.timeSlot, move.timeSlot))) {
        setSlotDialog({ type: 'notice', message: 'The destination overlaps another class. Choose an empty period.' }); return;
      }
      const teacherSlots = [...remaining, ...proposed.filter((_, otherIndex) => otherIndex !== index)]
        .filter(slot => String(slot.teacher?._id || slot.teacher || '') === String(move.teacherId));
      const error = checkTeacherBreakViolationClient(move.timeSlot, teacherSlots, 'The assigned teacher', { courseId: move.courseId, division });
      if (error) { setSlotDialog({ type: 'notice', message: error }); return; }
    }
    setSlotDialog({ type: 'move', moves, source, day: fullDay, timeSlot });
  };

  // Helper to get course display name — uses admin-added subject title if available, else course code
  const getCourseShortCode = (slot) => {
    if (!slot) return '';
    const code = slot.course?.code || '';
    const title = slot.course?.title || '';

    // Check if admin has configured this subject in the semester
    const semSubject = legendSubjects.find(s => s.code === code);
    if (semSubject) {
      if (semSubject.shortName) return semSubject.shortName;
      // Use short abbreviation: first letters of each meaningful word
      const words = semSubject.title.split(/[\s&]+/).filter(w => w.length > 2);
      if (words.length >= 2) {
        return words.slice(0, 3).map(w => w[0].toUpperCase()).join('');
      }
      return semSubject.title.slice(0, 10);
    }

    // Fallback: use last segment of code or truncated title
    if (code) return code.split('-').pop() || code.slice(-6);
    return title.slice(0, 12);
  };

  // ─── Duplicate-subject helpers ─────────────────────────────────────────────
  // Check if the chosen course already appears in the same ROW (same time-slot,
  // any other day) or the same COLUMN (same day, any other time-slot).
  const getCourseConflictReason = (courseId, day, timeSlot, excludeSlotId) => {
    if (!courseId) return null;

    const dayLow  = (day || '').toLowerCase();

    for (const s of slots) {
      if (excludeSlotId && s._id === excludeSlotId) continue;
      const sCourseId = s.course?._id || s.course;
      if (sCourseId !== courseId) continue;
      if ((s.division || '').toUpperCase() !== (division || '').toUpperCase()) continue;

      const sDayLow = (s.day || '').toLowerCase();

      const sameRow = isExactSameSlot(s.timeSlot, timeSlot);
      const sameCol = sDayLow === dayLow;

      if (sameCol && !sameRow && !isAdjacentSlot(s.timeSlot, timeSlot)) {
        const courseName = courses.find(c => c._id === courseId)?.code || 'This subject';
        return `❌ Column Conflict: "${courseName}" is already scheduled on ${day} at ${s.timeSlot}. The same subject cannot appear twice on the same day unless consecutive.`;
      }
    }
    return null;
  };

  // ─── Compute which teachers are FREE for a given day+slot ──────────────────
  // A teacher is FREE when:
  //   • They have NO slot that overlaps the given time range, AND
  //   • Every other slot on that day leaves >= 15 min gap.
  const handleCellClick = (dayAbbr, timeRange) => {
    if (!isAdmin) return;
    setModalError('');
    const existing = findSlot(dayAbbr, timeRange);
    const fullDay = dayAbbrMap[dayAbbr];
    setModalDay(fullDay);
    setModalSlot(existing?.timeSlot || timeRange);
    setModalClassroom(existing?.classroom || classroom);

    if (existing) {
      setEditingSlot(existing);
      const existingCourseId = existing.course?._id || existing.course || '';
      const validCourse = coursesForDivision.find(c => c._id === existingCourseId) || coursesForDivision[0];
      setModalCourseId(validCourse?._id || '');
    } else {
      setEditingSlot({ isNew: true, day: fullDay, timeSlot: timeRange });
      const firstAvailableCourse =
        coursesForDivision.find(c => !getCourseConflictReason(c._id, fullDay, timeRange, null)) ||
        coursesForDivision[0];
      setModalCourseId(firstAvailableCourse?._id || '');
    }
  };

  const validateSlotAssignment = ({ day, timeSlot, courseId, teacherId, excludeSlotId }) => {
    const existingConflict = slots.find(s => {
      if (excludeSlotId && s._id === excludeSlotId) return false;
      const sameDay = (s.day || '').toLowerCase() === day.toLowerCase();
      const sameDiv = (s.division || '').toUpperCase() === (division || '').toUpperCase();
      return sameDay && sameDiv && isOverlappingSlot(s.timeSlot, timeSlot);
    });
    if (existingConflict && existingConflict.course && (existingConflict.course._id || existingConflict.course) !== courseId) {
      const codeOrTitle = existingConflict.course?.code || existingConflict.course?.title || 'Another Subject';
      return `❌ Schedule Conflict: Division ${division} already has "${codeOrTitle}" scheduled on ${day} at ${timeSlot}. Cannot allocate two different subjects to the same class at the same time.`;
    }

    const dupReason = getCourseConflictReason(courseId, day, timeSlot, excludeSlotId);
    if (dupReason) return dupReason;

    const targetTimes = parseSlotTimes(timeSlot);
    const continuation = targetTimes && slots.find(s => {
      if (excludeSlotId && s._id === excludeSlotId) return false;
      const sTimes = parseSlotTimes(s.timeSlot);
      return (s.day || '').toLowerCase() === day.toLowerCase() &&
        (s.division || '').toUpperCase() === (division || '').toUpperCase() &&
        String(s.course?._id || s.course || '') === String(courseId) &&
        sTimes && (sTimes.end === targetTimes.start || targetTimes.end === sTimes.start);
    });
    if (continuation && String(continuation.teacher?._id || continuation.teacher || '') !== String(teacherId)) {
      return 'A continuation of the same subject must stay assigned to the same teacher.';
    }

    const teacherDaySlots = slots.filter(s => {
      if (excludeSlotId && s._id === excludeSlotId) return false;
      const sameDay = (s.day || '').toLowerCase() === day.toLowerCase();
      const tId = s.teacher?._id || s.teacher;
      return sameDay && tId === teacherId;
    });
    const teacherObj = teachers.find(t => t._id === teacherId);
    const tName = teacherObj?.name || 'Selected Faculty';
    return checkTeacherBreakViolationClient(timeSlot, teacherDaySlots, tName, { courseId, division });
  };

  const handleDropOnCell = (e, dayAbbr, timeRange) => {
    if (!isAdmin) return;
    e.preventDefault();
    setDragOverCell(null);
    let payload = null;
    try {
      const raw = e.dataTransfer.getData('application/json');
      if (raw) payload = JSON.parse(raw);
    } catch {}
    if (!payload) return;

    const fullDay = dayAbbrMap[dayAbbr];
    const targetExisting = findSlot(dayAbbr, timeRange);
    if (payload.type === 'slot' && payload.slotId && targetExisting?._id) {
      if (payload.slotId === targetExisting._id) return;
      const source = slots.find(slot => slot._id === payload.slotId);
      if (!source) return;
      confirmSlotSwitch(source, targetExisting);
      return;
    }
    if (payload.type === 'slot' && payload.slotId && !targetExisting) {
      const source = slots.find(slot => slot._id === payload.slotId);
      if (source) prepareSlotMove(source, dayAbbr, timeRange);
      return;
    }
    const matchedCourse =
      (payload.courseId && coursesForDivision.find(c => c._id === payload.courseId)) ||
      (payload.code && getCourseForCode(payload.code)) ||
      null;
    const resolvedCourseId = matchedCourse?._id || '';
    if (payload.type === 'subject' && !targetExisting && resolvedCourseId) {
      const blocks = [];
      for (const slot of slots.filter(item => String(item.course?._id || item.course || '') === String(resolvedCourseId) &&
        String(item.division || '').toUpperCase() === String(division || '').toUpperCase())) {
        if (!blocks.some(block => block.some(item => item._id === slot._id))) blocks.push(getContinuationBlock(slot));
      }
      if (blocks.length === 1) { prepareSlotMove(blocks[0][0], dayAbbr, timeRange); return; }
      if (blocks.length > 1) { setSlotDialog({ type: 'chooseMove', blocks, day: dayAbbr, timeSlot: timeRange }); return; }
    }
    if (payload.type === 'subject' && targetExisting && resolvedCourseId) {
      const otherOccurrences = slots.filter(slot => slot._id !== targetExisting._id &&
        String(slot.course?._id || slot.course || '') === String(resolvedCourseId) &&
        String(slot.division || '').toUpperCase() === String(division || '').toUpperCase());
      const blocks = [];
      for (const slot of otherOccurrences) {
        if (!blocks.some(block => block.some(item => item._id === slot._id))) blocks.push(getContinuationBlock(slot));
      }
      if (blocks.length === 1) {
        confirmSlotSwitch(blocks[0][0], targetExisting);
        return;
      }
      if (blocks.length > 1) {
        setSwitchCandidates({ blocks: blocks.filter(block => !block.some(slot => slot._id === targetExisting._id)), target: targetExisting });
        return;
      }
      if (String(targetExisting.course?._id || targetExisting.course || '') === String(resolvedCourseId)) {
        setSlotDialog({ type: 'notice', message: 'This subject is already in this slot.' });
        return;
      }
      setSlotDialog({ type: 'replace', target: targetExisting, course: matchedCourse, payload, day: fullDay, timeRange });
      return;
    }
    const resolvedTeacherId = getAssignedTeacherId(resolvedCourseId);

    const validationError = resolvedCourseId && resolvedTeacherId
      ? validateSlotAssignment({
          day: fullDay,
          timeSlot: timeRange,
          courseId: resolvedCourseId,
          teacherId: resolvedTeacherId,
          excludeSlotId: targetExisting?._id
        })
      : (!resolvedCourseId ? 'Select a valid subject/course for this division.'
        : 'Assign a teacher in subject setup before scheduling this subject.');

    if (!validationError && onUpdateSlot) {
      onUpdateSlot({
        slotId: targetExisting?._id,
        isNew: !targetExisting,
        day: fullDay,
        timeSlot: timeRange,
        courseId: resolvedCourseId,
        teacherId: resolvedTeacherId,
        classroom: payload.classroom || targetExisting?.classroom || classroom,
        division,
        semester
      });
      return;
    }

    setModalDay(fullDay);
    setModalSlot(timeRange);
    setModalClassroom(payload.classroom || targetExisting?.classroom || classroom);
    setModalCourseId(resolvedCourseId || coursesForDivision[0]?._id || '');
    setModalError(validationError || '');
    setEditingSlot(targetExisting || { isNew: true, day: fullDay, timeSlot: timeRange });
  };

  // Save Modal with strict conflict check & >= 15 min teacher break check
  const handleSaveModal = (e) => {
    e.preventDefault();
    setModalError('');
    if (!modalTeacherId) {
      setModalError('Assign a teacher in subject setup before scheduling this subject.');
      return;
    }

    // 1. Conflict Check: Different subjects at the same time in same class/division
    const existingConflict = slots.find(s => {
      if (editingSlot?._id && s._id === editingSlot._id) return false;
      const sameDay = (s.day || '').toLowerCase() === modalDay.toLowerCase();
      const sameDiv = (s.division || '').toUpperCase() === (division || '').toUpperCase();
      return sameDay && sameDiv && isOverlappingSlot(s.timeSlot, modalSlot);
    });

    if (existingConflict && existingConflict.course && (existingConflict.course._id || existingConflict.course) !== modalCourseId) {
      const codeOrTitle = existingConflict.course?.code || existingConflict.course?.title || 'Another Subject';
      setModalError(`❌ Schedule Conflict: Division ${division} already has "${codeOrTitle}" scheduled on ${modalDay} at ${modalSlot}. Cannot allocate two different subjects to the same class at the same time.`);
      return;
    }

    // 2. Row / Column duplicate-subject check
    const dupReason = getCourseConflictReason(modalCourseId, modalDay, modalSlot, editingSlot?._id);
    if (dupReason) {
      setModalError(dupReason);
      return;
    }

    // 3. Conflict Check: Teacher >= 15 min break constraint
    const teacherDaySlots = slots.filter(s => {
      if (editingSlot?._id && s._id === editingSlot._id) return false;
      const sameDay = (s.day || '').toLowerCase() === modalDay.toLowerCase();
      const tId = s.teacher?._id || s.teacher;
      return sameDay && tId === modalTeacherId;
    });

    const teacherObj = teachers.find(t => t._id === modalTeacherId);
    const tName = teacherObj?.name || 'Selected Faculty';
    const targetTimes = parseSlotTimes(modalSlot);
    const adjacentContinuation = targetTimes && slots.find(s => {
      if (editingSlot?._id && s._id === editingSlot._id) return false;
      const sTimes = parseSlotTimes(s.timeSlot);
      return (s.day || '').toLowerCase() === modalDay.toLowerCase() &&
        (s.division || '').toUpperCase() === (division || '').toUpperCase() &&
        String(s.course?._id || s.course || '') === String(modalCourseId) &&
        sTimes && (sTimes.end === targetTimes.start || targetTimes.end === sTimes.start);
    });
    if (adjacentContinuation && String(adjacentContinuation.teacher?._id || adjacentContinuation.teacher || '') !== String(modalTeacherId)) {
      setModalError('A continuation of the same subject must stay assigned to the same teacher.');
      return;
    }
    const breakViolation = checkTeacherBreakViolationClient(modalSlot, teacherDaySlots, tName, { courseId: modalCourseId, division });
    if (breakViolation) {
      setModalError(breakViolation);
      return;
    }

    // Execute save
    if (onUpdateSlot) {
      onUpdateSlot({
        slotId: editingSlot?._id,
        isNew: !!editingSlot?.isNew,
        day: modalDay,
        timeSlot: modalSlot,
        courseId: modalCourseId,
        teacherId: modalTeacherId,
        classroom: modalClassroom,
        division,
        semester
      });
    }
    setEditingSlot(null);
  };

  const [headerSaving, setHeaderSaving] = useState(false);
  const [headerError, setHeaderError] = useState('');
  useEffect(() => {
    setRoomInput(classroom);
    setCoordInput(coordinator);
  }, [classroom, coordinator]);

  const handleSaveHeader = async () => {
    if (!onUpdateHeader || headerSaving) return;
    setHeaderSaving(true);
    setHeaderError('');
    try {
      await onUpdateHeader({ classroom: roomInput.trim(), coordinator: coordInput.trim() });
      setEditingHeader(false);
    } catch (error) {
      setHeaderError(error.message || 'Could not save the classroom.');
    } finally {
      setHeaderSaving(false);
    }
  };

  // Timings Row Edit Handlers with LocalStorage Persistence
  const handleSaveTiming = (idx) => {
    if (!timingInput.trim()) return;
    const updated = [...periodRows];
    updated[idx].time = timingInput.trim();
    updated[idx].label = timingInput.trim();
    setPeriodRows(updated);
    try {
      localStorage.setItem(`metricsedu_timings_${semester}_${division}`, JSON.stringify(updated));
    } catch (e) {}
    setEditingTimingIdx(null);
  };

  const handleAddTiming = () => {
    if (!newTimingTime.trim()) return;
    const isBreak = newTimingType === 'break';
    const newEntry = {
      id: Date.now().toString(),
      type: newTimingType,
      time: newTimingTime.trim(),
      label: isBreak ? `BREAK (${newTimingTime.trim()})` : newTimingTime.trim()
    };
    const updated = [...periodRows, newEntry];
    setPeriodRows(updated);
    try {
      localStorage.setItem(`metricsedu_timings_${semester}_${division}`, JSON.stringify(updated));
    } catch (e) {}
    setNewTimingTime('');
  };

  const handleDeleteTiming = (idx) => {
    if (periodRows.length <= 1) return;
    const updated = periodRows.filter((_, i) => i !== idx);
    setPeriodRows(updated);
    try {
      localStorage.setItem(`metricsedu_timings_${semester}_${division}`, JSON.stringify(updated));
    } catch (e) {}
  };

  const openRowEditor = (index, mode = 'edit') => {
    if (!isAdmin || !layoutReady || layoutSaving) return;
    const row = periodRows[index];
    setRowEditor({ index, mode, type: mode === 'edit' ? row.type : 'period',
      time: mode === 'edit' ? row.time : '', label: mode === 'edit' && row.type === 'break' ? row.label : '',
      position: 'after', error: '' });
  };

  const rowHasClasses = row => slots.some(slot =>
    String(slot.division || 'A').toUpperCase() === String(division).toUpperCase() &&
    isOverlappingSlot(slot.timeSlot, row.time));

  const persistRows = async updated => {
    if (!layoutReady || layoutSaving) return false;
    const key = layoutScopeKey;
    setLayoutSaving(true);
    try {
      await api.saveTimingLayout({ ...layoutScope, rows: updated });
      if (currentLayoutKey.current === key) {
        setPeriodRows(updated);
        setLayoutError('');
      }
      return currentLayoutKey.current === key;
    } catch (error) {
      if (currentLayoutKey.current === key) setRowEditor(prev => prev && ({ ...prev, error: error.message }));
      return false;
    } finally { setLayoutSaving(false); }
  };

  const saveRowEditor = async event => {
    event.preventDefault();
    if (!isAdmin || !rowEditor) return;
    const { index, mode, type, position } = rowEditor;
    const time = rowEditor.time.trim();
    const parsed = parseSlotTimes(time);
    const validTime = /^\d{1,2}:\d{2}\s*(?:AM|PM)?\s*[-–—]\s*\d{1,2}:\d{2}\s*(?:AM|PM)?$/i.test(time);
    const fail = error => setRowEditor(prev => ({ ...prev, error }));
    if (!validTime || !parsed || parsed.end <= parsed.start) return fail('Enter a valid time range, such as 10:50-11:45.');
    if (type === 'break' && !rowEditor.label.trim()) return fail('Enter a break name.');
    const original = periodRows[index];
    if (mode === 'edit' && original && !isExactSameSlot(original.time, time) && rowHasClasses(original)) {
      return fail('Move or delete the scheduled subjects in this row before changing its time.');
    }
    if (mode === 'edit' && original?.type !== type && rowHasClasses(original)) {
      return fail('Move or delete the scheduled subjects before changing the row type.');
    }
    if (periodRows.some((row, i) => !(mode === 'edit' && i === index) && isOverlappingSlot(row.time, time))) {
      return fail('This time overlaps another row.');
    }
    const entry = { id: mode === 'edit' ? original.id : `row-${Date.now()}`, type, time,
      label: type === 'break' ? rowEditor.label.trim() : time };
    const updated = [...periodRows];
    if (mode === 'edit') updated[index] = entry;
    else updated.splice(index + (position === 'after' ? 1 : 0), 0, entry);
    if (await persistRows(updated)) setRowEditor(null);
  };

  const removeEditedRow = async () => {
    if (!isAdmin || !rowEditor || periodRows.length <= 1) return;
    if (rowHasClasses(periodRows[rowEditor.index])) {
      setRowEditor(prev => ({ ...prev, error: 'Move or delete the scheduled subjects in this row first.' }));
      return;
    }
    if (!window.confirm('Remove this timetable row?')) return;
    const updated = periodRows.filter((_, index) => index !== rowEditor.index);
    if (await persistRows(updated)) setRowEditor(null);
  };

  // ── Header label: "Time Table For 1st Semester (2025-26)" ───────────────────
  const semOrStdLabel = (() => {
    if (institutionType === 'school') return standard || '10th Standard';
    if (institutionType === 'pu_college') return standard || '1st PUC';
    if (institutionType === 'diploma') {
      const ordinals = ['','1st','2nd','3rd','4th','5th','6th'];
      return `${ordinals[semester] || (semester + 'th')} Semester`;
    }
    // institute (default)
    const ordinals = ['','1st','2nd','3rd','4th','5th','6th','7th','8th'];
    if (!semester) return 'Semester';
    return `${ordinals[semester] || (semester + 'th')} Semester`;
  })();

  const formatAcademicDate = value => value
    ? new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric'
    })
    : '';
  const semesterDateRange = configuredStartDate && configuredEndDate
    ? `${formatAcademicDate(configuredStartDate)} – ${formatAcademicDate(configuredEndDate)}`
    : '';

  // Academic year — from admin config or fallback
  const academicYear = semesterSubjects?.__academicYear || configuredSemester?.academicYear || '2026-27';

  // Start-to-end year range: "2026-27" stays as-is; raw dates produce "2026 to 2027"
  const yearRange = (() => {
    if (configuredStartDate && configuredEndDate) {
      const sy = new Date(configuredStartDate).getFullYear();
      const ey = new Date(configuredEndDate).getFullYear();
      return sy === ey ? `${sy}` : `${sy}-${String(ey).slice(-2)}`;
    }
    return academicYear;
  })();

  // Final header: "Time Table For 1st Semester (2026-27)"
  const timetableHeaderTitle = `Time Table For ${semOrStdLabel} (${yearRange})`;

  // Both downloads use the same weekly grid and subject lists as the sheet.
  const buildExportRows = () => {
    const weekWidths = [0.13, ...Array(6).fill(0.87 / 6)];
    const legendWidths = [0.34, 0.16, 0.34, 0.16];
    const labWidths = [0.16, 0.34, 0.16, 0.34];
    const rows = [];
    const cell = (col, lines, kind = 'body', span = 1, rowSpan = 1) => ({
      col, lines: Array.isArray(lines) ? lines : [lines], kind, span, rowSpan
    });
    const add = (widths, height, cells) => rows.push({ widths, height, cells });
    add(weekWidths, 24, [cell(0, timetableHeaderTitle.toUpperCase(), 'title', 7)]);
    add(weekWidths, 18, [cell(0, 'SEMESTER DATES: ' + (semesterDateRange || 'Not set by administration'), 'subhead', 7)]);
    add(weekWidths, 22, [
      cell(0, 'DIVISION-' + division, 'subhead'),
      cell(1, 'CLASS COORDINATOR: ' + coordInput, 'subhead', 4),
      cell(5, 'CLASS ROOM: ' + roomInput, 'subhead', 2)
    ]);
    add(weekWidths, 22, ['TIMINGS', ...days].map((label, col) => cell(col, label, 'header')));
    periodRows.forEach((row, index) => {
      const cells = [cell(0, row.time, row.type === 'break' ? 'break' : 'time')];
      if (row.type === 'break') {
        cells.push(cell(1, row.label, 'break', 6));
        add(weekWidths, 20, cells);
        return;
      }
      days.forEach((day, dayIndex) => {
        const slot = findSlot(day, row.time);
        const courseKey = item => String(item?.course?._id || item?.course || '');
        const key = courseKey(slot);
        if (key && index > 0 && periodRows[index - 1].type === 'period' &&
            courseKey(findSlot(day, periodRows[index - 1].time)) === key) return;
        let span = 1;
        while (key && index + span < periodRows.length && periodRows[index + span].type === 'period' &&
          courseKey(findSlot(day, periodRows[index + span].time)) === key) span++;
        if (!slot) {
          cells.push(cell(dayIndex + 1, '-'));
          return;
        }
        const lines = [getCourseShortCode(slot)];
        if (span > 1) lines.push(row.time.split('-')[0] + ' - ' + periodRows[index + span - 1].time.split('-')[1]);
        if (slot.teacher?.name) lines.push(slot.teacher.name);
        if (slot.classroom) lines.push(slot.classroom.replace('Class Room: ', ''));
        cells.push(cell(dayIndex + 1, lines, 'class', 1, span));
      });
      add(weekWidths, 39, cells);
    });
    add(weekWidths, 10, []);
    add(legendWidths, 20, ['SUBJECT [CODE]', 'FACULTY', 'SUBJECT [CODE]', 'FACULTY'].map((label, col) => cell(col, label, 'legendHeader')));
    for (let i = 0; i < legendSubjects.length; i += 2) {
      const pair = [legendSubjects[i], legendSubjects[i + 1]];
      const cells = [];
      pair.forEach((subject, j) => {
        cells.push(cell(j * 2, subject ? subject.title + ' [' + (subject.displayCode || subject.code) + ']' : '-'));
        cells.push(cell(j * 2 + 1, subject ? getLegendTeacherName(subject) : '-'));
      });
      add(legendWidths, 22, cells);
    }
    const exportLabs = legendSubjects.filter(subject => /\blab\b|laboratory/i.test(subject.title || ''));
    if (exportLabs.length) {
      add(labWidths, 20, ['DIVISION/BATCH', 'LAB NAME', 'LAB NUMBER', 'ASSIGNED FACULTY'].map((label, col) => cell(col, label, 'legendHeader')));
      exportLabs.forEach((lab, index) => {
        const saved = labAssignments[lab.code] || {};
        add(labWidths, 22, [saved.batch || division + '1 / ' + division + '2 / ' + division + '3',
          (lab.shortName || lab.title) + ' [' + (lab.displayCode || lab.code) + ']',
          saved.labNumber || 'Lab-' + (index + 1), getLegendTeacherName(lab)].map((value, col) => cell(col, value)));
      });
    }
    return rows;
  };

  const exportFilename = () => 'Timetable_' + semOrStdLabel.replace(/[^a-zA-Z0-9_-]+/g, '_') + '_Div_' + division + '_' + yearRange;

  const handleDownloadCSV = () => {
    const rows = buildExportRows();
    const csvEscape = value => {
      let text = String(value ?? '');
      if (/^[=+@\t\r]/.test(text) || /^-\D/.test(text)) text = "'" + text;
      return '"' + text.replace(/"/g, '""') + '"';
    };
    const csvRows = rows.map(row => {
      const values = Array(7).fill('');
      const columns = row.widths.length === 4 ? [0, 2, 4, 6] : [0, 1, 2, 3, 4, 5, 6];
      row.cells.forEach(item => { values[columns[item.col]] = item.lines.join('\n'); });
      return values.map(csvEscape).join(',');
    });
    const blob = new Blob(['\uFEFF' + csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = exportFilename() + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadPDF = async () => {
    const { default: jsPDF } = await import('jspdf');
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    const rows = buildExportRows();
    const margin = 16;
    const width = doc.internal.pageSize.getWidth() - margin * 2;
    const availableHeight = doc.internal.pageSize.getHeight() - margin * 2;
    const scale = Math.min(1, availableHeight / rows.reduce((sum, row) => sum + row.height, 0));
    const positions = [margin];
    rows.forEach(row => positions.push(positions[positions.length - 1] + row.height * scale));
    const colors = {
      title: [191, 226, 247], subhead: [232, 241, 248], header: [252, 229, 205],
      break: [255, 242, 204], time: [249, 250, 251], class: [255, 255, 255],
      legendHeader: [220, 235, 245], body: [255, 255, 255]
    };
    rows.forEach((row, index) => {
      row.cells.forEach(item => {
        const x = margin + width * row.widths.slice(0, item.col).reduce((a, b) => a + b, 0);
        const w = width * row.widths.slice(item.col, item.col + item.span).reduce((a, b) => a + b, 0);
        const y = positions[index];
        const h = positions[Math.min(index + item.rowSpan, rows.length)] - y;
        doc.setFillColor(...colors[item.kind]);
        doc.setDrawColor(0, 0, 0);
        doc.setLineWidth(0.65);
        doc.rect(x, y, w, h, 'FD');
        const bold = ['title', 'subhead', 'header', 'break', 'time', 'legendHeader'].includes(item.kind);
        let fontSize = (item.kind === 'title' ? 12 : item.kind === 'class' ? 8 : 8.5) * scale;
        doc.setFont('helvetica', bold ? 'bold' : 'normal');
        doc.setFontSize(fontSize);
        let lines = item.lines.flatMap(line => doc.splitTextToSize(String(line ?? ''), Math.max(8, w - 8)));
        while (lines.length * fontSize * 1.15 > h - 4 && fontSize > 4) {
          fontSize -= 0.25;
          doc.setFontSize(fontSize);
          lines = item.lines.flatMap(line => doc.splitTextToSize(String(line ?? ''), Math.max(8, w - 8)));
        }
        doc.setTextColor(...(item.kind === 'break' ? [190, 18, 60] : [15, 23, 42]));
        const lineHeight = fontSize * 1.15;
        const baseline = y + (h - lines.length * lineHeight) / 2 + fontSize;
        doc.text(lines, x + w / 2, baseline, { align: 'center', lineHeightFactor: 1.15 });
      });
    });
    doc.save(exportFilename() + '.pdf');
  };

  // Build legendSubjects dynamically from semesterSubjects prop (admin-added subjects)
  // Fall back to courses already in the timetable if no semesterSubjects provided
  const legendSubjects = (() => {
    if (semesterSubjects && semesterSubjects.length > 0) {
      const uniqueSubjects = new Map();
      semesterSubjects.forEach(subject => {
        const sectionMatch = String(subject.title || '').match(/^(.*?)(?:\s*-\s*|\s+)Section\s+([A-F])$/i);
        const subjectDivision = String(subject.division || sectionMatch?.[2] || '').toUpperCase();
        if (subjectDivision && subjectDivision !== division.toUpperCase()) return;
        const legacyDivision = sectionMatch?.[2]?.toUpperCase();
        const displayCode = legacyDivision && subject.code?.toUpperCase().endsWith(legacyDivision)
          ? subject.code.replace(new RegExp(`[-_ ]?${legacyDivision}$`, 'i'), '')
          : subject.code;
        if (uniqueSubjects.has(displayCode.toUpperCase())) return;
        uniqueSubjects.set(displayCode.toUpperCase(), {
          code: subject.code,
          displayCode,
          title: sectionMatch ? sectionMatch[1].trim() : subject.title,
          shortName: subject.shortName || '',
          credits: subject.semesterHours
            ? `(${subject.semesterHours} hrs/semester)`
            : subject.weeklyHours ? `(${subject.weeklyHours} hrs/wk)` : '',
          defaultTeacher: subject.teacher?.name || ''
        });
      });
      return Array.from(uniqueSubjects.values());
    }
    // Derive from unique courses in the timetable slots
    const seen = new Set();
    const derived = [];
    for (const slot of slots) {
      const code = slot.course?.code;
      if (code && !seen.has(code)) {
        seen.add(code);
        derived.push({
          code,
          title: slot.course?.title || code,
          credits: '',
          defaultTeacher: slot.teacher?.name || ''
        });
      }
    }
    return derived;
  })();

  const getCourseForCode = (code) => courses.find(course =>
    course.code === code && String(course.section || '').toUpperCase() === division.toUpperCase()
  ) || courses.find(course => {
      const sectionMatch = String(course.title || '').match(/^(.*?)(?:\s*-\s*|\s+)Section\s+([A-F])$/i);
      const division = sectionMatch?.[2]?.toUpperCase();
      const normalizedCode = division && course.code?.toUpperCase().endsWith(division)
        ? course.code.replace(new RegExp(`[-_ ]?${division}$`, 'i'), '')
        : course.code;
      return normalizedCode?.toUpperCase() === code?.toUpperCase();
    });

  const getLegendTeacherName = (subject) => {
    if (subject.defaultTeacher) return subject.defaultTeacher;
    const course = getCourseForCode(subject.code);
    const scheduledSlot = slots.find(slot =>
      String(slot.course?._id || slot.course || '') === String(course?._id || '') ||
      (slot.course?.code && String(slot.course.code).toUpperCase() === String(subject.displayCode || subject.code).toUpperCase())
    );
    const teacher = scheduledSlot?.teacher || scheduledSlot?.course?.teacher || course?.teacher;
    return teacher?.name || teachers.find(item => String(item._id) === String(teacher?._id || teacher || ''))?.name || 'Not assigned';
  };

  // Teachers may handle multiple subjects as long as their class times do not overlap
  const getAvailableTeachersForSubject = () => teachers;

  const labSubjects = legendSubjects.filter(subj =>
    /\blab\b|laboratory/i.test(`${subj.title || ''} ${subj.code || ''}`)
  );

  return (
    <div className="w-full space-y-4">

      {/* Timetable download */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-[#071b34] border border-[#133966] p-3 rounded-2xl print:hidden">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-[#00C49F]" />
          <span className="text-xs font-bold text-white uppercase tracking-wider">
            {timetableHeaderTitle} — Division {division}
          </span>
          <span className="text-[11px] font-mono text-cyan-200 bg-[#00a896]/20 px-2 py-0.5 rounded-full border border-[#00a896]/30">
            {semesterDateRange ? `Dates: ${semesterDateRange}` : semesterDatesLoading ? 'Loading semester dates...' : semesterDatesError ? 'Semester dates unavailable' : 'Semester dates not set'}
          </span>
        </div>
        {semesterDatesError && (
          <p role="status" className="w-full text-[10px] text-amber-300">{semesterDatesError}</p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && <button type="button" disabled={!layoutReady || layoutSaving} onClick={() => openRowEditor(periodRows.length - 1, 'add')}
            className="px-3.5 py-1.5 rounded-xl border border-[#00a896]/50 bg-[#040d1a] text-cyan-100 text-xs font-bold flex items-center gap-1.5 print:hidden">
            <Plus className="w-3.5 h-3.5" /> Add Row
          </button>}
          <button
            type="button"
            onClick={handleDownloadCSV}
            disabled={!slots.length}
            className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] hover:opacity-95 text-[#040d1a] text-xs font-black flex items-center gap-1.5 shadow-md transition-all disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Download Grid (CSV)
          </button>
          <button
            type="button"
            onClick={handleDownloadPDF}
            disabled={!slots.length}
            className="px-3.5 py-1.5 rounded-xl border border-[#00a896]/50 bg-[#040d1a] hover:border-[#00C49F] text-cyan-100 text-xs font-black flex items-center gap-1.5 shadow-md transition-all disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Download A4 Landscape (PDF)
          </button>
        </div>
        {layoutError && <p role="alert" className="text-xs text-rose-300">{layoutError}</p>}
      </div>
      
      {/* Visual Timetable Document Container (Target for Official Print View) */}
      <div
        id="printable-timetable-sheet"
        className="printable-timetable-sheet bg-white text-slate-900 rounded-2xl sm:rounded-3xl p-3 sm:p-6 shadow-2xl border-2 border-slate-300 font-sans overflow-x-auto no-scrollbar touch-scroll print:border-none print:shadow-none print:p-0"
      >
        <div className="min-w-[660px]">
        {/* Document Header Table Banner */}
        <div className="border-2 border-black mb-0">
          
          {/* Main Title Row */}
          <div className="bg-[#bfe2f7] py-2 px-4 text-center font-black tracking-wide text-black text-xs sm:text-sm uppercase border-b-2 border-black">
            {timetableHeaderTitle}
          </div>

          <div className="border-b-2 border-black bg-[#f2f6fa] px-4 py-1.5 text-center text-[10px] font-bold uppercase text-slate-800">
            Semester dates: {semesterDateRange || (semesterDatesLoading ? 'Loading...' : semesterDatesError ? 'Unavailable' : 'Not set by administration')}
          </div>

          {/* Division, Coordinator, Class Room Row */}
          <div className="grid grid-cols-12 text-[11px] sm:text-xs font-bold divide-x-2 divide-black bg-[#f2f6fa]">
            
            {/* Division */}
            <div className="col-span-2 py-2 px-3 bg-[#e8f1f8] font-black uppercase flex items-center">
              DIVISION-{division}
            </div>

            {/* Coordinator */}
            <div className="col-span-7 py-2 px-3 flex items-center justify-between">
              <div>
                <span className="text-slate-600 font-semibold mr-1">CLASS COORDINATOR:</span>
                <span className="font-extrabold uppercase text-slate-950">{coordInput}</span>
              </div>
              {isAdmin && !editingHeader && (
                <button
                  onClick={() => setEditingHeader(true)}
                  className="text-[10px] text-blue-700 hover:underline flex items-center gap-1 font-mono print:hidden"
                >
                  <Edit3 className="w-3 h-3" /> Edit
                </button>
              )}
            </div>

            {/* Class Room */}
            <div className="col-span-3 py-2 px-3 bg-[#e8f1f8] flex items-center justify-between">
              <div>
                <span className="text-slate-600 font-semibold mr-1">CLASS ROOM :</span>
                <span className="font-extrabold uppercase text-slate-950">{roomInput}</span>
              </div>
              {isAdmin && !editingHeader && (
                <button
                  onClick={() => setEditingHeader(true)}
                  className="text-[10px] text-blue-700 hover:underline flex items-center gap-1 font-mono print:hidden"
                >
                  <Edit3 className="w-3 h-3" /> Edit
                </button>
              )}
            </div>
          </div>

          {/* Inline Header Editor for Admin */}
          {editingHeader && (
            <div className="p-3 bg-amber-50 border-t-2 border-black flex flex-wrap items-center gap-3 text-xs print:hidden">
              <div>
                <label className="text-[10px] font-bold text-slate-700 block">Class Coordinator:</label>
                <input
                  type="text"
                  value={coordInput}
                  onChange={(e) => setCoordInput(e.target.value)}
                  className="px-2 py-1 border border-black rounded text-xs font-bold"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-700 block">Allocated Classroom / Hall:</label>
                <input
                  type="text"
                  value={roomInput}
                  onChange={(e) => setRoomInput(e.target.value)}
                  className="px-2 py-1 border border-black rounded text-xs font-bold"
                />
              </div>
              <div className="flex items-center gap-2 mt-3.5">
                <button
                  onClick={handleSaveHeader}
                  disabled={headerSaving}
                  className="px-3 py-1 bg-emerald-600 text-white font-bold rounded text-xs hover:bg-emerald-700"
                >
                  {headerSaving ? 'Saving…' : 'Save'}
                </button>
                <button
                  onClick={() => setEditingHeader(false)}
                  className="px-2.5 py-1 text-slate-600 text-xs hover:text-black"
                >
                  Cancel
                </button>
              </div>
              {headerError && <div className="w-full text-red-700 font-semibold">{headerError}</div>}
              <div className="w-full border-t border-amber-200 pt-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <strong>Timetable rows</strong>
                  <button type="button" disabled={!layoutReady || layoutSaving} onClick={() => openRowEditor(periodRows.length - 1, 'add')}
                    className="rounded bg-emerald-700 px-3 py-1.5 text-white disabled:opacity-50">Add row</button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {periodRows.map((row, index) => <button key={row.id || index} type="button" disabled={!layoutReady || layoutSaving}
                    onClick={() => openRowEditor(index)} className="flex items-center gap-1 rounded border border-amber-300 bg-white px-2 py-1 disabled:opacity-50">
                    <Edit3 className="h-3 w-3" /> {row.time}{row.type === 'break' ? ` · ${row.label}` : ''}
                  </button>)}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Main Weekly Timetable Grid Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse border-2 border-black text-center text-xs font-semibold">
            
            {/* Header Row */}
            <thead>
              <tr className="bg-[#fce5cd] text-black divide-x-2 divide-black border-b-2 border-black text-[11px] font-black uppercase">
                <th className="py-2.5 px-3 w-36 tracking-wider">
                  <div className="flex items-center justify-center gap-1">
                    <span>TIMINGS</span>
                    {isAdmin && (
                      <span className="text-[9px] text-blue-700 font-mono font-bold print:hidden" title="Click ✏️ next to any timing below to edit">
                        [✏️]
                      </span>
                    )}
                  </div>
                </th>
                {days.map(d => (
                  <th key={d} className="py-2.5 px-3 tracking-wider">{d}</th>
                ))}
              </tr>
            </thead>

            {/* Timetable Rows */}
            <tbody className="divide-y-2 divide-black">
              {periodRows.map((row, idx) => {
                
                // Break Rows (Tea Break / Lunch Break)
                if (row.type === 'break') {
                  const labSubjects = legendSubjects.filter(subj =>
    /\blab\b|laboratory/i.test(`${subj.title || ''} ${subj.code || ''}`)
  );

  return (
                    <tr key={row.id || idx} className="bg-[#fff2cc] border-y-2 border-black">
                      <td className="py-2 px-2 text-[10px] font-mono font-bold text-slate-800 border-r-2 border-black group relative">
                        {editingTimingIdx === idx ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={timingInput}
                              onChange={(e) => setTimingInput(e.target.value)}
                              className="w-20 px-1 py-0.5 text-[10px] border border-black rounded font-mono"
                            />
                            <button
                              onClick={() => handleSaveTiming(idx)}
                              className="text-[9px] bg-emerald-600 text-white px-1.5 py-0.5 rounded font-bold"
                            >
                              ✓
                            </button>
                            <button
                              onClick={() => setEditingTimingIdx(null)}
                              className="text-[9px] text-slate-500 hover:text-black px-1"
                            >
                              ✕
                            </button>
                          </div>
                        ) : (
                          <div
                            onClick={() => {
                              if (isAdmin) {
                                openRowEditor(idx);
                              }
                            }}
                            className={`flex items-center justify-between ${isAdmin ? 'cursor-pointer hover:bg-amber-100/70 p-0.5 rounded' : ''}`}
                            title={isAdmin ? "Click to edit break timing" : ""}
                          >
                            <span>{row.time}</span>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openRowEditor(idx);
                                }}
                                className="text-blue-700 hover:text-blue-900 ml-1 print:hidden p-0.5"
                                title="Edit break timing"
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td
                        colSpan={6}
                        className="py-1.5 text-center font-black text-rose-700 tracking-widest text-xs uppercase"
                      >
                        {row.label}
                      </td>
                    </tr>
                  );
                }

                // Regular Lecture Periods (Fully Editable Timings)
                const labSubjects = legendSubjects.filter(subj =>
    /\blab\b|laboratory/i.test(`${subj.title || ''} ${subj.code || ''}`)
  );

  return (
                  <tr key={row.id || idx} className="divide-x-2 divide-black hover:bg-slate-50 transition-colors">
                    
                    {/* Timing Column (Click ✏️ or cell to edit period timing directly) */}
                    <td className="py-3 px-2 font-mono font-bold text-[11px] bg-[#f9fafb] text-slate-800 whitespace-nowrap group relative">
                      {editingTimingIdx === idx ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={timingInput}
                            onChange={(e) => setTimingInput(e.target.value)}
                            className="w-24 px-1 py-0.5 text-[10px] border border-black rounded font-mono"
                          />
                          <button
                            onClick={() => handleSaveTiming(idx)}
                            className="text-[9px] bg-emerald-600 text-white px-1.5 py-0.5 rounded font-bold"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setEditingTimingIdx(null)}
                            className="text-[9px] text-slate-500 hover:text-black px-1"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <div
                          onClick={() => {
                            if (isAdmin) {
                              openRowEditor(idx);
                            }
                          }}
                          className={`flex items-center justify-between ${isAdmin ? 'cursor-pointer hover:bg-amber-100/70 p-0.5 rounded' : ''}`}
                          title={isAdmin ? "Click to edit period timing" : ""}
                        >
                          <span>{row.label}</span>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openRowEditor(idx);
                              }}
                              className="text-blue-700 hover:text-blue-900 ml-1.5 print:hidden p-0.5"
                              title="Edit period timing"
                            >
                              <Edit3 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>

                    {/* Day Cells (Mon - Sat) */}
                    {days.map(d => {
                      const slot = findSlot(d, row.time);
                      const getSlotCourseKey = (s) => (s?.course?._id || s?.course || s?.course?.code || '').toString();
                      const currentCourseKey = getSlotCourseKey(slot);

                      // Skip rendering if merged into the previous consecutive period row on the same day
                      if (idx > 0 && periodRows[idx - 1]?.type === 'period' && currentCourseKey) {
                        const prevSlot = findSlot(d, periodRows[idx - 1].time);
                        if (prevSlot && getSlotCourseKey(prevSlot) === currentCourseKey) {
                          return null;
                        }
                      }

                      // Merge consecutive same-subject periods on the same day (not crossing break rows)
                      let spanCount = 1;
                      if (currentCourseKey) {
                        while (
                          idx + spanCount < periodRows.length &&
                          periodRows[idx + spanCount]?.type === 'period'
                        ) {
                          const nextSlot = findSlot(d, periodRows[idx + spanCount].time);
                          if (nextSlot && getSlotCourseKey(nextSlot) === currentCourseKey) {
                            spanCount++;
                          } else {
                            break;
                          }
                        }
                      }

                      const mergedTimeRange = spanCount > 1
                        ? `${parseSlotTimes(row.time)?.rawStart || row.time.split('-')[0].trim()} - ${parseSlotTimes(periodRows[idx + spanCount - 1].time)?.rawEnd || periodRows[idx + spanCount - 1].time.split('-')[1]?.trim() || ''}`
                        : null;

                      const shortCode = getCourseShortCode(slot);
                      const isMiniProject = shortCode.includes('Mini Project');
                      const isLab = shortCode.includes('LAB');
                      const slotTeacherId = slot?.teacher?._id || slot?.teacher;
                      const isMyAssignment = Boolean(highlightTeacherId && slotTeacherId?.toString() === highlightTeacherId.toString());

                      const cellKey = `${d}_${row.time}`;
                      const isDragOver = dragOverCell === cellKey;

                      return (
                        <td
                          key={d}
                          rowSpan={spanCount > 1 ? spanCount : undefined}
                          onClick={() => handleCellClick(d, row.time)}
                          draggable={isAdmin && Boolean(slot)}
                          onDragStart={(e) => {
                            if (!isAdmin || !slot) return;
                            e.dataTransfer.effectAllowed = 'copyMove';
                            e.dataTransfer.setData('application/json', JSON.stringify({
                              type: 'slot',
                              slotId: slot._id,
                              courseId: slot.course?._id || slot.course || '',
                              code: slot.course?.code || '',
                              teacherId: slot.teacher?._id || slot.teacher || '',
                              classroom: slot.classroom || ''
                            }));
                          }}
                          onDragOver={(e) => {
                            if (!isAdmin) return;
                            e.preventDefault();
                            if (dragOverCell !== cellKey) setDragOverCell(cellKey);
                          }}
                          onDragLeave={() => {
                            if (dragOverCell === cellKey) setDragOverCell(null);
                          }}
                          onDrop={(e) => handleDropOnCell(e, d, row.time)}
                          className={`py-2 px-2 h-14 relative align-middle transition-all group ${
                            isAdmin ? 'cursor-pointer hover:bg-amber-100/60' : ''
                          } ${
                            isDragOver ? 'ring-2 ring-inset ring-[#00a896] bg-teal-50' : ''
                          } ${
                            isMyAssignment ? 'bg-emerald-100 ring-inset ring-2 ring-emerald-500' :
                              isLab ? 'bg-[#e6f4ea]' : isMiniProject ? 'bg-[#fce8e6]' : ''
                          }`}
                        >
                          {slot ? (
                            <div className="flex flex-col items-center justify-center leading-tight">
                              <span className="font-extrabold text-slate-900 text-xs">
                                {shortCode}
                              </span>
                              {mergedTimeRange && (
                                <span className="text-[9px] font-mono font-bold text-indigo-800 bg-indigo-100 px-1.5 py-0.2 rounded mt-0.5">
                                  {mergedTimeRange}
                                </span>
                              )}
                              {slot.teacher?.name && (
                                <span className="text-[10px] text-slate-600 font-medium mt-0.5">
                                  {slot.teacher.name.split(' ').slice(0, 2).join(' ')}
                                </span>
                              )}
                              {isMyAssignment && (
                                <span className="text-[8px] uppercase font-black tracking-wide text-emerald-800">My assignment</span>
                              )}
                              {slot.classroom && (
                                <span className="text-[9px] font-mono text-emerald-800 bg-emerald-100 px-1 rounded mt-0.5">
                                  {slot.classroom.replace('Class Room: ', '')}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-300 text-xs font-mono">
                              {isAdmin ? <Plus className="w-3.5 h-3.5 mx-auto opacity-0 group-hover:opacity-100 text-amber-600 transition-opacity" /> : '—'}
                            </span>
                          )}

                          {isAdmin && slot && (
                            <div className="absolute top-1 right-1 flex gap-1 print:hidden" draggable={false} onDragStart={e => e.preventDefault()}>
                              <button type="button" title="Edit slot" aria-label="Edit slot" onClick={e => { e.stopPropagation(); handleCellClick(d, row.time); }} className="text-slate-500 hover:text-amber-700"><Edit3 className="w-3 h-3" /></button>
                              <button type="button" title="Switch subject" aria-label="Switch subject" onClick={e => {
                                e.stopPropagation();
                                chooseSlotToSwitch(slot);
                              }} className="text-blue-600 hover:text-blue-800"><ArrowLeftRight className="w-3 h-3" /></button>
                              <button type="button" title="Delete slot" aria-label="Delete slot" onClick={e => {
                                e.stopPropagation();
                                setSlotDialog({ type: 'delete', block: getContinuationBlock(slot) });
                              }} className="text-red-600 hover:text-red-800"><Trash2 className="w-3 h-3" /></button>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Legend: Subject, Faculty & Lab Allocation Table (Directly assign teachers right here!) */}
        <div className="mt-4 border-2 border-black text-xs font-medium divide-y-2 divide-black">
          
          {/* Header Row */}
          <div className="grid grid-cols-12 font-extrabold uppercase bg-[#e1edf7] divide-x-2 divide-black text-center text-[11px] py-1.5">
            <div className="col-span-4">Subject [Code]</div>
            <div className="col-span-2">Faculty (Assigned Here)</div>
            <div className="col-span-4">Subject [Code]</div>
            <div className="col-span-2">Faculty (Assigned Here)</div>
          </div>

          {/* Dynamic 2-column Grid of Courses & Assigned Faculty */}
          {Array.from({ length: Math.max(4, Math.ceil(legendSubjects.length / 2)) }, (_, row) => {
            const i = row * 2;
            const left = legendSubjects[i];
            const right = legendSubjects[i + 1];

            const renderFacultyCell = (subj) => {
              if (!subj) return <span>—</span>;
              return (
                <span className="text-[10px] font-bold uppercase">{getLegendTeacherName(subj)}</span>
              );
            };

            const renderDraggableSubject = (subj) => {
              if (!subj) return <span>—</span>;
              const course = getCourseForCode(subj.code);
              const activeTeacherId = getAssignedTeacherId(course?._id);

              const labSubjects = legendSubjects.filter(subj =>
    /\blab\b|laboratory/i.test(`${subj.title || ''} ${subj.code || ''}`)
  );

  return (
                <div
                  draggable={isAdmin}
                  onDragStart={(e) => {
                    if (!isAdmin) return;
                    e.dataTransfer.effectAllowed = 'copy';
                    e.dataTransfer.setData('application/json', JSON.stringify({
                      type: 'subject',
                      code: subj.code,
                      courseId: course?._id || '',
                      teacherId: activeTeacherId || ''
                    }));
                  }}
                  title={isAdmin ? 'Drag onto any timetable slot above to assign' : undefined}
                  className={isAdmin ? 'cursor-grab active:cursor-grabbing hover:text-[#007a6e] transition-colors flex items-center gap-1.5' : ''}
                >
                  {isAdmin && <span className="text-[10px] text-slate-400 print:hidden">⠿</span>}
                  <span>{subj.title} [{subj.displayCode || subj.code}] {subj.credits}</span>
                </div>
              );
            };

            const labSubjects = legendSubjects.filter(subj =>
    /\blab\b|laboratory/i.test(`${subj.title || ''} ${subj.code || ''}`)
  );

  return (
              <div key={i} className={`grid grid-cols-12 divide-x-2 divide-black py-1.5 px-2 text-[11px] ${i % 4 === 0 ? 'bg-white' : 'bg-slate-50'}`}>
                
                {/* Left Subject */}
                <div className="col-span-4 pl-1 flex items-center">
                  {renderDraggableSubject(left)}
                </div>

                {/* Left Faculty (Editable inline by Admin for all courses) */}
                <div className="col-span-2 font-bold pl-1 uppercase text-slate-900 flex items-center">
                  {renderFacultyCell(left)}
                </div>

                {/* Right Subject */}
                <div className="col-span-4 pl-1 flex items-center">
                  {renderDraggableSubject(right)}
                </div>

                {/* Right Faculty (Editable inline by Admin for all courses, including Salesforce) */}
                <div className="col-span-2 font-bold pl-1 uppercase text-slate-900 flex items-center">
                  {renderFacultyCell(right)}
                </div>
              </div>
            );
          })}

          {/* Lab assignments at the bottom — 3 faculty assignable per lab */}
          <div className="grid grid-cols-12 font-extrabold uppercase bg-[#bfe2f7] divide-x-2 divide-black text-center text-[10px] py-1.5 border-t-2 border-black items-center">
            <div className="col-span-2">Division/Batch</div>
            <div className="col-span-3">Lab Name</div>
            <div className="col-span-2">Lab Number</div>
            <div className="col-span-5">Assigned Faculty</div>
          </div>

          {labSubjects.length === 0 ? (
            <div className="py-3 px-3 text-center text-[11px] text-slate-500 bg-white">
              No lab subjects configured for Division {division} yet. Add a subject with &ldquo;Lab&rdquo; in its name to display it here.
            </div>
          ) : (
            labSubjects.map((lab, idx) => {
              const saved = labAssignments[lab.code] || {};
              const course = getCourseForCode(lab.code);
              const batchValue = saved.batch ?? `${division}1 / ${division}2 / ${division}3`;
              const labNumberValue = saved.labNumber ?? `Lab-${idx + 1}`;
              const teacherNamesDisplay = getLegendTeacherName(lab);

              return (
                <div
                  key={lab.code || idx}
                  className={`grid grid-cols-12 divide-x-2 divide-black py-1.5 px-2 text-[10.5px] items-center ${
                    idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'
                  }`}
                >
                  <div className="col-span-2 text-center font-bold pr-1">
                    {isAdmin ? (
                      <input
                        type="text"
                        value={batchValue}
                        onChange={(e) => updateLabAssignment(lab.code, { batch: e.target.value })}
                        className="w-full text-center bg-amber-50 border border-slate-300 rounded px-1 py-0.5 text-[10px] font-bold text-slate-900 print:hidden"
                      />
                    ) : null}
                    <span className={isAdmin ? 'hidden print:inline' : ''}>{batchValue}</span>
                  </div>
                  <div className="col-span-3 pl-2 pr-1 font-semibold">
                    <span>{lab.shortName || lab.title} [{lab.displayCode || lab.code}]</span>
                  </div>
                  <div className="col-span-2 font-mono font-bold text-center px-1">
                    {isAdmin ? (
                      <input
                        type="text"
                        value={labNumberValue}
                        onChange={(e) => updateLabAssignment(lab.code, { labNumber: e.target.value })}
                        className="w-full text-center bg-amber-50 border border-slate-300 rounded px-1 py-0.5 text-[10px] font-mono font-bold text-slate-900 print:hidden"
                      />
                    ) : null}
                    <span className={isAdmin ? 'hidden print:inline' : ''}>{labNumberValue}</span>
                  </div>
                  <div className="col-span-5 font-bold pl-2">
                    <span className="text-[10px] uppercase">{teacherNamesDisplay}</span>
                  </div>
                </div>
              );
            })
          )}

        </div>

        {/* Footer Note */}
        <div className="mt-2 text-right text-[10px] text-slate-500 font-mono">
          * Authorized by Institutional Academic Dean & Timetable Committee • Generated via MetricsEdu
        </div>
        </div>
      </div>

      {isAdmin && rowEditor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label="Timetable row editor">
          <form onSubmit={saveRowEditor} className="w-full max-w-md space-y-4 rounded-2xl border border-[#133966] bg-[#071b34] p-5 text-white shadow-xl">
            <h3 className="flex items-center gap-2 text-base font-bold"><Edit3 className="h-4 w-4 text-[#00C49F]" />{rowEditor.mode === 'edit' ? 'Edit timetable row' : 'Add timetable row'}</h3>
            {rowEditor.mode === 'add' && <label className="block text-xs text-slate-300">Insert position
              <select value={rowEditor.position} onChange={e => setRowEditor({ ...rowEditor, position: e.target.value })} className="mt-1 w-full rounded-lg bg-[#040d1a] p-2 text-white">
                <option value="before">Before selected row</option><option value="after">After selected row</option>
              </select>
            </label>}
            <label className="block text-xs text-slate-300">Row type
              <select value={rowEditor.type} onChange={e => setRowEditor({ ...rowEditor, type: e.target.value })} className="mt-1 w-full rounded-lg bg-[#040d1a] p-2 text-white">
                <option value="period">Class period</option><option value="break">Break</option>
              </select>
            </label>
            <label className="block text-xs text-slate-300">Time range
              <input required value={rowEditor.time} placeholder="02:45-03:40" onChange={e => setRowEditor({ ...rowEditor, time: e.target.value })} className="mt-1 w-full rounded-lg bg-[#040d1a] p-2 text-white" />
            </label>
            {rowEditor.type === 'break' && <label className="block text-xs text-slate-300">Break name
              <input required value={rowEditor.label} placeholder="Tea break" onChange={e => setRowEditor({ ...rowEditor, label: e.target.value })} className="mt-1 w-full rounded-lg bg-[#040d1a] p-2 text-white" />
            </label>}
            {rowEditor.error && <p role="alert" className="text-xs text-rose-300">{rowEditor.error}</p>}
            <div className="flex flex-wrap gap-2 text-xs font-bold">
              {rowEditor.mode === 'edit' && <>
                <button type="button" onClick={() => openRowEditor(rowEditor.index, 'add')} className="rounded-lg border border-[#00a896] px-3 py-2 text-[#00C49F]">Add row</button>
                <button type="button" disabled={periodRows.length <= 1 || layoutSaving} onClick={removeEditedRow} className="rounded-lg border border-rose-500 px-3 py-2 text-rose-300 disabled:opacity-40">Remove row</button>
              </>}
              <button type="button" onClick={() => setRowEditor(null)} className="ml-auto rounded-lg border border-[#133966] px-3 py-2 text-slate-300">Cancel</button>
              <button type="submit" disabled={layoutSaving} className="rounded-lg bg-[#00C49F] px-3 py-2 text-[#040d1a] disabled:opacity-50">{layoutSaving ? 'Saving...' : 'Save row'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Admin Slot Edit Modal with Proper Conflict & 15-min Break Validation */}
      {slotDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 print:hidden" role="dialog" aria-modal="true" aria-label="Timetable slot action">
          <div className="w-full max-w-md rounded-2xl border border-[#133966] bg-[#071b34] p-5 shadow-xl">
            <h3 className="text-base font-bold text-white">{slotDialog.type === 'choose' || slotDialog.type === 'switch' ? 'Switch subjects' : slotDialog.type === 'chooseMove' || slotDialog.type === 'move' ? 'Move subject' : slotDialog.type === 'delete' ? 'Delete subject slot' : slotDialog.type === 'replace' ? 'Replace subject' : 'Timetable notice'}</h3>
            {slotDialog.type === 'chooseMove' && <>
              <p className="mt-2 text-xs text-slate-300">Choose which scheduled class to move to {dayAbbrMap[slotDialog.day]}, {slotDialog.timeSlot}.</p>
              <div className="mt-3 max-h-64 space-y-2 overflow-y-auto">
                {slotDialog.blocks.map(block => <button key={block[0]._id} type="button" onClick={() => prepareSlotMove(block[0], slotDialog.day, slotDialog.timeSlot)}
                  className="block w-full rounded-lg border border-[#133966] px-3 py-2 text-left text-xs text-white hover:border-[#00a896]">{block[0].day} · {block[0].timeSlot}</button>)}
              </div>
            </>}
            {slotDialog.type === 'choose' && <>
              <p className="mt-2 text-xs text-slate-300">Move {slotDialog.source.course?.title || 'this subject'} to an empty period or switch with another class.</p>
              <label className="mt-3 block text-xs font-bold text-slate-300">Move to empty period
                <select defaultValue="" onChange={e => { const destination = slotDialog.emptyPeriods[Number(e.target.value)]; if (destination) prepareSlotMove(slotDialog.source, destination.day, destination.timeSlot); }}
                  className="mt-1 w-full rounded-lg border border-[#133966] bg-[#040d1a] px-3 py-2 text-xs text-white">
                  <option value="" disabled>Select a day and period</option>
                  {slotDialog.emptyPeriods.map((period, index) => <option key={`${period.day}-${period.timeSlot}`} value={index}>{period.day} · {period.timeSlot}</option>)}
                </select>
              </label>
              <p className="mt-3 text-xs font-bold text-slate-300">Switch with an occupied class</p>
              <div className="mt-3 max-h-64 space-y-2 overflow-y-auto">
                {slotDialog.blocks.length ? slotDialog.blocks.map(block => <button key={block[0]._id} type="button" onClick={() => confirmSlotSwitch(slotDialog.source, block[0])}
                  className="block w-full rounded-lg border border-[#133966] px-3 py-2 text-left text-xs text-white hover:border-[#00a896]">
                  {block[0].course?.title || block[0].course?.code || 'Subject'} · {block[0].day} · {block[0].timeSlot}
                </button>) : <p className="text-xs text-slate-400">No other classes are available to switch.</p>}
              </div>
            </>}
            {slotDialog.type === 'switch' && <p className="mt-2 whitespace-pre-line text-xs text-slate-300">
              Switch {slotDialog.first[0].course?.title || 'the first subject'} ({slotDialog.first[0].day}, {slotDialog.first[0].timeSlot}) with {slotDialog.second[0].course?.title || 'the second subject'} ({slotDialog.second[0].day}, {slotDialog.second[0].timeSlot})?{slotDialog.durationWarning}
            </p>}
            {slotDialog.type === 'move' && <p className="mt-2 text-xs text-slate-300">Move {slotDialog.source.course?.title || 'this subject'} from {slotDialog.source.day}, {slotDialog.source.timeSlot} to {slotDialog.day}, {slotDialog.timeSlot}? Press Save on the timetable to apply.</p>}
            {slotDialog.type === 'delete' && <p className="mt-2 text-xs text-slate-300">Delete {slotDialog.block[0].course?.title || 'this subject'} on {slotDialog.block[0].day} at {slotDialog.block[0].timeSlot}{slotDialog.block.length > 1 ? ` and its ${slotDialog.block.length - 1} continuation period(s)` : ''}? Press Save on the timetable to apply.</p>}
            {slotDialog.type === 'replace' && <p className="mt-2 text-xs text-slate-300">Replace {slotDialog.target.course?.title || 'this subject'} with {slotDialog.course.title || slotDialog.course.code}?</p>}
            {slotDialog.type === 'notice' && <p className="mt-2 text-xs text-slate-300">{slotDialog.message}</p>}
            <div className="mt-4 flex justify-end gap-3">
              <button type="button" onClick={() => setSlotDialog(null)} className="rounded-lg border border-[#133966] px-3 py-2 text-xs text-slate-300">{['choose', 'chooseMove', 'notice'].includes(slotDialog.type) ? 'Close' : 'Cancel'}</button>
              {['switch', 'move', 'delete', 'replace'].includes(slotDialog.type) && <button type="button" className={`rounded-lg px-3 py-2 text-xs font-bold ${slotDialog.type === 'delete' ? 'bg-red-600 text-white' : 'bg-[#00a896] text-[#040d1a]'}`} onClick={() => {
                if (slotDialog.type === 'switch') onSwapSlots?.(slotDialog.first, slotDialog.second);
                if (slotDialog.type === 'move') onMoveSlots?.(slotDialog.moves);
                if (slotDialog.type === 'delete') onDeleteSlot?.(slotDialog.block);
                if (slotDialog.type === 'replace') {
                  const { target, course, payload, day } = slotDialog;
                  setEditingSlot(target);
                  setModalDay(day);
                  setModalSlot(target.timeSlot);
                  setModalClassroom(target.classroom || classroom);
                  setModalCourseId(course._id);
                  setModalError('');
                }
                setSlotDialog(null);
              }}>{slotDialog.type === 'switch' ? 'Switch' : slotDialog.type === 'move' ? 'Move' : slotDialog.type === 'delete' ? 'Delete' : 'Continue'}</button>}
            </div>
          </div>
        </div>
      )}

      {switchCandidates && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 print:hidden" role="dialog" aria-modal="true" aria-label="Choose a class to switch">
          <div className="w-full max-w-md rounded-2xl border border-[#133966] bg-[#071b34] p-5 shadow-xl">
            <h3 className="text-base font-bold text-white">Choose a class to switch</h3>
            <p className="mt-1 text-xs text-slate-300">This subject has several scheduled classes. Select the one to switch with {switchCandidates.target.course?.title || 'the selected slot'}.</p>
            <div className="mt-4 space-y-2 max-h-64 overflow-y-auto">
              {switchCandidates.blocks.map(block => (
                <button key={block[0]._id} type="button" onClick={() => { const target = switchCandidates.target; setSwitchCandidates(null); confirmSlotSwitch(block[0], target); }}
                  className="block w-full rounded-lg border border-[#133966] px-3 py-2 text-left text-xs text-white hover:border-[#00a896]">
                  {block[0].day} · {block[0].timeSlot}{block.length > 1 ? ` · ${block.length} periods` : ''}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setSwitchCandidates(null)} className="mt-4 text-xs font-bold text-slate-300">Cancel</button>
          </div>
        </div>
      )}

      {editingSlot && (
        <div className="fixed inset-0 z-50 bg-[#040d1a]/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#071b34] border border-[#133966] rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-2xl text-white max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#133966] mb-4">
              <div className="flex items-center gap-2">
                <Edit3 className="w-5 h-5 text-[#00C49F]" />
                <h3 className="text-base font-bold text-white">
                  {editingSlot?.isNew ? 'Assign Lecture Slot' : 'Edit Lecture Slot'}
                </h3>
              </div>
              <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded-full bg-[#00a896]/20 text-[#00C49F]">
                Div {division} • {modalDay}
              </span>
            </div>

            {/* Error Message Alert (Conflict & Break Violation) */}
            {modalError && (
              <div className="p-3 mb-4 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-200 text-xs font-medium flex items-start gap-2 shadow-sm">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div className="leading-snug">{modalError}</div>
              </div>
            )}

            <form onSubmit={handleSaveModal} className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="text-slate-300 font-bold block mb-1">Day of Week</label>
                  <select
                    value={modalDay}
                    onChange={(e) => { setModalDay(e.target.value); setModalError(''); }}
                    className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2 text-white focus:outline-none"
                  >
                    {fullDays.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-slate-300 font-bold block mb-1">Time Period (Editable)</label>
                  <input
                    type="text"
                    value={modalSlot}
                    onChange={(e) => { setModalSlot(e.target.value); setModalError(''); }}
                    placeholder="e.g. 08:30-09:25"
                    className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2 text-white font-mono focus:outline-none focus:border-[#00a896]"
                  />
                </div>
              </div>

              {/* Subject / Course — shows inline conflict hint if already in same row/col */}
              <div>
                <label className="text-xs text-slate-300 font-bold block mb-1">Assigned Subject / Course</label>
                <select
                  value={modalCourseId}
                  onChange={(e) => { setModalCourseId(e.target.value); setModalError(''); }}
                  className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none font-medium"
                >
                  {coursesForDivision.map(c => {
                    const rowColConflict = getCourseConflictReason(c._id, modalDay, modalSlot, editingSlot?._id);
                    const labSubjects = legendSubjects.filter(subj =>
    /\blab\b|laboratory/i.test(`${subj.title || ''} ${subj.code || ''}`)
  );

  return (
                      <option key={c._id} value={c._id} disabled={!!rowColConflict} style={{ color: rowColConflict ? '#f87171' : undefined }}>
                        {rowColConflict ? `🚫 ${c.code} – already used (row/col conflict)` : `${c.code} - ${c.title}`}
                      </option>
                    );
                  })}
                </select>
                {/* Live row/col conflict hint below the dropdown */}
                {(() => {
                  const hint = getCourseConflictReason(modalCourseId, modalDay, modalSlot, editingSlot?._id);
                  return hint ? (
                    <p className="mt-1 text-[10px] text-rose-400 flex items-start gap-1 leading-snug">
                      <AlertCircle className="w-3 h-3 shrink-0 mt-0.5" />
                      {hint.replace('❌ ', '')}
                    </p>
                  ) : null;
                })()}
              </div>

              {/* Classroom Allocation */}
              <div>
                <label className="text-xs text-slate-300 font-bold block mb-1">Allocated Classroom / Lab</label>
                <input
                  type="text"
                  value={modalClassroom}
                  onChange={(e) => setModalClassroom(e.target.value)}
                  placeholder="e.g. Class Room: AS-11"
                  className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2 text-xs text-white focus:outline-none font-mono"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#133966]">
                <button
                  type="button"
                  onClick={() => setEditingSlot(null)}
                  className="px-4 py-2 rounded-xl text-xs text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] text-xs font-bold shadow-md hover:opacity-95"
                >
                  Save Slot
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
