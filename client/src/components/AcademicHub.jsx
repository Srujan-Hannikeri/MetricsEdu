import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Megaphone, BookOpen, FileText, Trash2, Upload, Plus, RefreshCw, Download, Check, Award, CheckCircle2, XCircle, Users, X, Clock } from 'lucide-react';
import { api } from '../services/api';

const extensionWindowMs = 5 * 24 * 60 * 60 * 1000;
const quizLocked = (post, now = Date.now()) => Boolean(post?.deadlineAt && now >= new Date(post.deadlineAt).getTime());
const canExtendQuiz = (post, now) => {
  const original = post.originalDeadlineAt || post.deadlineAt;
  return !original || (quizLocked(post, now) && now < new Date(original).getTime() + extensionWindowMs);
};
const localDateTime = date => {
  const d = new Date(date);
  return `${dateValue(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const dateValue = (date) => {
  const value = new Date(date);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
};
const formatEventDate = (date) => new Date(`${String(date).slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, {
  day: 'numeric', month: 'short', year: 'numeric'
});
const calendarDataCache = { owner: null, events: null, semesters: null, timestamp: 0 };
const categoryLabels = { event: 'Campus event', exam: 'Exam', holiday: 'Holiday', academic_term: 'Academic Term' };
const eventGroupKey = event => JSON.stringify([
  event.title?.trim().toLowerCase(),
  event.description?.trim(),
  event.category,
  dateValue(event.startDate),
  dateValue(event.endDate),
  event.branch || '',
  event.standard || '',
  event.pucYear || '',
  event.pucDept || '',
  event.division || ''
]);
const eventCohortLabel = event => {
  const branch = event.branch ? ` · ${event.branch}` : '';
  if (event.semester) return `Semester ${event.semester}${branch}`;
  if (event.standard) return event.standard;
  if (event.pucYear) return `${event.pucYear}${event.pucDept ? ` · ${event.pucDept}` : ''}`;
  return branch ? `All semesters${branch}` : 'Institution-wide';
};
const groupEvents = events => {
  const groups = new Map();
  const identity = event => JSON.stringify([
    event.title?.trim().toLowerCase(), event.description?.trim() || '',
    dateValue(event.startDate), dateValue(event.endDate), event.branch || '',
    event.semester || '', event.standard || '', event.pucYear || '', event.pucDept || '', event.division || ''
  ]);
  const examIdentities = new Set(events.filter(event => event.category === 'exam').map(identity));
  events.forEach(original => {
    // Older duplicate campus events can share the exact identity of an exam.
    const event = original.category === 'event' && examIdentities.has(identity(original))
      ? { ...original, category: 'exam' } : original;
    const key = eventGroupKey(event);
    const group = groups.get(key);
    if (group) {
      group._ids.push(event._id);
      group._cohorts.push(event);
    } else {
      groups.set(key, { ...event, _ids: [event._id], _cohorts: [event] });
    }
  });
  return [...groups.values()].map(group => {
    const cohortLabels = [...new Set(group._cohorts.map(eventCohortLabel))];
    const semesters = group._cohorts
      .map(event => Number(event.semester))
      .filter(Number.isFinite);
    const cohort = semesters.length
      ? `Semester${new Set(semesters).size > 1 ? 's' : ''} ${[...new Set(semesters)].sort((a, b) => a - b).join(', ')}${group.branch ? ` · ${group.branch}` : ''}`
      : cohortLabels.join(', ');
    return { ...group, cohort };
  });
};
const adminCohortValue = cohort => {
  if (cohort.semester) return `semester:${cohort.semester}`;
  if (cohort.standard) return `standard:${cohort.standard}`;
  if (cohort.pucYear) return `pucYear:${cohort.pucYear}`;
  return 'all';
};
const matchesEventCohort = (item, cohortValue) => {
  const separatorIndex = cohortValue.indexOf(':');
  if (separatorIndex < 0) return true;
  const selectedField = cohortValue.slice(0, separatorIndex);
  const field = selectedField === 'semester' ? 'semester' : selectedField;
  const value = cohortValue.slice(separatorIndex + 1);
  return !item[field] || String(item[field]) === value;
};
const matchesSemesterCohort = (semester, cohortValue) => {
  const separatorIndex = cohortValue.indexOf(':');
  if (separatorIndex < 0) return true;
  const selectedField = cohortValue.slice(0, separatorIndex);
  const field = selectedField === 'semester' ? 'semesterNumber' : selectedField;
  return String(semester[field] ?? '') === cohortValue.slice(separatorIndex + 1);
};

const EMPTY_EVENT = {
  title: '', description: '', category: 'event',
  startDate: dateValue(new Date()), endDate: dateValue(new Date())
};
const createEmptyQuestion = () => ({ prompt: '', options: ['', ''], correctAnswerIndex: 0 });

const classFields = type => type === 'school' ? ['standard', 'division']
  : type === 'pu_college' ? ['pucDept', 'pucYear', 'division'] : ['branch', 'semester', 'division'];
const classFieldLabels = { branch: 'Branch', semester: 'Semester', division: 'Division', standard: 'Standard', pucYear: 'PUC year', pucDept: 'Department' };
const courseField = (course, field) => field === 'division' ? course?.section || 'All divisions' : course?.[field];
const matchesClassFilters = (course, filters) => Object.entries(filters).every(([field, value]) =>
  !value || String(courseField(course, field) ?? '') === value);

function ClassFilters({ type, courses, config, values, onChange, targeting = false }) {
  const fields = classFields(type);
  const configured = { branch: config?.branches, semester: config?.semesters, standard: config?.standards,
    pucYear: config?.pucYears, pucDept: config?.pucDepts, division: config ? ['A', 'B', 'C', 'D', 'E', 'F'] : null };
  return <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3 md:col-span-2">
    {fields.map((field, index) => {
      const prior = Object.fromEntries(fields.slice(0, index).filter(key => values[key]).map(key => [key, values[key]]));
      const available = courses.filter(course => matchesClassFilters(course, prior));
      const options = [...new Set([...(configured[field] || []).map(String), ...available.map(course => courseField(course, field)).filter(value => value != null && value !== '').map(String)])];
      if (field === 'semester') options.sort((a, b) => Number(a) - Number(b));
      return <label key={field} className="flex min-w-0 flex-col gap-1 text-xs font-semibold text-slate-300">
        {classFieldLabels[field]}
        <select value={values[field] || ''} onChange={event => {
          const next = { ...values, [field]: event.target.value };
          fields.slice(index + 1).forEach(key => { delete next[key]; });
          onChange(next);
        }} className="w-full min-w-0 rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white">
          <option value="">{targeting ? `Select ${classFieldLabels[field].toLowerCase()}` : `All ${classFieldLabels[field].toLowerCase()}${field === 'semester' || field === 'division' || field === 'branch' || field === 'standard' ? 's' : ''}`}</option>
          {options.map(value => <option key={value} value={value}>{field === 'semester' ? `Semester ${value}` : value}</option>)}
        </select>
      </label>;
    })}
  </div>;
}

export default function AcademicHub({ user, adminCohort = {}, page = 'calendar' }) {
  const [events, setEvents] = useState([]);
  const [semesterDates, setSemesterDates] = useState([]);
  const [scheduledListCohort, setScheduledListCohort] = useState(() => adminCohortValue(adminCohort));
  const [posts, setPosts] = useState([]);
  const [courses, setCourses] = useState([]);
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selectedDate, setSelectedDate] = useState(dateValue(new Date()));
  const [eventForm, setEventForm] = useState(EMPTY_EVENT);
  const [editingEvent, setEditingEvent] = useState(null);
  const [eventEditError, setEventEditError] = useState('');
  const [eventEditSaving, setEventEditSaving] = useState(false);
  const [selectedEventCohort, setSelectedEventCohort] = useState('all');
  const [eventTarget, setEventTarget] = useState(() => {
    if (adminCohort.semester) return `semester:${adminCohort.semester}`;
    if (adminCohort.standard) return `standard:${adminCohort.standard}`;
    if (adminCohort.pucYear) return `pucYear:${adminCohort.pucYear}`;
    return 'all';
  });
  const [examTargets, setExamTargets] = useState(() => {
    if (adminCohort.semester) return [`semester:${adminCohort.semester}`];
    if (adminCohort.standard) return [`standard:${adminCohort.standard}`];
    if (adminCohort.pucYear) return [`pucYear:${adminCohort.pucYear}`];
    return [];
  });
  const [examDropdownOpen, setExamDropdownOpen] = useState(false);
  const examDropdownRef = useRef(null);

  useEffect(() => {
    if (!examDropdownOpen) return;
    const handleOutsideClick = (e) => {
      if (examDropdownRef.current && !examDropdownRef.current.contains(e.target)) {
        setExamDropdownOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setExamDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [examDropdownOpen]);
  const [selectedSubjectId, setSelectedSubjectId] = useState('all');
  const [postForm, setPostForm] = useState({
    type: 'announcement', title: '', body: '', courseId: '',
    durationMinutes: 10, deadlineAt: '',
    questions: [createEmptyQuestion()]
  });
  const [attachment, setAttachment] = useState(null);
  const [announcementFilter, setAnnouncementFilter] = useState('all');
  const [classFilters, setClassFilters] = useState({});
  const [targetFilters, setTargetFilters] = useState({});
  const [announcementConfig, setAnnouncementConfig] = useState(null);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [activeQuizPostId, setActiveQuizPostId] = useState(null);
  const [activeMaterialPostId, setActiveMaterialPostId] = useState(null);
  const [startedQuizzes, setStartedQuizzes] = useState({});
  const [quizRemainingSeconds, setQuizRemainingSeconds] = useState(null);
  const [quizNow, setQuizNow] = useState(Date.now);
  const [deadlineEditor, setDeadlineEditor] = useState(null);
  const [deadlineError, setDeadlineError] = useState('');
  useEffect(() => {
    const boundaries = posts.filter(p => p.type === 'quiz' && p.deadlineAt).flatMap(p => [
      new Date(p.deadlineAt).getTime(),
      new Date(p.originalDeadlineAt || p.deadlineAt).getTime() + extensionWindowMs
    ]).filter(Number.isFinite).sort((a, b) => a - b);
    let timer;
    const schedule = () => {
      const now = Date.now();
      setQuizNow(now);
      const next = boundaries.find(t => t > now);
      if (next) timer = setTimeout(schedule, Math.min(2147483647, next - now + 10));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [posts]);
  const quizEndTimesRef = useRef({});
  const [submittingQuiz, setSubmittingQuiz] = useState({});
  const [quizResultsData, setQuizResultsData] = useState({});
  const attachmentInputRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const isAdmin = user?.role === 'admin';
  const isTeacher = user?.role === 'teacher';
  const isCalendarPage = page === 'calendar';
  const isAnnouncementPage = page === 'announcements';
  const isMaterialsPage = page === 'materials';
  const hasCohortFilter = isAdmin || isTeacher;
  const institutionType = user?.institutionType === 'college' ? 'institute' : user?.institutionType;

  useEffect(() => {
    if (!isAnnouncementPage || !isAdmin) return;
    let active = true;
    api.getInstitutionConfig().then(result => { if (active) setAnnouncementConfig(result.config?.[institutionType] || null); })
      .catch(error => console.warn('Could not load announcement filter options:', error.message));
    return () => { active = false; };
  }, [isAnnouncementPage, isAdmin, institutionType]);

  useEffect(() => {
    if (isAdmin) setScheduledListCohort(adminCohortValue(adminCohort));
  }, [isAdmin, adminCohort.semester, adminCohort.standard, adminCohort.pucYear]);

  const loadData = async (isBackground = false) => {
    if (calendarDataCache.owner !== user?._id) {
      calendarDataCache.owner = user?._id;
      calendarDataCache.events = null;
      calendarDataCache.semesters = null;
    }
    // Only show full loading spinner if we have no cached data yet
    if (!isBackground && (!calendarDataCache.events || !isCalendarPage)) {
      setLoading(true);
    }
    setError('');
    try {
      if (isCalendarPage) {
        // Instant render from memory cache
        if (calendarDataCache.events && calendarDataCache.semesters) {
          setEvents(calendarDataCache.events);
          setSemesterDates(calendarDataCache.semesters);
          setLoading(false);
        }

        const [eventResponse, semesterResponse] = await Promise.all([
          api.getAcademicEvents(),
          api.getSemesters({ light: true })
        ]);

        const newEvents = eventResponse.events || [];
        const newSemesters = semesterResponse.semesters || [];

        calendarDataCache.events = newEvents;
        calendarDataCache.semesters = newSemesters;
        calendarDataCache.timestamp = Date.now();

        setEvents(newEvents);
        setSemesterDates(newSemesters);
      } else {
        const needsTeacherCourses = isTeacher && (isMaterialsPage || isAnnouncementPage);
        const postPromise = api.getLearningPosts().then(response => {
          setPosts(response.posts || []);
          return response;
        });
        const coursesPromise = needsTeacherCourses ? api.getTeacherCourses() : Promise.resolve(null);
        const [, courseResponse] = await Promise.all([postPromise, coursesPromise]);
        if (courseResponse) {
          setCourses(courseResponse.courses || []);
          setPostForm(previous => ({
            ...previous,
            type: isMaterialsPage ? (previous.type === 'quiz' ? 'quiz' : 'material') : 'announcement',
            courseId: courseResponse.courses?.some(course => course._id === previous.courseId)
              ? previous.courseId
              : isAnnouncementPage ? '' : courseResponse.courses?.[0]?._id || ''
          }));
        }
      }
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadData(); }, [page, isTeacher, user?._id]);
  useEffect(() => {
    // Silent background refresh on focus or interval
    const refresh = () => { if (!document.hidden) loadData(true); };
    window.addEventListener('focus', refresh);
    const intervalId = window.setInterval(refresh, 60000);
    return () => {
      window.removeEventListener('focus', refresh);
      window.clearInterval(intervalId);
    };
  }, [isTeacher, page, user?._id, adminCohort.branch, adminCohort.semester, adminCohort.standard, adminCohort.pucYear, adminCohort.pucDept, scheduledListCohort]);

  useEffect(() => {
    setPostForm(previous => ({
      ...previous,
      type: isMaterialsPage ? 'material' : 'announcement',
      questions: previous.questions?.length ? previous.questions : [createEmptyQuestion()]
    }));
  }, [page, isMaterialsPage]);

  const monthDays = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const startOffset = (first.getDay() + 6) % 7;
    const start = new Date(first);
    start.setDate(first.getDate() - startOffset);
    return Array.from({ length: 42 }, (_, index) => {
      const day = new Date(start);
      day.setDate(start.getDate() + index);
      return day;
    });
  }, [month]);

  const eventCohortOptions = useMemo(() => {
    if (institutionType === 'school') {
      return Array.from({ length: 10 }, (_, index) => ({
        value: `standard:${index + 1}${['st', 'nd', 'rd'][index] || 'th'} Std`,
        label: `${index + 1}${['st', 'nd', 'rd'][index] || 'th'} Standard`
      }));
    }
    if (institutionType === 'pu_college') {
      return ['1st PUC', '2nd PUC'].map(year => ({ value: `pucYear:${year}`, label: year }));
    }
    const semesterCount = institutionType === 'diploma' ? 6 : 8;
    return Array.from({ length: semesterCount }, (_, index) => ({
      value: `semester:${index + 1}`,
      label: `Semester ${index + 1}`
    }));
  }, [institutionType]);
  const calendarEvents = useMemo(() => {
    const filterIndex = selectedEventCohort.indexOf(':');
    const field = filterIndex >= 0 ? selectedEventCohort.slice(0, filterIndex) : '';
    const value = filterIndex >= 0 ? selectedEventCohort.slice(filterIndex + 1) : '';
    return groupEvents(events.filter(event => {
      if (isAdmin && adminCohort.branch && event.branch && event.branch !== adminCohort.branch) return false;
      if (isAdmin && adminCohort.pucDept && event.pucDept && event.pucDept !== adminCohort.pucDept) return false;
      if (!hasCohortFilter || !field || !event[field]) return true;
      return String(event[field]) === value;
    }));
  }, [events, hasCohortFilter, isAdmin, adminCohort.branch, adminCohort.pucDept, selectedEventCohort]);
  const calendarSemesterDates = useMemo(() => {
    const filterIndex = selectedEventCohort.indexOf(':');
    const selectedField = filterIndex >= 0 ? selectedEventCohort.slice(0, filterIndex) : '';
    const field = selectedField === 'semester' ? 'semesterNumber' : selectedField;
    const value = filterIndex >= 0 ? selectedEventCohort.slice(filterIndex + 1) : '';
    return semesterDates.filter(semester => {
      if (isAdmin && adminCohort.branch && semester.branch && semester.branch !== adminCohort.branch) return false;
      if (isAdmin && adminCohort.pucDept && semester.pucDept && semester.pucDept !== adminCohort.pucDept) return false;
      if (!isAdmin && user?.role === 'student') {
        if (institutionType === 'school' && semester.standard !== user.standard) return false;
        if (institutionType === 'pu_college' &&
            (semester.pucYear !== user.pucYear || semester.pucDept !== (user.pucDept || user.department))) return false;
        if ((institutionType === 'institute' || institutionType === 'diploma') &&
            (semester.semesterNumber !== Number(user.semester) ||
             semester.branch !== (user.branch || user.department))) return false;
      }
      if (!isAdmin && user?.role === 'teacher') {
        if ((institutionType === 'institute' || institutionType === 'diploma') &&
            semester.branch !== (user.branch || user.department)) return false;
        if (institutionType === 'pu_college' &&
            semester.pucDept !== (user.pucDept || user.department)) return false;
      }
      return !field || !semester[field] || String(semester[field]) === value;
    });
  }, [semesterDates, isAdmin, adminCohort.branch, adminCohort.pucDept, selectedEventCohort, user, institutionType]);
  const scheduledListEvents = useMemo(() => groupEvents(events.filter(event => {
    if (isAdmin && adminCohort.branch && event.branch && event.branch !== adminCohort.branch) return false;
    if (isAdmin && adminCohort.pucDept && event.pucDept && event.pucDept !== adminCohort.pucDept) return false;
    return matchesEventCohort(event, scheduledListCohort);
  })), [events, isAdmin, adminCohort.branch, adminCohort.pucDept, scheduledListCohort]);
  const scheduledListSemesterDates = useMemo(() => semesterDates.filter(semester => {
    if (isAdmin && adminCohort.branch && semester.branch && semester.branch !== adminCohort.branch) return false;
    if (isAdmin && adminCohort.pucDept && semester.pucDept && semester.pucDept !== adminCohort.pucDept) return false;
    if (!isAdmin && user?.role === 'student') {
      if (institutionType === 'school' && semester.standard !== user.standard) return false;
      if (institutionType === 'pu_college' &&
          (semester.pucYear !== user.pucYear || semester.pucDept !== (user.pucDept || user.department))) return false;
      if ((institutionType === 'institute' || institutionType === 'diploma') &&
          (semester.semesterNumber !== Number(user.semester) ||
           semester.branch !== (user.branch || user.department))) return false;
    }
    if (!isAdmin && user?.role === 'teacher') {
      if ((institutionType === 'institute' || institutionType === 'diploma') &&
          semester.branch !== (user.branch || user.department)) return false;
      if (institutionType === 'pu_college' &&
          semester.pucDept !== (user.pucDept || user.department)) return false;
    }
    return matchesSemesterCohort(semester, scheduledListCohort);
  }), [semesterDates, isAdmin, adminCohort.branch, adminCohort.pucDept, scheduledListCohort, user, institutionType]);
  const eventsForDate = (date) => {
    const key = dateValue(date);
    return calendarEvents.filter(event => key >= dateValue(event.startDate) && key <= dateValue(event.endDate));
  };
  const selectedEvents = eventsForDate(new Date(`${selectedDate}T00:00:00`));
  const scheduledEvents = [...scheduledListEvents].sort((a, b) =>
    String(a.startDate).localeCompare(String(b.startDate)) || String(a.title).localeCompare(String(b.title))
  );
  const scheduledRows = [
    ...scheduledListSemesterDates.map(semester => ({
      id: `semester-${semester._id}`,
      type: 'Semester',
      title: semester.academicYear || 'Academic semester',
      category: 'Academic term',
      startDate: semester.startDate,
      endDate: semester.endDate,
      cohort: semester.semesterNumber
        ? `Semester ${semester.semesterNumber}${semester.branch ? ` · ${semester.branch}` : ''}`
        : semester.standard || (semester.pucYear ? `${semester.pucYear}${semester.pucDept ? ` · ${semester.pucDept}` : ''}` : 'Institution'),
      description: ''
    })),
    ...scheduledEvents.map(event => ({
      id: event._id,
      type: categoryLabels[event.category] || 'Campus event',
      title: event.title,
      category: event.category,
      startDate: event.startDate,
      endDate: event.endDate,
      cohort: event.cohort,
      description: event.description || '',
      eventIds: event._ids
    }))
  ].sort((a, b) =>
    a.cohort.localeCompare(b.cohort, undefined, { numeric: true }) ||
    String(a.startDate).localeCompare(String(b.startDate)) ||
    a.title.localeCompare(b.title)
  );

  const downloadScheduledList = async (format) => {
    const cohortLabel = eventCohortOptions.find(option => option.value === scheduledListCohort)?.label || 'All cohorts';
    const cohortFilename = cohortLabel.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
    const filename = `Scheduled_Academic_Dates_${cohortFilename}_${new Date().toISOString().slice(0, 10)}`;
    if (format === 'csv') {
      const escapeCsv = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
      const rows = [
        ['Type', 'Title', 'Category', 'Start Date', 'End Date', 'Semester / Class', 'Details'],
        ...scheduledRows.map(row => [
          row.type, row.title, categoryLabels[row.category] || row.category, formatEventDate(row.startDate),
          formatEventDate(row.endDate), row.cohort, row.description
        ])
      ];
      const blob = new Blob([`\uFEFF${rows.map(row => row.map(escapeCsv).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${filename}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }

    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable')
    ]);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const typeColors = {
      Exam: { fill: [255, 228, 230], text: [159, 18, 57] },
      Holiday: { fill: [254, 243, 199], text: [146, 64, 14] },
      Event: { fill: [204, 251, 241], text: [15, 118, 110] },
      Semester: { fill: [219, 234, 254], text: [30, 64, 175] }
    };
    const drawPageHeader = () => {
      doc.setFillColor(11, 37, 69);
      doc.rect(24, 18, pageWidth - 48, 48, 'F');
      doc.setFillColor(0, 168, 150);
      doc.rect(24, 18, 5, 48, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(17);
      doc.text('Academic Schedule', 40, 39);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.text(doc.splitTextToSize(cohortLabel, pageWidth - 90)[0], 40, 54);
    };
    autoTable(doc, {
      startY: 78,
      margin: { top: 78, bottom: 32, left: 24, right: 24 },
      head: [['Type', 'Title', 'Category', 'Start Date', 'End Date', 'Semester / Class', 'Details']],
      body: scheduledRows.map(row => [
        row.type, row.title, categoryLabels[row.category] || row.category, formatEventDate(row.startDate),
        formatEventDate(row.endDate), row.cohort, row.description
      ]),
      styles: { font: 'helvetica', fontSize: 10.5, cellPadding: 7, overflow: 'linebreak', valign: 'middle', textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.4 },
      headStyles: { fillColor: [30, 58, 95], textColor: [255, 255, 255], fontSize: 11, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [241, 245, 249] },
      columnStyles: {
        0: { cellWidth: 70 }, 1: { cellWidth: 145 }, 2: { cellWidth: 75 },
        3: { cellWidth: 90 }, 4: { cellWidth: 90 }, 5: { cellWidth: 135 },
        6: { cellWidth: 'auto' }
      },
      didParseCell: data => {
        if (data.section !== 'body') return;
        if (data.column.index === 0) {
          const color = typeColors[data.cell.raw];
          if (color) {
            data.cell.styles.fillColor = color.fill;
            data.cell.styles.textColor = color.text;
          }
          data.cell.styles.fontStyle = 'bold';
        }
        if (data.column.index === 1) data.cell.styles.fontStyle = 'bold';
      },
      didDrawPage: drawPageHeader
    });
    const pages = doc.getNumberOfPages();
    for (let page = 1; page <= pages; page++) {
      doc.setPage(page);
      doc.setDrawColor(203, 213, 225);
      doc.line(24, pageHeight - 25, pageWidth - 24, pageHeight - 25);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(71, 85, 105);
      doc.text('MetricsEdu | Academic Schedule', 24, pageHeight - 12);
      doc.text(`Page ${page} of ${pages}`, pageWidth - 24, pageHeight - 12, { align: 'right' });
    }
    doc.save(`${filename}.pdf`);
  };

  const submitEvent = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const targets = eventForm.category === 'exam'
        ? examTargets
        : [eventTarget];
      if (eventForm.category === 'exam' && !targets.length) {
        throw new Error('Select at least one semester or class for this exam.');
      }
      const createEvent = async target => {
        const cohort = target === 'all'
          ? {
              branch: '',
              semester: null,
              standard: '',
              pucYear: '',
              pucDept: '',
              division: ''
            }
          : { ...adminCohort };
        if (target !== 'all') {
          const separatorIndex = target.indexOf(':');
          cohort[target.slice(0, separatorIndex)] = target.slice(separatorIndex + 1);
        }
        return api.createAcademicEvent({
          ...eventForm,
          ...cohort,
          category: eventForm.category,
          institutionType: user.institutionType
        });
      };
      await Promise.all(targets.map(createEvent));
      setEventForm({ ...EMPTY_EVENT, startDate: selectedDate, endDate: selectedDate });
      await loadData();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const submitPost = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const formData = new FormData();
      const postType = isAnnouncementPage ? 'announcement' : postForm.type;
      formData.append('type', postType);
      formData.append('title', postForm.title);
      formData.append('body', postForm.body);
      if (isTeacher) {
        formData.append('courseId', postForm.courseId);
        if (postType === 'quiz') {
          if (!postForm.deadlineAt || new Date(postForm.deadlineAt).getTime() <= Date.now()) {
            throw new Error('Choose a future quiz deadline.');
          }
          formData.append('deadlineAt', new Date(postForm.deadlineAt).toISOString());
          const questions = postForm.questions.map(question => {
            const options = question.options.map(option => option.trim());
            return {
              prompt: question.prompt.trim(),
              options,
              correctAnswer: options[question.correctAnswerIndex]
            };
          });
          if (questions.some(question => !question.prompt || question.options.some(option => !option))) {
            throw new Error('Complete every question and option before publishing the quiz.');
          }
          formData.append('questions', JSON.stringify(questions));
          formData.append('durationMinutes', String(Math.max(1, Math.min(300, Number(postForm.durationMinutes) || 10))));
        }
      }
      if (attachment) {
        const attachmentUrl = await api.uploadBlob(attachment, 'materials');
        if (attachmentUrl) formData.append('attachmentUrl', attachmentUrl);
        else formData.append('attachment', attachment);
      }
      const result = await api.createLearningPost(formData);
      if (result.post?._id) {
        const post = result.post;
        setPosts(previous => [{
          ...post,
          author: { _id: user?._id, name: user?.name, role: user?.role },
          course: courses.find(course => String(course._id) === String(post.course)) || post.course,
          ...(post.type === 'quiz' ? { submissionCount: 0 } : {})
        }, ...previous]);
      }
      setPostForm(previous => ({
        ...previous,
        title: '',
        body: '',
        durationMinutes: 10,
        deadlineAt: '',
        questions: [createEmptyQuestion()]
      }));
      setAttachment(null);
      if (attachmentInputRef.current) attachmentInputRef.current.value = '';
      if (!result.post?._id) await loadData();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const deleteEvent = async (eventIds) => {
    try {
      await Promise.all((Array.isArray(eventIds) ? eventIds : [eventIds]).map(eventId => api.deleteAcademicEvent(eventId)));
      await loadData();
    } catch (deleteError) {
      setError(deleteError.message);
    }
  };
  const openEventEditor = row => {
    setEventEditError('');
    setEditingEvent({
      ids: row.eventIds, title: row.title, description: row.description || '', category: row.category,
      startDate: String(row.startDate).slice(0, 10), endDate: String(row.endDate).slice(0, 10), cohort: row.cohort
    });
  };
  const saveEventEdit = async event => {
    event.preventDefault();
    setEventEditSaving(true);
    setEventEditError('');
    try {
      await api.updateAcademicEventDetails(editingEvent.ids, {
        title: editingEvent.title, description: editingEvent.description, category: editingEvent.category,
        startDate: editingEvent.startDate, endDate: editingEvent.endDate
      });
      setEditingEvent(null);
      await loadData();
    } catch (error) {
      setEventEditError(error.message || 'Could not update the scheduled event.');
    } finally {
      setEventEditSaving(false);
    }
  };
  const deletePost = async (postId) => {
    try {
      await api.deleteLearningPost(postId);
      setPosts(previous => previous.filter(post => post._id !== postId));
    } catch (deleteError) {
      setError(deleteError.message);
    }
  };
  const handleSelectQuizOption = (postId, qIndex, option) => {
    setQuizAnswers(prev => ({
      ...prev,
      [postId]: {
        ...(prev[postId] || {}),
        [qIndex]: option
      }
    }));
  };

  const handleQuizSubmit = async (postId, questions, allowPartial = false) => {
    if (quizLocked(posts.find(p => p._id === postId))) return;
    const postAnswers = quizAnswers[postId] || {};
    const formatted = questions.map((_, idx) => ({
      questionIndex: idx,
      selectedOption: postAnswers[idx] || ''
    }));

    if (!allowPartial && formatted.some(a => !a.selectedOption)) {
      alert('Please select an answer for all questions before submitting.');
      return;
    }

    setSubmittingQuiz(prev => ({ ...prev, [postId]: true }));
    try {
      const res = await api.submitQuiz(postId, formatted);
      delete quizEndTimesRef.current[postId];
      setQuizRemainingSeconds(null);
      setPosts(prev => prev.map(p => {
        if (p._id === postId) {
          return {
            ...p,
            mySubmission: res.submission
          };
        }
        return p;
      }));
    } catch (err) {
      if (!allowPartial) alert(err.message || 'Failed to submit quiz.');
    } finally {
      setSubmittingQuiz(prev => ({ ...prev, [postId]: false }));
    }
  };

  useEffect(() => {
    if (!activeQuizPostId || user?.role !== 'student') {
      setQuizRemainingSeconds(null);
      return;
    }
    const post = posts.find(p => p._id === activeQuizPostId);
    if (!post || post.type !== 'quiz' || post.mySubmission || !startedQuizzes[post._id]) {
      setQuizRemainingSeconds(null);
      return;
    }
    const durationMins = Math.max(1, Number(post.durationMinutes) || 10);
    if (!quizEndTimesRef.current[post._id]) {
      quizEndTimesRef.current[post._id] = Date.now() + durationMins * 60 * 1000;
    }
    const tick = () => {
      if (quizLocked(post)) {
        setQuizRemainingSeconds(0);
        return;
      }
      const remaining = Math.max(0, Math.ceil((quizEndTimesRef.current[post._id] - Date.now()) / 1000));
      setQuizRemainingSeconds(remaining);
      if (remaining === 0 && !submittingQuiz[post._id]) {
        handleQuizSubmit(post._id, post.questions || [], true);
      }
    };
    tick();
    const timerId = setInterval(tick, 1000);
    return () => clearInterval(timerId);
  }, [activeQuizPostId, posts, user?.role, startedQuizzes]);

  const handleStartQuiz = (post) => {
    if (quizLocked(post)) return;
    const durationMins = Math.max(1, Number(post?.durationMinutes) || 10);
    if (!quizEndTimesRef.current[post._id]) {
      quizEndTimesRef.current[post._id] = Date.now() + durationMins * 60 * 1000;
    }
    setStartedQuizzes(prev => ({ ...prev, [post._id]: true }));
  };

  const saveQuizDeadline = async event => {
    event.preventDefault();
    setDeadlineError('');
    try {
      const result = await api.updateQuizDeadline(deadlineEditor.id, new Date(deadlineEditor.value).toISOString());
      setPosts(prev => prev.map(p => p._id === deadlineEditor.id ? { ...p, deadlineAt: result.post.deadlineAt, originalDeadlineAt: result.post.originalDeadlineAt } : p));
      setDeadlineEditor(null);
    } catch (err) {
      setDeadlineError(err.message || 'Could not update the deadline.');
    }
  };

  const openQuizPreview = async postId => {
    setActiveQuizPostId(postId);
    setQuizResultsData(prev => ({ ...prev, [postId]: { loading: true, results: [] } }));
    try {
      const res = await api.getQuizResults(postId);
      setQuizResultsData(prev => ({ ...prev, [postId]: { loading: false, results: res.results || [] } }));
    } catch (err) {
      setQuizResultsData(prev => ({ ...prev, [postId]: { loading: false, results: [], error: err.message || 'Could not load student scores.' } }));
    }
  };

  const announcementCourses = [...new Map([
    ...courses.map(course => [course._id, course]),
    ...posts.filter(post => post.course?._id).map(post => [post.course._id, post.course])
  ]).values()];
  const targetCourses = courses.filter(course => matchesClassFilters(course, targetFilters));
  const visiblePosts = posts.filter(post =>
    isAnnouncementPage ? post.type === 'announcement' : post.type === 'material' || post.type === 'quiz'
  ).filter(post => {
    if (selectedSubjectId !== 'all' && post.course?._id !== selectedSubjectId) return false;
    if (isAnnouncementPage && announcementFilter !== 'all') {
      const isClass = Boolean(post.course || post.authorRole === 'teacher');
      if (announcementFilter === 'class' && !isClass) return false;
      if (announcementFilter === 'institution' && isClass) return false;
    }
    if (isAnnouncementPage && (post.course || post.authorRole === 'teacher') &&
        !matchesClassFilters(post.course, classFilters)) return false;
    return true;
  });
  const materialSubjects = [...new Map(
    posts.filter(post => post.type === 'material' || post.type === 'quiz')
      .filter(post => post.course?._id)
      .map(post => [post.course._id, post.course])
  ).values()];
  const updateQuestion = (questionIndex, update) => {
    setPostForm(previous => ({
      ...previous,
      questions: previous.questions.map((question, index) =>
        index === questionIndex ? { ...question, ...update } : question
      )
    }));
  };
  const updateQuestionOption = (questionIndex, optionIndex, value) => {
    const question = postForm.questions[questionIndex];
    const options = question.options.map((option, index) => index === optionIndex ? value : option);
    updateQuestion(questionIndex, { options });
  };
  const addQuestionOption = (questionIndex) => {
    const question = postForm.questions[questionIndex];
    updateQuestion(questionIndex, { options: [...question.options, ''] });
  };
  const removeQuestionOption = (questionIndex, optionIndex) => {
    const question = postForm.questions[questionIndex];
    if (question.options.length <= 2) return;
    const options = question.options.filter((_, index) => index !== optionIndex);
    const correctAnswerIndex = question.correctAnswerIndex === optionIndex
      ? 0
      : question.correctAnswerIndex > optionIndex ? question.correctAnswerIndex - 1 : question.correctAnswerIndex;
    updateQuestion(questionIndex, { options, correctAnswerIndex });
  };

  const removeQuestion = (questionIndex) => {
    setPostForm(previous => ({
      ...previous,
      questions: previous.questions.length > 1
        ? previous.questions.filter((_, index) => index !== questionIndex)
        : previous.questions
    }));
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      {error && <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">{error}</div>}
      {isCalendarPage && <section className="rounded-2xl sm:rounded-3xl border border-[#133966] bg-[#071b34]/95 p-4 sm:p-6 shadow-xl space-y-4 sm:space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-extrabold text-white"><CalendarDays className="h-5 w-5 text-[#00C49F]" /> Academic Calendar</h2>
            <p className="mt-1 text-xs text-slate-400">Holidays, examinations, and campus events shared with your institution.</p>
          </div>
          <div className="flex items-center gap-2">
            {hasCohortFilter && (
              <select
                value={selectedEventCohort}
                onChange={event => setSelectedEventCohort(event.target.value)}
                aria-label="Filter calendar by academic level"
                className="rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2 text-xs text-white"
              >
                <option value="all">All semesters / classes</option>
                {eventCohortOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            )}
            <button type="button" onClick={loadData} className="rounded-xl border border-[#133966] p-2 text-slate-300 hover:text-white" aria-label="Refresh calendar">
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="grid gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(260px,0.7fr)]">
          <div className="rounded-xl sm:rounded-2xl border border-[#133966] bg-[#040d1a] p-3 sm:p-4">
            <div className="mb-4 flex items-center justify-between">
              <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} className="rounded-lg p-2 text-slate-300 hover:bg-[#133966]" aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></button>
              <h3 className="text-sm font-bold text-white">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h3>
              <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} className="rounded-lg p-2 text-slate-300 hover:bg-[#133966]" aria-label="Next month"><ChevronRight className="h-4 w-4" /></button>
            </div>
            <div className="grid grid-cols-7 gap-0.5 sm:gap-1 text-center text-[10px] font-bold uppercase text-slate-500">
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <span key={day} className="py-2">{day}</span>)}
              {monthDays.map(day => {
                const key = dateValue(day);
                const marked = eventsForDate(day);
                return (
                  <button key={key} type="button" onClick={() => setSelectedDate(key)}
                    className={`relative min-h-10 sm:min-h-12 rounded-lg border px-0.5 sm:px-1 py-1.5 sm:py-2 text-[11px] sm:text-xs ${day.getMonth() === month.getMonth() ? 'text-slate-200' : 'text-slate-600'} ${key === selectedDate ? 'border-[#00C49F] bg-[#00a896]/15' : 'border-transparent hover:border-[#133966]'}`}>
                    {day.getDate()}
                    {marked.length > 0 && <span className="absolute bottom-1 left-1/2 flex -translate-x-1/2 gap-0.5">{marked.slice(0, 3).map((item, index) => <i key={`${item._id}-${index}`} className={`h-1 w-1 rounded-full ${item.category === 'exam' ? 'bg-rose-400' : item.category === 'holiday' ? 'bg-amber-300' : 'bg-[#00C49F]'}`} />)}</span>}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="rounded-xl sm:rounded-2xl border border-[#133966] bg-[#040d1a] p-3 sm:p-4">
            <h3 className="mb-3 text-sm font-bold text-white">{new Date(`${selectedDate}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
            {selectedEvents.length ? <div className="space-y-2">{selectedEvents.map(event => (
              <article key={event._id} className="rounded-xl border border-[#133966] bg-[#071b34] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div><span className="text-[9px] font-bold uppercase tracking-wider text-[#00C49F]">{categoryLabels[event.category] || 'Campus event'}</span><h4 className="mt-1 text-xs font-bold text-white">{event.title}</h4></div>
                  {isAdmin && <button onClick={() => deleteEvent(event._ids || event._id)} aria-label="Delete event" className="text-rose-300 hover:text-rose-200"><Trash2 className="h-3.5 w-3.5" /></button>}
                </div>
                {event.description && <p className="mt-2 text-[11px] leading-relaxed text-slate-300">{event.description}</p>}
                <p className="mt-2 text-[10px] text-slate-400">
                  {formatEventDate(event.startDate)}{String(event.startDate).slice(0, 10) !== String(event.endDate).slice(0, 10) && ` – ${formatEventDate(event.endDate)}`}
                </p>
              </article>
            ))}</div> : <p className="py-5 text-center text-xs text-slate-500">No events scheduled.</p>}
          </div>
        </div>

        {isAdmin && (
          <form onSubmit={submitEvent} className="grid gap-3 rounded-xl sm:rounded-2xl border border-[#133966] bg-[#040d1a] p-3.5 sm:p-4 sm:grid-cols-2 lg:grid-cols-6">
            <input required maxLength={120} value={eventForm.title} onChange={e => setEventForm({ ...eventForm, title: e.target.value })} placeholder="Event title" className="lg:col-span-2 rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white" />
            <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">
              Event type
              <select value={eventForm.category} onChange={e => setEventForm({ ...eventForm, category: e.target.value })} className="rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white">
              <option value="event">Campus event</option><option value="holiday">Holiday</option><option value="exam">Examination</option><option value="academic_term">Academic Term</option>
              </select>
            </label>
            {eventForm.category === 'exam' ? (
              <div ref={examDropdownRef} className="relative flex flex-col gap-1 text-[10px] font-bold text-slate-300">
                <span>Semesters / classes</span>
                <button
                  type="button"
                  onClick={() => setExamDropdownOpen(open => !open)}
                  aria-expanded={examDropdownOpen}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-left text-xs font-normal text-white hover:border-[#00a896]/60 focus:border-[#00C49F] focus:outline-none"
                >
                  <span className={`truncate ${examTargets.length === 0 ? 'text-slate-400' : 'text-white'}`}>
                    {examTargets.length === 0
                      ? 'Select semesters / classes'
                      : examTargets.length === eventCohortOptions.length
                        ? `All (${examTargets.length}) selected`
                        : examTargets.length === 1
                          ? (eventCohortOptions.find(o => o.value === examTargets[0])?.label || '1 selected')
                          : `${examTargets.length} selected`}
                  </span>
                  <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${examDropdownOpen ? 'rotate-180' : ''}`} />
                </button>
                {examDropdownOpen && (
                  <div className="absolute left-0 right-0 top-full z-30 mt-1 rounded-xl border border-[#133966] bg-[#071b34] p-2 shadow-2xl">
                    <div className="mb-1.5 flex items-center justify-between border-b border-[#133966] px-1 pb-1.5 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setExamTargets(eventCohortOptions.map(o => o.value))}
                        className="font-bold text-[#00C49F] hover:underline"
                      >
                        Select All
                      </button>
                      <button
                        type="button"
                        onClick={() => setExamTargets([])}
                        className="font-semibold text-slate-400 hover:text-white"
                      >
                        Clear
                      </button>
                    </div>
                    <div className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
                      {eventCohortOptions.map(option => {
                        const checked = examTargets.includes(option.value);
                        return (
                          <label
                            key={option.value}
                            className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${
                              checked ? 'bg-[#00a896]/15 text-[#9df5e7]' : 'text-slate-300 hover:bg-[#0b2444]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => setExamTargets(previous => checked
                                ? previous.filter(target => target !== option.value)
                                : [...previous, option.value])}
                              className="sr-only"
                            />
                            <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                              checked ? 'border-[#00C49F] bg-[#00C49F] text-[#040d1a]' : 'border-slate-500'
                            }`}>
                              {checked && <Check className="h-3 w-3" />}
                            </span>
                            <span className="truncate">{option.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">
                Schedule for
                <select value={eventTarget} onChange={e => setEventTarget(e.target.value)} className="rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white">
                  <option value="all">Common event — all semesters / classes</option>
                  {eventCohortOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            )}
            <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">
              Start Date
              <input required type="date" value={eventForm.startDate} onChange={e => setEventForm({ ...eventForm, startDate: e.target.value })} className="w-full rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white" />
            </label>
            <label className="flex flex-col gap-1 text-[10px] font-bold text-slate-300">
              End Date
              <input required type="date" min={eventForm.startDate} value={eventForm.endDate} onChange={e => setEventForm({ ...eventForm, endDate: e.target.value })} className="w-full rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white" />
            </label>
            <input maxLength={2000} value={eventForm.description} onChange={e => setEventForm({ ...eventForm, description: e.target.value })} placeholder="Details (optional)" className="sm:col-span-2 lg:col-span-4 rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white" />
            <button disabled={saving || (eventForm.category === 'exam' && !examTargets.length)} className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] px-4 py-2 text-xs font-black text-[#040d1a] disabled:cursor-not-allowed disabled:opacity-50"><Plus className="h-4 w-4" /> Schedule {eventForm.category === 'exam' && examTargets.length > 1 ? `${examTargets.length} Exams` : ''}</button>
          </form>
        )}
        <section className="rounded-2xl border border-[#133966] bg-[#040d1a] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">Scheduled Events & Semester Dates</h3>
              <p className="mt-1 text-[10px] text-slate-400">Events, holidays, and semester start/end dates.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && (
                <label className="flex items-center gap-2 text-[10px] font-semibold text-slate-400">
                  Schedule list
                  <select
                    value={scheduledListCohort}
                    onChange={event => setScheduledListCohort(event.target.value)}
                    aria-label="Filter scheduled list by semester or class"
                    className="rounded-lg border border-[#133966] bg-[#071b34] px-2.5 py-1.5 text-[10px] text-white"
                  >
                    <option value="all">All semesters / classes</option>
                    {eventCohortOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
              )}
              <button type="button" disabled={!scheduledRows.length} onClick={() => downloadScheduledList('pdf')} className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[10px] font-bold text-rose-200 disabled:opacity-40">
                <Download className="h-3 w-3" /> PDF
              </button>
              <button type="button" disabled={!scheduledRows.length} onClick={() => downloadScheduledList('csv')} className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] font-bold text-emerald-200 disabled:opacity-40">
                <Download className="h-3 w-3" /> CSV
              </button>
            </div>
          </div>
          {loading ? <p className="py-4 text-center text-xs text-slate-400">Loading scheduled dates...</p> : scheduledRows.length ? (
            <div className="space-y-2">
              {!scheduledListSemesterDates.length && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[10px] text-amber-200">
                  Semester start and end dates are not configured for the selected academic cohort.
                </p>
              )}
              {scheduledRows.map(row => (
                <article key={row.id} className="flex flex-col gap-2 rounded-xl border border-[#133966] bg-[#071b34] p-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <span className="text-[9px] font-bold uppercase tracking-wider text-[#00C49F]">{row.type === 'Semester' ? 'SEMESTER START / END DATES' : row.type}</span>
                    <h4 className="mt-1 text-xs font-bold text-white">{row.title}</h4>
                    <p className="mt-1 text-[10px] text-slate-300">
                      Start Date: {formatEventDate(row.startDate)} <span className="mx-1 text-slate-500">|</span> End Date: {formatEventDate(row.endDate)}
                    </p>
                    <p className="mt-1 text-[10px] text-slate-400">{row.cohort}</p>
                    {row.description && <p className="mt-2 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-400">{row.description}</p>}
                  </div>
                  {isAdmin && row.eventIds && <div className="flex items-center gap-3 self-end sm:self-start">
                    <button type="button" onClick={() => openEventEditor(row)} className="rounded-lg border border-[#00a896]/40 px-3 py-1.5 text-xs font-bold text-[#00C49F]">Edit</button>
                    <button type="button" onClick={() => deleteEvent(row.eventIds || row.id)} aria-label={`Delete ${row.title}`} className="text-rose-300 hover:text-rose-200"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>}
                </article>
              ))}
            </div>
          ) : (
            <div className="space-y-2">
              {!scheduledListSemesterDates.length && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[10px] text-amber-200">
                  Semester start and end dates are not configured for the selected academic cohort.
                </p>
              )}
              <p className="py-4 text-center text-xs text-slate-500">No events or semester dates are available.</p>
            </div>
          )}
        </section>
      </section>}

      {!isCalendarPage && (isTeacher || user?.role === 'student' || (isAdmin && isAnnouncementPage)) && <section className="min-w-0 w-full rounded-2xl sm:rounded-3xl border border-[#133966] bg-[#071b34]/95 p-4 sm:p-6 shadow-xl space-y-4 sm:space-y-5">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold text-white">
            {isAnnouncementPage ? <Megaphone className="h-5 w-5 text-[#00C49F]" /> : <BookOpen className="h-5 w-5 text-[#00C49F]" />}
            {isAnnouncementPage ? 'Announcements' : 'Study Materials & Quizzes'}
          </h2>
          <p className="mt-1 text-xs text-slate-400">{isAnnouncementPage
            ? isAdmin ? 'Institution-wide announcements for students and teachers.' : isTeacher ? 'Announcements for students in your assigned classes.' : 'Institution announcements and announcements from your teachers.'
            : isTeacher ? 'Share notes, study materials, and quizzes with your assigned classes.' : 'Study materials and quizzes shared by your teachers.'}</p>
        </div>
        {user?.role === 'student' && isMaterialsPage && materialSubjects.length > 0 && (
          <label className="flex w-full max-w-sm flex-col gap-1 text-[10px] font-bold text-slate-300">
            Filter by subject
            <select
              value={selectedSubjectId}
              onChange={event => setSelectedSubjectId(event.target.value)}
              className="rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2 text-xs text-white"
            >
              <option value="all">All subjects</option>
              {materialSubjects.map(course => <option key={course._id} value={course._id}>{course.code} — {course.title}</option>)}
            </select>
          </label>
        )}
        {(isTeacher || (isAdmin && isAnnouncementPage)) && (
          <form onSubmit={submitPost} className="grid min-w-0 w-full grid-cols-1 gap-3 overflow-hidden rounded-xl sm:rounded-2xl border border-[#133966] bg-[#040d1a] p-3.5 sm:p-4 md:grid-cols-2">
            <input required maxLength={160} value={postForm.title} onChange={e => setPostForm({ ...postForm, title: e.target.value })} placeholder="Title" className="w-full min-w-0 max-w-full rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white" />
            <select value={isAnnouncementPage ? 'announcement' : postForm.type} onChange={e => setPostForm({ ...postForm, type: e.target.value })} disabled={isAdmin || isAnnouncementPage} className="w-full min-w-0 max-w-full rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white disabled:opacity-70">
              {isAnnouncementPage
                ? <option value="announcement">{isAdmin ? 'Institution announcement' : 'Class announcement'}</option>
                : <><option value="material">Study material / notes</option><option value="quiz">Quiz</option></>}
            </select>
            {isTeacher && isAnnouncementPage && <div className="space-y-2 md:col-span-2">
              <p className="text-xs font-bold text-slate-300">Choose the class to publish to</p>
              <ClassFilters type={institutionType} courses={courses} values={targetFilters} targeting
                onChange={next => { setTargetFilters(next); setPostForm(previous => ({ ...previous, courseId: '' })); }} />
            </div>}
            {isTeacher && <select required value={postForm.courseId} onChange={e => setPostForm({ ...postForm, courseId: e.target.value })} className="w-full min-w-0 max-w-full rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white">
              <option value="">Select assigned course</option>{(isAnnouncementPage ? targetCourses : courses).map(course => <option key={course._id} value={course._id}>{course.code} — {course.title} (Div {course.section || '—'})</option>)}
            </select>}
            <textarea value={postForm.body} onChange={e => setPostForm({ ...postForm, body: e.target.value })} rows={3} placeholder="Announcement or material details" className="w-full min-w-0 max-w-full md:col-span-2 rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-xs text-white" />
            {isTeacher && isMaterialsPage && postForm.type === 'quiz' && (
              <div className="md:col-span-2 space-y-4">
                <label className="block space-y-2 text-xs font-bold text-cyan-200">
                  Quiz deadline date and time
                  <input required type="datetime-local" value={postForm.deadlineAt}
                    onChange={e => setPostForm({ ...postForm, deadlineAt: e.target.value })}
                    className="block w-full rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-white" />
                </label>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#133966] bg-[#071b34] px-4 py-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-cyan-200">
                    <Clock className="h-4 w-4 text-[#00C49F]" />
                    <span>Quiz Time Limit (Minutes)</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={300}
                      required
                      value={postForm.durationMinutes}
                      onChange={e => setPostForm({ ...postForm, durationMinutes: e.target.value })}
                      className="w-24 rounded-lg border border-[#133966] bg-[#040d1a] px-3 py-1.5 text-xs font-mono font-bold text-white text-center"
                    />
                    <span className="text-[11px] text-slate-400">min</span>
                  </div>
                </div>
                {postForm.questions.map((question, questionIndex) => (
                  <fieldset key={questionIndex} className="rounded-2xl border border-[#133966] bg-[#071b34] p-4">
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs font-extrabold text-[#00C49F]">Question {questionIndex + 1}</span>
                      {postForm.questions.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeQuestion(questionIndex)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] font-bold text-rose-300 hover:bg-rose-500/20 transition-colors"
                        >
                          <Trash2 className="h-3 w-3" /> Remove question
                        </button>
                      )}
                    </div>
                    <label className="mb-3 block text-[11px] font-bold text-slate-300">
                      Question
                      <textarea
                        required
                        maxLength={1000}
                        value={question.prompt}
                        onChange={event => updateQuestion(questionIndex, { prompt: event.target.value })}
                        rows={2}
                        placeholder="Enter the question"
                        className="mt-1 w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2 text-xs text-white"
                      />
                    </label>
                    <div className="overflow-hidden rounded-xl border border-[#133966]">
                      <div className="grid grid-cols-[52px_minmax(0,1fr)_44px] bg-[#040d1a] px-3 py-2 text-[10px] font-bold uppercase text-slate-400">
                        <span>Option</span><span>Answer</span><span>Key</span>
                      </div>
                      {question.options.map((option, optionIndex) => (
                        <div key={optionIndex} className="grid grid-cols-[52px_minmax(0,1fr)_44px] items-center gap-2 border-t border-[#133966] px-3 py-2">
                          <span className="text-xs font-black text-[#00C49F]">{String.fromCharCode(65 + optionIndex)}</span>
                          <input
                            required
                            maxLength={500}
                            value={option}
                            onChange={event => updateQuestionOption(questionIndex, optionIndex, event.target.value)}
                            placeholder={`Option ${String.fromCharCode(65 + optionIndex)}`}
                            className="min-w-0 rounded-lg border border-[#133966] bg-[#040d1a] px-3 py-2 text-xs text-white"
                          />
                          <div className="flex items-center justify-center">
                            <input
                              type="radio"
                              name={`correct-answer-${questionIndex}`}
                              checked={question.correctAnswerIndex === optionIndex}
                              onChange={() => updateQuestion(questionIndex, { correctAnswerIndex: optionIndex })}
                              aria-label={`Mark option ${String.fromCharCode(65 + optionIndex)} correct`}
                              className="accent-[#00C49F]"
                            />
                          </div>
                          {question.options.length > 2 && (
                            <button
                              type="button"
                              onClick={() => removeQuestionOption(questionIndex, optionIndex)}
                              className="col-start-2 justify-self-start text-[10px] text-rose-300 hover:text-rose-200"
                            >
                              Remove option
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={question.options.length >= 26}
                        onClick={() => addQuestionOption(questionIndex)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#00a896]/40 px-3 py-1.5 text-[10px] font-bold text-[#67e8f9] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Plus className="h-3 w-3" /> Add option
                      </button>
                      <span className="text-[10px] text-slate-400">Select the radio button beside the correct answer.</span>
                    </div>
                  </fieldset>
                ))}
                <button
                  type="button"
                  onClick={() => setPostForm(previous => ({
                    ...previous,
                    questions: [...previous.questions, createEmptyQuestion()]
                  }))}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#133966] px-3 py-2 text-[11px] font-bold text-white hover:bg-[#071b34]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add question
                </button>
              </div>
            )}
            {isTeacher && isMaterialsPage && (
              <div className="md:col-span-2 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-[#00a896]/50 bg-[#071b34]/60 p-3">
                <input
                  ref={attachmentInputRef}
                  type="file"
                  accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.csv,.zip,.png,.jpg,.jpeg,.webp"
                  onChange={event => setAttachment(event.target.files?.[0] || null)}
                  className="sr-only"
                  tabIndex={-1}
                />
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#00a896]/30 bg-[#00a896]/10 text-[#00C49F]">
                  <Upload className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-white">Study material attachment</p>
                  <p className="truncate text-[10px] text-slate-400">
                    {attachment
                      ? `${attachment.name} (${(attachment.size / (1024 * 1024)).toFixed(2)} MB)`
                      : 'PDF, Office documents, ZIP, CSV, text, or image files (Max 100 MB)'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => attachmentInputRef.current?.click()}
                  className="rounded-lg border border-[#00a896]/50 bg-[#00a896]/15 px-3 py-2 text-[10px] font-bold text-[#9df5e7] transition-colors hover:bg-[#00a896]/25"
                >
                  {attachment ? 'Change file' : 'Choose file'}
                </button>
                {attachment && (
                  <button
                    type="button"
                    onClick={() => {
                      setAttachment(null);
                      if (attachmentInputRef.current) attachmentInputRef.current.value = '';
                    }}
                    aria-label="Remove attachment"
                    className="rounded-lg border border-rose-500/30 p-2 text-rose-300 hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
            <button disabled={saving || (isTeacher && (!courses.length || !postForm.courseId))} className="w-full min-w-0 md:col-span-2 flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] px-4 py-2 text-xs font-black text-[#040d1a] disabled:opacity-50"><Plus className="h-4 w-4" /> Publish</button>
          </form>
        )}
        {isAnnouncementPage && (
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <button
              type="button"
              onClick={() => setAnnouncementFilter('all')}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                announcementFilter === 'all'
                  ? 'bg-[#00a896] text-[#040d1a] shadow-md shadow-[#00a896]/20'
                  : 'bg-[#071b34] text-slate-300 hover:text-white border border-[#133966]'
              }`}
            >
              All Announcements
            </button>
            <button
              type="button"
              onClick={() => setAnnouncementFilter('class')}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                announcementFilter === 'class'
                  ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20'
                  : 'bg-[#071b34] text-slate-300 hover:text-white border border-[#133966]'
              }`}
            >
              Class Announcements
            </button>
            <button
              type="button"
              onClick={() => setAnnouncementFilter('institution')}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                announcementFilter === 'institution'
                  ? 'bg-purple-600 text-white shadow-md shadow-purple-500/20'
                  : 'bg-[#071b34] text-slate-300 hover:text-white border border-[#133966]'
              }`}
            >
              Institution Announcements
            </button>
          </div>
        )}
        {isAnnouncementPage && hasCohortFilter && announcementFilter !== 'institution' && (
          <div className="space-y-3 rounded-2xl border border-[#133966] bg-[#040d1a] p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-300">Filter class announcements</p>
              {Object.values(classFilters).some(Boolean) && <button type="button" onClick={() => setClassFilters({})}
                className="text-xs font-semibold text-[#00C49F] hover:underline">Clear filters</button>}
            </div>
            <ClassFilters type={institutionType} courses={announcementCourses} config={isAdmin ? announcementConfig : null}
              values={classFilters} onChange={setClassFilters} />
          </div>
        )}
        {loading ? <p className="py-6 text-center text-xs text-slate-400">Loading posts...</p> : visiblePosts.length ? (
          <div className="grid gap-3 md:grid-cols-2">
            {visiblePosts.map(post => (
              <article key={post._id} className="rounded-2xl border border-[#133966] bg-[#040d1a] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2"><span className="rounded-lg bg-[#00a896]/15 p-2 text-[#00C49F]">{post.type === 'announcement' ? <Megaphone className="h-4 w-4" /> : post.type === 'quiz' ? <BookOpen className="h-4 w-4" /> : <FileText className="h-4 w-4" />}</span>
                    <div><h3 className="text-sm font-bold text-white">{post.title}</h3><p className="mt-0.5 text-[10px] text-slate-500">{post.author?.name || 'MetricsEdu'} · {new Date(post.createdAt).toLocaleString()} {post.course && `· ${post.course.code} / Div ${post.course.section || '—'}`}</p></div>
                  </div>
                  {(isAdmin || post.author?._id === user?._id) && <button onClick={() => deletePost(post._id)} aria-label="Delete post" className="text-rose-300 hover:text-rose-200"><Trash2 className="h-3.5 w-3.5" /></button>}
                </div>
                {post.body && <p className="mt-3 whitespace-pre-wrap text-xs leading-relaxed text-slate-300">{post.body}</p>}
                {post.type === 'material' ? (
                  <button type="button" onClick={() => setActiveMaterialPostId(post._id)}
                    className="mt-3 rounded-xl bg-[#00a896] px-4 py-2 text-xs font-black text-[#040d1a] hover:opacity-90">
                    Open Material
                  </button>
                ) : post.attachmentUrl && <a className="mt-3 inline-flex items-center gap-2 text-xs font-bold text-[#67e8f9] underline" href={post.attachmentUrl} target="_blank" rel="noreferrer"><FileText className="h-3.5 w-3.5" /> Open attached material</a>}
                {post.type === 'announcement' && (
                  <div className="mt-2.5">
                    {post.course || post.authorRole === 'teacher' ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-500/10 px-2.5 py-0.5 text-[10px] font-bold text-blue-400 border border-blue-500/20">
                        Class Announcement {post.course?.code ? `• ${post.course.code}` : ''} {post.course?.section ? `(Div ${post.course.section})` : ''}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-purple-500/10 px-2.5 py-0.5 text-[10px] font-bold text-purple-400 border border-purple-500/20">
                        Institution Announcement • Campus Administration
                      </span>
                    )}
                  </div>
                )}
                {post.type === 'quiz' && (
                  <div className="mt-3 space-y-4">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                      <Clock className="h-4 w-4 text-[#00C49F]" />
                      {post.deadlineAt ? <>Deadline {new Date(post.deadlineAt).toLocaleString()}</> : 'No deadline set'}
                      {quizLocked(post, quizNow) && <span className="rounded-full bg-rose-500/20 px-2 py-1 text-rose-300">Locked</span>}
                    </div>
                    {isTeacher && String(post.author?._id || post.author) === String(user?._id || user?.id) && canExtendQuiz(post, quizNow) && (
                      <div>
                        {deadlineEditor?.id === post._id ? (
                          <form onSubmit={saveQuizDeadline} className="flex flex-wrap items-center gap-2">
                            <input required type="datetime-local" value={deadlineEditor.value}
                              onChange={e => setDeadlineEditor({ ...deadlineEditor, value: e.target.value })}
                              className="rounded-lg border border-[#133966] bg-[#040d1a] px-3 py-2 text-xs text-white" />
                            <button className="rounded-lg bg-[#00a896] px-3 py-2 text-xs font-bold text-[#040d1a]">Save deadline</button>
                            <button type="button" onClick={() => setDeadlineEditor(null)} className="text-xs text-slate-300">Cancel</button>
                            {deadlineError && <p className="w-full text-xs text-rose-300">{deadlineError}</p>}
                          </form>
                        ) : (
                          <button type="button" onClick={() => { setDeadlineError(''); setDeadlineEditor({ id: post._id, value: localDateTime(Date.now() + 86400000) }); }}
                            className="rounded-lg border border-[#00a896]/50 px-3 py-2 text-xs font-bold text-[#00C49F]">
                            {post.deadlineAt ? 'Extend deadline' : 'Set deadline'}
                          </button>
                        )}
                      </div>
                    )}
                    {user?.role === 'student' ? (
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#133966] bg-[#071b34]/60 p-3">
                        <div className="text-xs">
                          <span className="font-bold text-white block">
                            {post.questions?.length || 0} Question{(post.questions?.length || 0) === 1 ? '' : 's'} · {post.durationMinutes || 10} min
                          </span>
                          {post.mySubmission ? (
                            <span className="text-[11px] font-bold text-emerald-400">
                              Completed · Score: {post.mySubmission.score}/{post.mySubmission.totalQuestions} ({post.mySubmission.percentage}%)
                            </span>
                          ) : (
                            <span className="text-[11px] text-amber-300">
                              {quizLocked(post, quizNow) ? 'Deadline passed' : 'Tap Open to attempt this quiz'}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={!post.mySubmission && quizLocked(post, quizNow)}
                          onClick={() => setActiveQuizPostId(post._id)}
                          className="shrink-0 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] px-4 py-2 text-xs font-black text-[#040d1a] hover:opacity-90 active:scale-95 transition-all cursor-pointer touch-manipulation"
                        >
                          {post.mySubmission ? 'Open Result' : 'Open Quiz'}
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#133966] bg-[#071b34]/60 p-3">
                        <div className="text-xs text-slate-300">
                          {post.questions?.length || 0} questions · {post.submissionCount || 0} attempts
                        </div>
                        <button type="button" onClick={() => openQuizPreview(post._id)}
                          className="rounded-xl bg-[#00a896] px-4 py-2 text-xs font-black text-[#040d1a] hover:opacity-90">
                          Open Quiz
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>
        ) : <p className="py-6 text-center text-xs text-slate-500">{isAnnouncementPage ? 'No announcements yet.' : 'No study materials or quizzes yet.'}</p>}
      </section>}

      {isAdmin && editingEvent && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/75 p-4"
          onClick={event => { if (event.target === event.currentTarget && !eventEditSaving) setEditingEvent(null); }}>
          <form role="dialog" aria-modal="true" aria-label="Edit scheduled event" onSubmit={saveEventEdit}
            className="w-full max-w-md space-y-3 rounded-2xl border border-[#133966] bg-[#071b34] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-white">Edit scheduled event</h3>
              <button type="button" disabled={eventEditSaving} onClick={() => setEditingEvent(null)} aria-label="Close editor" className="text-slate-400 hover:text-white"><X className="h-5 w-5" /></button>
            </div>
            <p className="text-xs text-slate-400">Applies to {editingEvent.cohort}. The scheduled classes stay the same.</p>
            <label className="block text-xs font-bold text-slate-300">Title
              <input required maxLength={120} value={editingEvent.title} onChange={e => setEditingEvent({ ...editingEvent, title: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2 text-sm text-white" />
            </label>
            <label className="block text-xs font-bold text-slate-300">Type
              <select value={editingEvent.category} onChange={e => setEditingEvent({ ...editingEvent, category: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2 text-sm text-white">
                {Object.entries(categoryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              {['startDate', 'endDate'].map(key => <label key={key} className="block text-xs font-bold text-slate-300">{key === 'startDate' ? 'Start date' : 'End date'}
                <input type="date" required min={key === 'endDate' ? editingEvent.startDate : undefined} value={editingEvent[key]}
                  onChange={e => setEditingEvent({ ...editingEvent, [key]: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#133966] bg-[#040d1a] px-2 py-2 text-xs text-white" />
              </label>)}
            </div>
            <label className="block text-xs font-bold text-slate-300">Details
              <textarea maxLength={2000} value={editingEvent.description} onChange={e => setEditingEvent({ ...editingEvent, description: e.target.value })}
                className="mt-1 w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2 text-sm text-white" />
            </label>
            {eventEditError && <p role="alert" className="text-xs text-rose-300">{eventEditError}</p>}
            <button type="submit" disabled={eventEditSaving} className="rounded-xl bg-[#00a896] px-4 py-2 text-xs font-black text-[#040d1a] disabled:opacity-50">
              {eventEditSaving ? 'Saving...' : 'Save changes'}
            </button>
          </form>
        </div>, document.body
      )}

      {activeMaterialPostId && typeof document !== 'undefined' && (() => {
        const material = posts.find(post => post._id === activeMaterialPostId);
        if (!material) return null;
        return createPortal(
          <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-[#040d1a]/85 p-4 backdrop-blur-md"
            onClick={e => { if (e.target === e.currentTarget) setActiveMaterialPostId(null); }}>
            <div role="dialog" aria-modal="true" aria-label="Study material"
              className="flex max-h-[88vh] w-full max-w-lg flex-col rounded-2xl border border-[#133966] bg-[#071b34] p-5 shadow-2xl">
              <div className="flex items-start justify-between gap-3 border-b border-[#133966] pb-3">
                <div><h3 className="text-base font-black text-white">{material.title}</h3>
                  <p className="mt-1 text-xs text-slate-400">{material.author?.name || 'MetricsEdu'}{material.course ? ' · ' + material.course.code : ''}</p></div>
                <button type="button" aria-label="Close material window" onClick={() => setActiveMaterialPostId(null)} className="text-slate-400 hover:text-white"><X className="h-5 w-5" /></button>
              </div>
              <div className="overflow-y-auto py-4">
                {material.body && <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200">{material.body}</p>}
                {material.attachmentUrl && /\.pdf(?:$|[?#])/i.test(material.attachmentUrl) && (
                  <iframe title={material.title + ' attachment'} src={material.attachmentUrl}
                    className="mt-3 h-[45vh] w-full rounded-lg border border-[#133966] bg-white" />
                )}
                {material.attachmentUrl && /\.(png|jpe?g|webp|gif)(?:$|[?#])/i.test(material.attachmentUrl) && (
                  <img src={material.attachmentUrl} alt={material.title} className="mt-3 max-h-[45vh] w-full rounded-lg object-contain" />
                )}
                {material.attachmentUrl && <a href={material.attachmentUrl} target="_blank" rel="noreferrer"
                  className="mt-3 inline-flex items-center gap-2 rounded-xl border border-[#00a896]/50 px-3 py-2 text-xs font-bold text-[#67e8f9]"><FileText className="h-4 w-4" /> Open attachment</a>}
              </div>
              <button type="button" onClick={() => setActiveMaterialPostId(null)} className="self-end rounded-xl border border-[#133966] px-4 py-2 text-xs font-bold text-slate-300">Close</button>
            </div>
          </div>, document.body
        );
      })()}

      {/* ── QUIZ POPUP WINDOW (MODAL) ───────────────────────────────────────── */}
      {(() => {
        const activeQuizPost = activeQuizPostId ? posts.find(p => p._id === activeQuizPostId) : null;
        if (!activeQuizPost || typeof document === 'undefined') return null;
        return createPortal(
          <div
            onClick={(e) => { if (e.target === e.currentTarget) setActiveQuizPostId(null); }}
            className="fixed inset-0 z-[10000] flex items-center justify-center bg-[#040d1a]/85 p-4 backdrop-blur-md"
          >
            <div role="dialog" aria-modal="true" aria-label="Quiz window" className="w-full max-w-lg rounded-2xl border border-[#133966] bg-[#071b34] p-4 sm:p-5 text-white shadow-2xl flex flex-col max-h-[88vh]">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#133966]">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-[#00C49F] shrink-0" />
                    <h3 className="text-sm sm:text-base font-black text-white truncate">{activeQuizPost.title}</h3>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {activeQuizPost.author?.name || 'MetricsEdu'}
                    {activeQuizPost.course ? ` · ${activeQuizPost.course.code}` : ''}
                    {` · ${activeQuizPost.questions?.length || 0} Question${(activeQuizPost.questions?.length || 0) === 1 ? '' : 's'}`}
                    {` · ${activeQuizPost.durationMinutes || 10} min`}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!activeQuizPost.mySubmission && !quizLocked(activeQuizPost, quizNow) && quizRemainingSeconds !== null && (
                    <div className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 font-mono text-xs font-black ${
                      quizRemainingSeconds <= 30
                        ? 'border-rose-500/60 bg-rose-500/15 text-rose-300 animate-pulse'
                        : quizRemainingSeconds <= 120
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                          : 'border-[#00a896]/50 bg-[#00a896]/15 text-[#00C49F]'
                    }`}>
                      <Clock className="h-3.5 w-3.5" />
                      <span>
                        {String(Math.floor(quizRemainingSeconds / 60)).padStart(2, '0')}:
                        {String(quizRemainingSeconds % 60).padStart(2, '0')}
                      </span>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveQuizPostId(null)}
                    className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-[#0b2444] transition-colors shrink-0"
                    aria-label="Close quiz window"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto py-4 space-y-3 pr-1">
                {user?.role !== 'student' ? (
                  <>
                    <p className="text-xs font-bold uppercase tracking-wider text-[#00C49F]">Answer key</p>
                    {activeQuizPost.questions?.map((question, index) => (
                      <div key={index} className="rounded-xl border border-[#133966] bg-[#040d1a] p-3">
                        <p className="text-sm font-bold text-white">{index + 1}. {question.prompt}</p>
                        <div className="mt-2 space-y-1">
                          {question.options?.map((option, optionIndex) => (
                            <div key={optionIndex} className={option === question.correctAnswer
                              ? 'rounded-lg bg-emerald-500/15 px-2 py-1 text-xs font-bold text-emerald-300'
                              : 'px-2 py-1 text-xs text-slate-300'}>
                              {String.fromCharCode(65 + optionIndex)}. {option}
                              {option === question.correctAnswer && ' — Correct answer'}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                    <div className="border-t border-[#133966] pt-3">
                      <h4 className="mb-2 flex items-center gap-2 text-sm font-bold text-white"><Users className="h-4 w-4 text-[#00C49F]" /> Student scores</h4>
                      {quizResultsData[activeQuizPost._id]?.loading ? (
                        <p className="text-xs text-slate-400">Loading scores...</p>
                      ) : quizResultsData[activeQuizPost._id]?.error ? (
                        <p className="text-xs text-rose-300">{quizResultsData[activeQuizPost._id].error}</p>
                      ) : quizResultsData[activeQuizPost._id]?.results?.length ? (
                        <div className="space-y-1">
                          {quizResultsData[activeQuizPost._id].results.map(result => (
                            <div key={result._id} className="flex items-center justify-between gap-2 rounded-lg bg-[#040d1a] p-2.5">
                              <div><p className="text-xs font-bold text-white">{result.studentName}</p>
                                <p className="text-[10px] text-slate-400">{result.studentUsn || '—'}</p></div>
                              <span className="text-xs font-bold text-[#00C49F]">{result.score}/{result.totalQuestions} ({result.percentage}%)</span>
                            </div>
                          ))}
                        </div>
                      ) : <p className="text-xs text-slate-400">No students have attempted this quiz yet.</p>}
                    </div>
                  </>
                ) : activeQuizPost.mySubmission ? (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5">
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-emerald-500/20">
                      <div className="flex items-center gap-2">
                        <Award className="h-5 w-5 text-emerald-400" />
                        <div>
                          <p className="text-xs font-black text-emerald-300">Quiz Completed</p>
                          <p className="text-[10px] text-emerald-400/80">
                            Submitted on {new Date(activeQuizPost.mySubmission.submittedAt).toLocaleDateString()}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="text-base font-black text-white">
                          {activeQuizPost.mySubmission.score} / {activeQuizPost.mySubmission.totalQuestions}
                        </span>
                        <span className="ml-1.5 text-xs font-bold text-emerald-400">
                          ({activeQuizPost.mySubmission.percentage}%)
                        </span>
                      </div>
                    </div>
                    <div className="mt-3 divide-y divide-emerald-500/10 space-y-2.5 text-xs text-slate-300">
                      {activeQuizPost.questions?.map((question, index) => {
                        const studentAns = activeQuizPost.mySubmission.answers?.find(a => a.questionIndex === index);
                        const isCorrect = studentAns?.isCorrect;
                        return (
                          <div key={`${activeQuizPost._id}-modal-rev-${index}`} className="pt-2.5">
                            <div className="flex items-start gap-2">
                              {isCorrect
                                ? <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                                : <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />}
                              <div>
                                <p className="font-semibold text-white">{index + 1}. {question.prompt}</p>
                                <p className="mt-0.5 text-[11px]">
                                  Your answer: <span className={isCorrect ? 'font-bold text-emerald-400' : 'font-bold text-rose-400'}>
                                    {studentAns?.selectedOption || 'None'}
                                  </span>
                                </p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : quizLocked(activeQuizPost, quizNow) ? (
                  <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-300">The deadline has passed. This quiz is locked.</p>
                ) : !startedQuizzes[activeQuizPost._id] ? (
                  <div className="rounded-2xl border border-[#133966] bg-[#040d1a] p-5 text-center space-y-3">
                    <div className="mx-auto w-12 h-12 rounded-2xl bg-[#00a896]/15 border border-[#00a896]/40 flex items-center justify-center text-[#00C49F]">
                      <Clock className="h-6 w-6" />
                    </div>
                    <h4 className="text-sm sm:text-base font-black text-white">
                      Time Limit: {activeQuizPost.durationMinutes || 10} Minute{(activeQuizPost.durationMinutes || 10) === 1 ? '' : 's'}
                    </h4>
                    <p className="text-xs text-slate-300 leading-relaxed max-w-sm mx-auto">
                      This quiz has <strong>{activeQuizPost.questions?.length || 0}</strong> question{(activeQuizPost.questions?.length || 0) === 1 ? '' : 's'} and a time limit of <strong>{activeQuizPost.durationMinutes || 10} minute{(activeQuizPost.durationMinutes || 10) === 1 ? '' : 's'}</strong>. The timer starts as soon as you click <strong>Start Quiz</strong> and will auto-submit when time expires.
                    </p>
                  </div>
                ) : (
                  activeQuizPost.questions?.map((question, qIdx) => (
                    <div key={`${activeQuizPost._id}-modal-q-${qIdx}`} className="rounded-xl border border-[#133966] bg-[#040d1a] p-3">
                      <p className="text-xs font-bold text-white mb-2">{qIdx + 1}. {question.prompt}</p>
                      <div className="space-y-1.5 pl-1">
                        {question.options?.map((option, optIdx) => {
                          const isSelected = quizAnswers[activeQuizPost._id]?.[qIdx] === option;
                          return (
                            <label
                              key={`${activeQuizPost._id}-modal-q-${qIdx}-opt-${optIdx}`}
                              className={`flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs cursor-pointer transition-colors ${
                                isSelected
                                  ? 'bg-[#00a896]/20 border border-[#00a896]/60 text-white font-medium'
                                  : 'hover:bg-white/5 text-slate-300 border border-transparent'
                              }`}
                            >
                              <input
                                type="radio"
                                name={`modal-quiz-${activeQuizPost._id}-q-${qIdx}`}
                                value={option}
                                checked={Boolean(isSelected)}
                                onChange={() => handleSelectQuizOption(activeQuizPost._id, qIdx, option)}
                                className="accent-[#00a896] h-4 w-4 cursor-pointer shrink-0"
                              />
                              <span className="font-bold text-[#00C49F] shrink-0">{String.fromCharCode(65 + optIdx)}.</span>
                              <span className="flex-1">{option}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="pt-3 border-t border-[#133966] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActiveQuizPostId(null)}
                  className="px-4 py-2 rounded-xl border border-[#133966] bg-[#040d1a] text-xs font-bold text-slate-300 hover:text-white"
                >
                  {user?.role !== 'student' || activeQuizPost.mySubmission || startedQuizzes[activeQuizPost._id] ? 'Close' : 'Cancel'}
                </button>
                {user?.role === 'student' && !activeQuizPost.mySubmission && !quizLocked(activeQuizPost, quizNow) && !startedQuizzes[activeQuizPost._id] && (
                  <button
                    type="button"
                    onClick={() => handleStartQuiz(activeQuizPost)}
                    className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-xs font-black text-[#040d1a] hover:opacity-90"
                  >
                    Start Quiz
                  </button>
                )}
                {user?.role === 'student' && !activeQuizPost.mySubmission && !quizLocked(activeQuizPost, quizNow) && startedQuizzes[activeQuizPost._id] && (
                  <button
                    type="button"
                    onClick={() => handleQuizSubmit(activeQuizPost._id, activeQuizPost.questions)}
                    disabled={submittingQuiz[activeQuizPost._id]}
                    className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-xs font-black text-[#040d1a] hover:opacity-90 disabled:opacity-50"
                  >
                    {submittingQuiz[activeQuizPost._id] ? 'Submitting...' : 'Submit Quiz Answers'}
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body
        );
      })()}
    </div>
  );
}
