import React, { useState, useEffect, useRef } from 'react';
import {
  Camera, Upload, CheckCircle2, XCircle, AlertCircle, Users,
  Sparkles, Download, RefreshCw, Eye, BookOpen, Clock, FileSpreadsheet,
  FileText, Calendar, Lock, Unlock, UserCheck, ShieldCheck, Info, ChevronRight, Megaphone,
  Award, TrendingUp, Video, ClipboardList, Wifi, Save
} from 'lucide-react';
import { api, getSavedTab, saveActiveTab } from '../services/api';
import { downloadAttendance } from '../utils/exportUtils';
import { compressClassroomPhoto } from '../utils/imageUtils';
const TimetableTable = React.lazy(() => import('./TimetableTable'));
const AcademicHub = React.lazy(() => import('./AcademicHub'));
const TeacherMarksEntry = React.lazy(() => import('./TeacherMarksEntry'));
const MarksOverviewPage = React.lazy(() => import('./MarksOverviewPage'));
const OnlineClassesManager = React.lazy(() => import('./OnlineClassesManager'));
const OnlineClassRoom = React.lazy(() => import('./OnlineClassRoom'));
const AttendanceRegisterPage = React.lazy(() => import('./AttendanceRegisterPage'));

const TIME_SLOTS = [
  '08:30 AM - 09:25 AM', '09:25 AM - 10:20 AM', '10:50 AM - 11:45 AM',
  '11:45 AM - 12:40 PM', '01:30 PM - 03:30 PM'
];
const COLLEGE_SEMESTERS = ['1', '2', '3', '4', '5', '6', '7', '8'];
const DIPLOMA_SEMESTERS = ['1', '2', '3', '4', '5', '6'];
const PUC_YEARS = ['1st PUC', '2nd PUC'];
const SCHOOL_STDS = ['1st Std', '2nd Std', '3rd Std', '4th Std', '5th Std', '6th Std', '7th Std', '8th Std', '9th Std', '10th Std'];
const DIVISIONS = ['A', 'B', 'C', 'D', 'E', 'F'];

function getLocalAttendanceDate() {
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const values = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

// ── Inline Attendance Register ────────────────────────────────────────────────
// Shows the full date-wise attendance table inside the Take Attendance page.
// - Shows last 4 sessions by default; month filter shows all sessions that month
// - CSV includes ALL dates month-wise; PDF prints one month per page
// - Only shows the teacher's assigned course+division
function AttendanceRegisterInline({ courseId, division, refreshKey }) {
  const [register,     setRegister]     = React.useState(null);
  const [loading,      setLoading]      = React.useState(false);
  const [error,        setError]        = React.useState('');
  const [selectedMonth, setSelectedMonth] = React.useState(''); // '' = show last 4
  const tableRef = React.useRef(null);

  React.useEffect(() => {
    if (!courseId) return;
    let cancelled = false;
    setLoading(true); setError('');
    api.getAttendanceRegister(courseId, division || '', selectedMonth || '')
      .then(d  => { if (!cancelled) setRegister(d); })
      .catch(e => { if (!cancelled) setError(e.message || 'Failed to load register'); })
      .finally(()=> { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [courseId, division, refreshKey, selectedMonth]);

  const pctColor = p => p >= 75 ? 'text-emerald-400' : p >= 60 ? 'text-amber-400' : 'text-rose-400';

  // Columns to show in the table: month filter → all; default → last 4
  const visibleCols = React.useMemo(() => {
    if (!register) return [];
    return selectedMonth
      ? register.dateColumns
      : register.dateColumns.slice(-4);
  }, [register, selectedMonth]);

  // ── CSV: all dates, grouped by month ──────────────────────────────────────
  const downloadCSV = () => {
    if (!register) return;
    const { course, division: div, dateColumns, students } = register;
    const lines = [
      `MetricsEdu Attendance Register`,
      `Course: ${course.code} - ${course.title}  |  Division: ${div || 'All'}  |  Teacher: ${course.teacher}`,
      `Generated: ${new Date().toLocaleString('en-IN')}`,
      ''
    ];

    // Group columns by month
    const months = [...new Map(dateColumns.map(c => [c.isoMonth, c.monthLabel])).entries()];
    for (const [iso, label] of months) {
      const cols = dateColumns.filter(c => c.isoMonth === iso);
      lines.push(`"Month: ${label}"`);
      const header = ['#', 'USN', 'Name',
        ...cols.map(c => `${c.label}${c.timeSlot && c.timeSlot !== 'Online' ? ' ' + c.timeSlot : c.type === 'online' ? ' (Online)' : ''}`),
        'Monthly Present', 'Monthly Total', 'Sem % (Overall)'
      ];
      lines.push(header.map(h => `"${h}"`).join(','));
      students.forEach((s, i) => {
        const monthPresent = cols.filter(c => s.attendance[c.key] === 'P').length;
        lines.push([
          i+1, s.usn||'', s.name,
          ...cols.map(c => s.attendance[c.key] || '-'),
          monthPresent, cols.length, `${s.percentage}%`
        ].map(v => `"${v}"`).join(','));
      });
      // Class total row
      lines.push([
        'Class Total', '', '',
        ...cols.map(c => c.totalPresent),
        '', '', ''
      ].map(v => `"${v}"`).join(','));
      lines.push('');
    }

    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' }));
    a.download = `register_${course.code}_${div||'all'}.csv`;
    a.click();
  };

  // ── PDF: one month per page ────────────────────────────────────────────────
  const downloadPDF = () => {
    if (!register) return;
    const { course, division: div, dateColumns, students } = register;
    const months = [...new Map(dateColumns.map(c => [c.isoMonth, c.monthLabel])).entries()];

    let body = '';
    months.forEach(([iso, label], mi) => {
      const cols = dateColumns.filter(c => c.isoMonth === iso);
      const pageBreak = mi > 0 ? 'page-break-before:always;' : '';
      body += `<div style="${pageBreak}padding-top:${mi>0?'8mm':'0'}">
        <h2 style="font-size:13px;margin:0 0 2px">${course.code}: ${course.title} — Div ${div||'All'}</h2>
        <p style="font-size:9px;color:#555;margin:0 0 6px">Month: <b>${label}</b> | Teacher: ${course.teacher} | Generated: ${new Date().toLocaleString('en-IN')}</p>
        <table style="border-collapse:collapse;width:100%;font-size:9px">
          <thead>
            <tr style="background:#1e3a5f;color:#fff">
              <th style="border:1px solid #bbb;padding:3px 5px;text-align:left">#</th>
              <th style="border:1px solid #bbb;padding:3px 5px;text-align:left">USN</th>
              <th style="border:1px solid #bbb;padding:3px 5px;text-align:left">Name</th>
              ${cols.map(c => `<th style="border:1px solid #bbb;padding:3px 5px;text-align:center">${c.label}${c.type==='online'?' 🌐':''}<br><span style="font-weight:normal;font-size:8px">${c.timeSlot!=='Online'?c.timeSlot:''}</span></th>`).join('')}
              <th style="border:1px solid #bbb;padding:3px 5px;text-align:center">P</th>
              <th style="border:1px solid #bbb;padding:3px 5px;text-align:center">Total</th>
              <th style="border:1px solid #bbb;padding:3px 5px;text-align:center">Sem%</th>
            </tr>
          </thead>
          <tbody>
            ${students.map((s, i) => {
              const mp = cols.filter(c => s.attendance[c.key]==='P').length;
              const pctStyle = s.percentage >= 75 ? 'color:#16a34a' : s.percentage >= 60 ? 'color:#d97706' : 'color:#dc2626';
              return `<tr style="${i%2===0?'background:#f8fafc':''}">
                <td style="border:1px solid #bbb;padding:2px 4px">${i+1}</td>
                <td style="border:1px solid #bbb;padding:2px 4px;font-family:monospace">${s.usn||''}</td>
                <td style="border:1px solid #bbb;padding:2px 4px">${s.name}</td>
                ${cols.map(c => {
                  const v = s.attendance[c.key];
                  const style = v==='P' ? 'color:#16a34a;font-weight:700' : v==='A' ? 'color:#dc2626' : 'color:#aaa';
                  return `<td style="border:1px solid #bbb;padding:2px 4px;text-align:center;${style}">${v||'—'}</td>`;
                }).join('')}
                <td style="border:1px solid #bbb;padding:2px 4px;text-align:center;font-weight:700">${mp}</td>
                <td style="border:1px solid #bbb;padding:2px 4px;text-align:center;color:#666">${cols.length}</td>
                <td style="border:1px solid #bbb;padding:2px 4px;text-align:center;font-weight:700;${pctStyle}">${s.percentage}%</td>
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot>
            <tr style="background:#e2e8f0;font-weight:700">
              <td colspan="3" style="border:1px solid #bbb;padding:2px 5px">Class Total</td>
              ${cols.map(c => `<td style="border:1px solid #bbb;padding:2px 4px;text-align:center;color:#16a34a">${c.totalPresent}</td>`).join('')}
              <td colspan="3" style="border:1px solid #bbb;padding:2px 4px;text-align:center">—</td>
            </tr>
          </tfoot>
        </table>
      </div>`;
    });

    const w = window.open('', '_blank');
    w.document.write(`<!DOCTYPE html><html><head><title>Attendance Register — ${course.code}</title>
      <style>body{font-family:sans-serif;margin:12mm}@media print{@page{margin:10mm}}</style>
      </head><body>${body}</body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 400);
  };

  if (!courseId) return null;

  return (
    <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-5 shadow-xl space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <ClipboardList className="w-4 h-4 text-[#00C49F] shrink-0" />
          <span className="text-sm font-bold text-white uppercase tracking-wider">Attendance Register</span>
          {register && <span className="text-xs text-slate-400">{register.students.length} students · {register.dateColumns.length} sessions total</span>}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Month filter */}
          {register?.availableMonths?.length > 0 && (
            <select
              value={selectedMonth}
              onChange={e => setSelectedMonth(e.target.value)}
              className="bg-[#040d1a] border border-[#133966] text-white text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#00a896]"
            >
              <option value="">Last 4 sessions</option>
              {register.availableMonths.map(m => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          )}
          {register && (
            <>
              <button onClick={downloadCSV}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold hover:bg-emerald-500/25 transition">
                <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
              </button>
              <button onClick={downloadPDF}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold hover:bg-rose-500/25 transition">
                <FileText className="w-3.5 h-3.5" /> PDF
              </button>
            </>
          )}
        </div>
      </div>

      {!selectedMonth && register?.dateColumns?.length > 4 && (
        <p className="text-[11px] text-slate-500 -mt-1">Showing last 4 sessions. Select a month above to see all.</p>
      )}

      {loading && <div className="flex items-center justify-center gap-2 py-10 text-slate-400 text-xs"><RefreshCw className="w-4 h-4 animate-spin text-[#00C49F]" /> Loading…</div>}
      {error && !loading && <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs"><AlertCircle className="w-4 h-4 shrink-0" />{error}</div>}

      {register && !loading && (
        register.students.length === 0 ? (
          <div className="py-10 text-center text-slate-500 text-sm">No attendance sessions recorded yet.</div>
        ) : (
          <div className="overflow-auto max-h-[60vh] rounded-xl border border-slate-800">
            <table ref={tableRef} className="text-xs w-full border-collapse">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className="bg-[#0a2540] text-slate-300 px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-0 z-20 w-8">#</th>
                  <th className="bg-[#0a2540] text-slate-300 px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-8 z-20 min-w-[76px]">USN</th>
                  <th className="bg-[#0a2540] text-slate-300 px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-[108px] z-20 min-w-[130px]">Name</th>
                  {visibleCols.map(col => (
                    <th key={col.key}
                      className={`bg-[#0a2540] px-2 py-2.5 border-b border-r border-slate-700 min-w-[64px] text-center ${col.type==='online' ? 'text-blue-300' : 'text-[#00C49F]'}`}>
                      <div className="flex flex-col items-center gap-0.5">
                        {col.type==='online' ? <Wifi className="w-3 h-3 text-blue-400"/> : <Camera className="w-3 h-3 text-[#00C49F]"/>}
                        <span className="font-semibold text-[11px]">{col.label}</span>
                        {col.timeSlot && col.timeSlot !== 'Online' && (
                          <span className="text-slate-500 font-normal text-[9px] leading-none">{col.timeSlot}</span>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="bg-[#0a2540] text-amber-300 px-2 py-2.5 border-b border-r border-slate-700 w-10 text-center">P</th>
                  <th className="bg-[#0a2540] text-amber-300 px-2 py-2.5 border-b border-r border-slate-700 w-10 text-center">Tot</th>
                  <th className="bg-[#0a2540] text-amber-300 px-2 py-2.5 border-b border-slate-700 w-12 text-center">%</th>
                </tr>
              </thead>
              <tbody>
                {register.students.map((s, i) => (
                  <tr key={s.id} className="border-b border-slate-800/60 hover:bg-white/[0.02]">
                    <td className="px-3 py-2 text-slate-500 border-r border-slate-800 sticky left-0 bg-[#071b34]">{i+1}</td>
                    <td className="px-3 py-2 text-slate-300 font-mono text-[11px] border-r border-slate-800 sticky left-8 bg-[#071b34]">{s.usn||'—'}</td>
                    <td className="px-3 py-2 text-white font-medium border-r border-slate-800 sticky left-[108px] bg-[#071b34]">{s.name}</td>
                    {visibleCols.map(col => {
                      const v = s.attendance[col.key];
                      return (
                        <td key={col.key} className="px-2 py-2 text-center border-r border-slate-800">
                          {v==='P' ? <span className="text-emerald-400 font-bold">P</span>
                            : v==='A' ? <span className="text-rose-400">A</span>
                            : <span className="text-slate-600">—</span>}
                        </td>
                      );
                    })}
                    <td className="px-2 py-2 text-center font-bold text-white border-r border-slate-800">{s.totalPresent}</td>
                    <td className="px-2 py-2 text-center text-slate-400 border-r border-slate-800">{s.totalClasses}</td>
                    <td className={`px-2 py-2 text-center font-bold ${pctColor(s.percentage)}`}>{s.percentage}%</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0">
                <tr className="bg-[#0a2540] border-t-2 border-slate-600">
                  <td colSpan={3} className="px-3 py-2 text-slate-300 font-semibold text-left border-r border-slate-700 sticky left-0 bg-[#0a2540]">Class Total</td>
                  {visibleCols.map(col => (
                    <td key={col.key} className="px-2 py-2 text-center text-emerald-400 font-bold border-r border-slate-700">{col.totalPresent}</td>
                  ))}
                  <td colSpan={3} className="px-2 py-2 text-center text-amber-300 font-bold">—</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )
      )}
    </div>
  );
}

export default function TeacherDashboard({ user }) {
  const [activeTab, setActiveTab] = useState(() => getSavedTab(user?.role, 'my-classes'));
  const [liveOnlineRoom, setLiveOnlineRoom] = useState(null);

  // Listen for mobile hamburger menu tab navigation events
  useEffect(() => {
    const handleNav = (e) => {
      if (e.detail?.tab) setActiveTab(e.detail.tab);
    };
    window.addEventListener('metricsedu:navigate-tab', handleNav);
    return () => window.removeEventListener('metricsedu:navigate-tab', handleNav);
  }, []);

  // ── My Assigned Classes (from timetable) ───────────────────────────────────
  const [assignedSlots, setAssignedSlots] = useState([]);       // ALL timetable slots for this teacher
  const [departmentSlots, setDepartmentSlots] = useState([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [activeSlot, setActiveSlot] = useState(null);           // live slot right now
  const [todaySlots, setTodaySlots] = useState([]);             // today's schedule
  const [selectedSlot, setSelectedSlot] = useState(null);       // slot teacher picks to take attendance

  // ── Attendance state ───────────────────────────────────────────────────────
  const [courses, setCourses] = useState([]);
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [classroomName, setClassroomName] = useState('');
  const [timeSlot, setTimeSlot] = useState(TIME_SLOTS[0]);
  const [students, setStudents] = useState([]);
  const [loadingStudents, setLoadingStudents] = useState(false);

  // Attendance window
  const [windowStatus, setWindowStatus] = useState({ allowed: false, reason: 'Loading...', todaySlots: [] });

  // Teacher selfie
  const [teacherSelfiePreview, setTeacherSelfiePreview] = useState(user?.profileImage || '/logo.jpg');
  const [teacherSelfieFile, setTeacherSelfieFile] = useState(null);

  // Timetable tab
  const [timetableScope, setTimetableScope] = useState('assigned');
  const [timetableCohort, setTimetableCohort] = useState('ALL');
  const [selectedTimetableDiv, setSelectedTimetableDiv] = useState('A');
  const [loadingTimetable, setLoadingTimetable] = useState(false);

  // Classroom photos (up to 5 group photos — a student matched in ANY photo is marked Present)
  const [classroomPhotos, setClassroomPhotos] = useState([]); // [{ id, file, preview, isSample, result }]
  const [activePhotoIdx, setActivePhotoIdx] = useState(0);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeStatus, setAnalyzeStatus] = useState(''); // step-by-step progress text
  const [studentStatusMap, setStudentStatusMap] = useState({});
  const [overriddenMap, setOverriddenMap] = useState({});

  const activePhoto = classroomPhotos[activePhotoIdx] || classroomPhotos[0] || null;
  const imagePreview = activePhoto?.preview || null;
  const imageFile = activePhoto?.file || null;
  const isSamplePhoto = Boolean(activePhoto?.isSample);
  const detectionResults = activePhoto?.result || null;

  // Sessions
  const [sessions, setSessions] = useState([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [historySemester, setHistorySemester] = useState('all');
  const [historyCourseId, setHistoryCourseId] = useState('all');
  const [historyDivision, setHistoryDivision] = useState('all');
  const [savingAttendance, setSavingAttendance] = useState(false);
  const [successBanner, setSuccessBanner] = useState('');
  const [lastSavedSession, setLastSavedSession] = useState(null);
  const [previewPhotoModal, setPreviewPhotoModal] = useState(null);
  const [taggingFace, setTaggingFace] = useState(null); // { faceIndex, box, descriptor, cropUrl }
  const [tagSearch, setTagSearch] = useState('');
  const [taggingSaving, setTaggingSaving] = useState(false);
  const [hoveringFace, setHoveringFace] = useState(null);
  const learnedStudentIdsRef = useRef(new Set());

  const fileInputRef = useRef(null);
  const teacherFileInputRef = useRef(null);
  const canvasRef = useRef(null);
  const imgRef = useRef(null);
  const sessionsRequestId = useRef(0);
  const analyzeInFlightRef = useRef(false);
  const classroomPreviewUrlRef = useRef('');
  const loadedRosterKeyRef = useRef('');
  const studentsRequestId = useRef(0);
  const hasUserSelectedPhotoRef = useRef(false);

  useEffect(() => {
    saveActiveTab(user?.role, activeTab);
    window.dispatchEvent(new CustomEvent('metricsedu:tab-changed', { detail: { tab: activeTab } }));
  }, [activeTab, timetableScope, user?.role]);

  const needsDepartmentTimetable = activeTab === 'timetable' && timetableScope === 'department';
  useEffect(() => {
    loadAssignedSlots(needsDepartmentTimetable);
  }, [needsDepartmentTimetable, user?._id]);

  useEffect(() => {
    if (activeTab === 'history') loadPastSessions();
    // Pre-warm face-api models in the background when teacher opens take-attendance
    // so models are already loaded when they hit Analyze (eliminates the first-scan freeze)
    if (activeTab === 'take-attendance') {
      import('../utils/faceUtils').then(({ loadFaceModels }) => {
        loadFaceModels().catch(() => {}); // silent — errors show at scan time
      });
    }
  }, [activeTab, historySemester, historyCourseId, historyDivision]);

  // ─────────────────────────────────────────────────────────────────────────
  // Load on mount
  // ─────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    loadCourses();
  }, []);

  useEffect(() => () => {
    if (classroomPreviewUrlRef.current) {
      URL.revokeObjectURL(classroomPreviewUrlRef.current);
    }
  }, []);

  // Keep canvas in sync when switching between the up-to-5 uploaded photos
  useEffect(() => {
    if (!activePhoto?.preview || !activePhoto?.result || !canvasRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        const { drawClassroomCanvas } = await import('../utils/faceUtils');
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = activePhoto.preview;
        img.onload = () => {
          if (!cancelled && canvasRef.current) {
            drawClassroomCanvas(canvasRef.current, img, activePhoto.result.detections || []);
          }
        };
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [activePhotoIdx, activePhoto?.preview, activePhoto?.result]);

  // ── Load all timetable slots assigned to this teacher ───────────────────
  const loadAssignedSlots = async (includeDepartment = false) => {
    setLoadingSlots(true);
    setLoadingTimetable(true);
    try {
      const data = await api.getTeacherTimetable(user._id, includeDepartment);
      const slots = data.slots || [];
      setAssignedSlots(slots);
      if (includeDepartment || data.departmentSlots?.length) {
        setDepartmentSlots(data.departmentSlots || []);
      }
      const cohortSlots = data.departmentSlots?.length ? data.departmentSlots : slots;
      const firstSlot = cohortSlots[0];
      if (firstSlot) {
        const cohort = user?.institutionType === 'pu_college'
          ? firstSlot.pucYear
          : user?.institutionType === 'school'
            ? firstSlot.standard
            : String(firstSlot.semester || firstSlot.course?.semester || '');
        if (cohort) setTimetableCohort(cohort);
      }

      // Determine today's slots
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const todayName = dayNames[new Date().getDay()];
      const todays = slots.filter(s => s.day === todayName);
      setTodaySlots(todays);

      // Find the currently active slot (within time window)
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const live = todays.find(s => {
        const start = s.startMinutes || parseTimeStr(s.timeSlot?.split(/[-–]/)[0]);
        const end = s.endMinutes || parseTimeStr(s.timeSlot?.split(/[-–]/)[1] || '');
        return nowMin >= start && nowMin <= end + 30;
      });
      setActiveSlot(live || null);
      if (live && !selectedCourseId) {
        setSelectedSlot(live);
        setSelectedCourseId(live.course?._id || '');
        setTimeSlot(live.timeSlot);
        setClassroomName(live.classroom || '');
      }
    } catch (e) {
      console.error('Error loading teacher timetable:', e);
    } finally {
      setLoadingSlots(false);
      setLoadingTimetable(false);
    }
  };

  function parseTimeStr(t) {
    if (!t) return 0;
    let s = t.trim().toLowerCase();
    const pm = s.includes('pm'); const am = s.includes('am');
    s = s.replace(/[ap]m/g, '').trim();
    let [h, m] = s.split(':').map(Number);
    if (pm && h < 12) h += 12;
    if (am && h === 12) h = 0;
    if (!pm && !am && h >= 1 && h <= 6) h += 12;
    return (h || 0) * 60 + (m || 0);
  }

  const loadCourses = async () => {
    try {
      const data = await api.getTeacherCourses();
      setCourses(data.courses || []);
      if (!selectedCourseId && data.courses?.length > 0) {
        setSelectedCourseId(data.courses[0]._id);
      }
    } catch (e) { console.error(e); }
  };

  const loadPastSessions = async () => {
    const requestId = ++sessionsRequestId.current;
    setLoadingSessions(true);
    try {
      const filters = {
        courseId: historyCourseId === 'all' ? '' : historyCourseId,
        semester: historySemester === 'all' ? '' : historySemester,
        division: historyDivision === 'all' ? '' : historyDivision
      };
      const data = await api.getTeacherSessions(filters);
      if (requestId === sessionsRequestId.current) setSessions(data.sessions || []);
    } catch (e) { console.error(e); }
    finally {
      if (requestId === sessionsRequestId.current) setLoadingSessions(false);
    }
  };

  const historyCourseMap = new Map(
    [...courses, ...assignedSlots.map(slot => slot.course)]
      .filter(course => course?._id)
      .map(course => [course._id.toString(), course])
  );
  const allocatedHistoryCourses = [...historyCourseMap.values()];
  const historySemesterOptions = [...new Set(
    allocatedHistoryCourses
      .map(course => course.semester)
      .filter(semester => semester !== null && semester !== undefined && semester !== '')
      .map(String)
  )].sort((a, b) => Number(a) - Number(b));
  const historyCourseOptions = allocatedHistoryCourses.filter(course =>
    historySemester === 'all' || String(course.semester) === historySemester
  );
  const historyDivisionOptions = [...new Set(
    assignedSlots
      .filter(slot =>
        (historySemester === 'all' || String(slot.semester || slot.course?.semester) === historySemester) &&
        (historyCourseId === 'all' || slot.course?._id?.toString() === historyCourseId)
      )
      .map(slot => String(slot.division || '').trim().toUpperCase())
      .filter(Boolean)
  )].sort();

  // ── Check attendance window whenever course changes ──────────────────────
  useEffect(() => {
    if (!selectedCourseId) {
      setWindowStatus({ allowed: false, reason: 'Select a course to check its schedule.', todaySlots: [] });
      return;
    }

    let active = true;
    const division = selectedSlot?.course?._id === selectedCourseId ? selectedSlot.division : '';
    const refreshWindowStatus = () => {
      api.checkAttendanceWindow(selectedCourseId, division, timeSlot)
        .then(d => {
          if (active) setWindowStatus({ allowed: d.allowed, reason: d.reason, todaySlots: d.todaySlots || [] });
        })
        .catch(() => {
          if (active) setWindowStatus({ allowed: false, reason: 'Could not verify the class schedule.', todaySlots: [] });
        });
    };

    refreshWindowStatus();
    const intervalId = setInterval(refreshWindowStatus, 30000);
    window.addEventListener('focus', refreshWindowStatus);
    return () => {
      active = false;
      clearInterval(intervalId);
      window.removeEventListener('focus', refreshWindowStatus);
    };
  }, [selectedCourseId, selectedSlot, timeSlot]);

  useEffect(() => {
    if (!selectedCourseId) {
      loadedRosterKeyRef.current = '';
      return;
    }
    const selectedDivision = selectedSlot?.course?._id === selectedCourseId
      ? (selectedSlot.division || '')
      : '';
    const rosterKey = `${selectedCourseId}:${selectedDivision}`;
    if (loadedRosterKeyRef.current === rosterKey) return;
    loadedRosterKeyRef.current = rosterKey;
    loadStudents(selectedCourseId, selectedDivision);
  }, [selectedCourseId, selectedSlot]);

  const clearClassroomPhotos = () => {
    hasUserSelectedPhotoRef.current = false;
    setClassroomPhotos(prev => {
      prev.forEach(p => {
        if (p.preview?.startsWith('blob:')) URL.revokeObjectURL(p.preview);
      });
      return [];
    });
    setActivePhotoIdx(0);
  };

  const loadStudents = async (cId, division, clearPhoto = false) => {
    const requestId = ++studentsRequestId.current;
    setLoadingStudents(true);
    if (clearPhoto) {
      clearClassroomPhotos();
    }
    try {
      const data = await api.getCourseStudents(cId, division);
      if (requestId !== studentsRequestId.current) return;
      setStudents(data.students || []);
      const map = {};
      (data.students || []).forEach(s => { map[s._id] = 'Absent'; });
      setStudentStatusMap(map);
      setOverriddenMap({});
    } catch (e) { console.error(e); }
    finally {
      if (requestId === studentsRequestId.current) setLoadingStudents(false);
    }
  };

  // When a slot is picked from "My Classes" panel
  const handleSelectSlot = (slot) => {
    clearClassroomPhotos();
    setSelectedSlot(slot);
    setSelectedCourseId(slot.course?._id || '');
    setTimeSlot(slot.timeSlot || TIME_SLOTS[0]);
    setClassroomName(slot.classroom || '');
    setActiveTab('take-attendance');
  };

  // Photo handlers (supports up to 5 group photos)
  const handlePhotoUpload = async (e) => {
    if (!isWindowOpen) return;
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const remainingSlots = Math.max(0, 5 - classroomPhotos.length);
    if (remainingSlots === 0) {
      alert('You can add up to 5 classroom photos. Remove one to add another.');
      return;
    }
    const toProcess = files.slice(0, remainingSlots);
    setSuccessBanner('');
    hasUserSelectedPhotoRef.current = true;
    try {
      const prepared = await Promise.all(toProcess.map(async (file, idx) => {
        const optimizedFile = await compressClassroomPhoto(file);
        const preview = URL.createObjectURL(optimizedFile);
        return {
          id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
          file: optimizedFile,
          preview,
          isSample: false,
          result: null
        };
      }));
      setClassroomPhotos(prev => {
        const next = [...prev, ...prepared].slice(0, 5);
        setActivePhotoIdx(prev.length);
        return next;
      });
    } catch (error) {
      alert(error.message || 'Could not prepare the classroom photo.');
    }
  };

  const handleUseSampleClassroom = (path = '/classroom_60_divA.jpg') => {
    if (!isWindowOpen) return;
    hasUserSelectedPhotoRef.current = true;
    setSuccessBanner('');
    setClassroomPhotos(prev => {
      const existingIdx = prev.findIndex(p => p.isSample && p.preview === path);
      if (existingIdx !== -1) {
        setActivePhotoIdx(existingIdx);
        return prev;
      }
      if (prev.length >= 5) {
        alert('You can add up to 5 classroom photos. Remove one to add another.');
        return prev;
      }
      const next = [...prev, {
        id: `sample-${Date.now()}`,
        file: null,
        preview: path,
        isSample: true,
        result: null
      }];
      setActivePhotoIdx(next.length - 1);
      return next;
    });
  };

  const handleRemoveClassroomPhoto = (idxToRemove) => {
    setClassroomPhotos(prev => {
      const target = prev[idxToRemove];
      if (target?.preview?.startsWith('blob:')) URL.revokeObjectURL(target.preview);
      const next = prev.filter((_, i) => i !== idxToRemove);
      setActivePhotoIdx(cur => (next.length === 0 ? 0 : Math.min(cur, next.length - 1)));
      return next;
    });
  };

  const handleAnalyzePhoto = async () => {
    if (!isWindowOpen || classroomPhotos.length === 0 || analyzeInFlightRef.current) return;
    analyzeInFlightRef.current = true;
    setIsAnalyzing(true); setAnalyzeStatus('Loading AI models…'); setSuccessBanner('');
    try {
      const { detectClassroomFaces, drawClassroomCanvas, loadFaceModels } = await import('../utils/faceUtils');
      await loadFaceModels();

      const targetDivision = selectedSlot?.course?._id === selectedCourseId ? selectedSlot.division : '';
      const updatedPhotos = [...classroomPhotos];
      const matchedUnionIds = new Set();
      let totalFacesAll = 0;

      for (let i = 0; i < updatedPhotos.length; i++) {
        const photo = updatedPhotos[i];
        setAnalyzeStatus(
          updatedPhotos.length > 1
            ? `Scanning photo ${i + 1} of ${updatedPhotos.length}…`
            : 'Loading classroom photo…'
        );
        await new Promise(r => setTimeout(r, 0));

        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = photo.preview;
        await new Promise((resolve, reject) => {
          const timeoutId = setTimeout(() => reject(new Error('The photo took too long to load. Please use a smaller image.')), 15000);
          img.onload = () => { clearTimeout(timeoutId); resolve(); };
          img.onerror = () => { clearTimeout(timeoutId); reject(new Error('Could not load the classroom photo.')); };
        });

        setAnalyzeStatus(
          updatedPhotos.length > 1
            ? `Detecting & matching faces in photo ${i + 1} of ${updatedPhotos.length}…`
            : 'Detecting & matching faces…'
        );
        await new Promise(r => setTimeout(r, 0));

        const photoPayload = photo.file || photo.preview;
        const result = await detectClassroomFaces(photoPayload, students, selectedCourseId, targetDivision, img, timeSlot);
        updatedPhotos[i] = { ...photo, result };
        totalFacesAll += result?.totalFaces || 0;

        if (result?.detections?.length > 0) {
          result.detections.forEach(d => {
            if (d.isMatch && d.student) {
              const sid = (d.student._id || d.student.id || d.student).toString();
              matchedUnionIds.add(sid);
            }
          });
        }
      }

      const updated = {};
      students.forEach(s => { updated[s._id] = 'Absent'; });
      matchedUnionIds.forEach(sid => { updated[sid] = 'Present'; });

      setClassroomPhotos(updatedPhotos);
      setStudentStatusMap(updated);
      learnedStudentIdsRef.current = new Set();
      setAnalyzeStatus('');

      const activeRes = updatedPhotos[activePhotoIdx]?.result || updatedPhotos[0]?.result;
      if (totalFacesAll === 0) {
        setSuccessBanner('⚠️ No human face detected in the uploaded photo(s). All students remain Absent.');
      } else if (matchedUnionIds.size === 0) {
        if ((activeRes?.registeredProfileCount || 0) === 0) {
          setSuccessBanner('⚠️ Faces detected, but no enrolled student has a registered profile photo or face descriptor. Re-register profile photos to enable recognition.');
        } else {
          setSuccessBanner('⚠️ Faces detected, but the matches were not reliable enough to name. 0 students marked Present.');
        }
      } else {
        setSuccessBanner(
          `✓ AI Vision recognized ${matchedUnionIds.size} unique student(s) across ${updatedPhotos.length} photo${updatedPhotos.length > 1 ? 's' : ''} (${totalFacesAll} total face(s) detected)!`
        );
      }

      const activeItem = updatedPhotos[activePhotoIdx] || updatedPhotos[0];
      if (activeItem?.result && canvasRef.current) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = activeItem.preview;
        img.onload = () => {
          if (canvasRef.current) drawClassroomCanvas(canvasRef.current, img, activeItem.result.detections || []);
        };
      }
    } catch (e) {
      setAnalyzeStatus('');
      alert('Face recognition error: ' + e.message);
    }
    finally {
      analyzeInFlightRef.current = false;
      setIsAnalyzing(false);
      setAnalyzeStatus('');
    }
  };

  const handleToggleStatus = (studentId, newStatus) => {
    setStudentStatusMap(p => ({ ...p, [studentId]: newStatus }));
    setOverriddenMap(p => ({ ...p, [studentId]: true }));
  };

  const findFaceAtEvent = (e) => {
    const canvas = canvasRef.current;
    const detections = detectionResults?.detections;
    if (!canvas || !detections?.length) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const cx = (e.clientX - rect.left) * (canvas.width / rect.width);
    const cy = (e.clientY - rect.top) * (canvas.height / rect.height);
    const labelPad = Math.max(28, Math.round(canvas.width / 40));
    return detections.find(d => {
      if (!d.box) return false;
      const { x, y, width, height } = d.box;
      return cx >= x - 6 && cx <= x + width + 6 && cy >= y - labelPad && cy <= y + height + 6;
    }) || null;
  };

  const handleCanvasMouseMove = (e) => {
    setHoveringFace(findFaceAtEvent(e));
  };

  const createFaceCropUrl = (img, box) => {
    try {
      if (!img || !box) return '';
      const pad = 0.25;
      const sx = Math.max(0, Math.floor(box.x - box.width * pad));
      const sy = Math.max(0, Math.floor(box.y - box.height * pad));
      const sw = Math.min(img.naturalWidth - sx, Math.ceil(box.width * (1 + 2 * pad)));
      const sh = Math.min(img.naturalHeight - sy, Math.ceil(box.height * (1 + 2 * pad)));
      if (sw <= 0 || sh <= 0) return '';
      const c = document.createElement('canvas');
      c.width = 160; c.height = 160;
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, 160, 160);
      return c.toDataURL('image/jpeg', 0.9);
    } catch {
      return '';
    }
  };

  const handleCanvasClick = async (e) => {
    const hit = findFaceAtEvent(e);
    if (!hit) return;
    let cropUrl = '';
    try {
      if (imagePreview) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = imagePreview;
        await new Promise((res, rej) => {
          img.onload = res;
          img.onerror = rej;
        });
        cropUrl = createFaceCropUrl(img, hit.box);
      }
    } catch {}
    setTagSearch('');
    setTaggingFace({ ...hit, cropUrl });
  };

  const isStudentMatchedInPhotos = (photos, targetSid) =>
    photos.some(p =>
      (p.result?.detections || []).some(
        d => d.isMatch && d.student && (d.student._id || d.student.id || d.student).toString() === targetSid
      )
    );

  const handleAssignFace = async (student) => {
    if (!taggingFace || !student) return;
    setTaggingSaving(true);
    try {
      const sid = student._id.toString();
      const prevStudentId =
        taggingFace.isMatch && taggingFace.student
          ? (taggingFace.student._id || taggingFace.student.id || taggingFace.student).toString()
          : null;

      handleToggleStatus(sid, 'Present');

      // Update detection box immediately in the active photo so canvas reflects the assigned student
      const updatedDetections = (detectionResults?.detections || []).map(d =>
        d.faceIndex === taggingFace.faceIndex
          ? { ...d, isMatch: true, student, confidence: 100 }
          : d
      );
      const matchedCount = updatedDetections.filter(d => d.isMatch).length;
      const updatedPhotos = classroomPhotos.map((p, idx) =>
        idx === activePhotoIdx && p.result
          ? { ...p, result: { ...p.result, detections: updatedDetections, matchedCount } }
          : p
      );
      setClassroomPhotos(updatedPhotos);

      if (prevStudentId && prevStudentId !== sid && !isStudentMatchedInPhotos(updatedPhotos, prevStudentId)) {
        handleToggleStatus(prevStudentId, 'Absent');
      }

      if (canvasRef.current && imagePreview) {
        const { drawClassroomCanvas } = await import('../utils/faceUtils');
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = imagePreview;
        img.onload = () => {
          if (canvasRef.current) drawClassroomCanvas(canvasRef.current, img, updatedDetections);
        };
      }

      // Extract 128D descriptors from this exact box and teach AI immediately
      const descriptorsToLearn = [];
      if (Array.isArray(taggingFace.descriptor) && taggingFace.descriptor.length === 128) {
        descriptorsToLearn.push(taggingFace.descriptor);
      }
      if (imagePreview) {
        try {
          const { extractDescriptorFromRegion, invalidateStudentCache } = await import('../utils/faceUtils');
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.src = imagePreview;
          await new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error('timeout')), 8000);
            img.onload = () => { clearTimeout(t); res(); };
            img.onerror = () => { clearTimeout(t); rej(new Error('load failed')); };
          });
          const regionDescs = await extractDescriptorFromRegion(img, taggingFace.box);
          if (Array.isArray(regionDescs)) descriptorsToLearn.push(...regionDescs);

          if (descriptorsToLearn.length > 0 || taggingFace.cropUrl) {
            const res = await api.learnDescriptor(sid, descriptorsToLearn, taggingFace.cropUrl || null);
            invalidateStudentCache(sid);
            learnedStudentIdsRef.current.add(sid);
            if (Array.isArray(res?.faceDescriptorVariants)) {
              setStudents(prev => prev.map(s =>
                s._id?.toString() === sid
                  ? { ...s, faceRegistered: true, faceDescriptorVariants: res.faceDescriptorVariants }
                  : s
              ));
            }
            if (res?.learned) {
              setSuccessBanner(`🧠 Marked ${student.name} Present and remembered their face for future recognition!`);
            } else {
              setSuccessBanner(`✓ Marked ${student.name} Present (face already in profile).`);
            }
          }
        } catch (err) {
          console.warn('[Face Tagging] Learn failed:', err.message);
          setSuccessBanner(`✓ Marked ${student.name} Present.`);
        }
      }
      setTaggingFace(null);
    } finally {
      setTaggingSaving(false);
    }
  };

  const handleClearMatchedFace = async () => {
    if (!taggingFace) return;
    const prevStudentId =
      taggingFace.isMatch && taggingFace.student
        ? (taggingFace.student._id || taggingFace.student.id || taggingFace.student).toString()
        : null;

    const updatedDetections = (detectionResults?.detections || []).map(d =>
      d.faceIndex === taggingFace.faceIndex
        ? { ...d, isMatch: false, student: null, confidence: 0 }
        : d
    );
    const matchedCount = updatedDetections.filter(d => d.isMatch).length;
    const updatedPhotos = classroomPhotos.map((p, idx) =>
      idx === activePhotoIdx && p.result
        ? { ...p, result: { ...p.result, detections: updatedDetections, matchedCount } }
        : p
    );
    setClassroomPhotos(updatedPhotos);

    if (prevStudentId && !isStudentMatchedInPhotos(updatedPhotos, prevStudentId)) {
      handleToggleStatus(prevStudentId, 'Absent');
    }

    if (canvasRef.current && imagePreview) {
      const { drawClassroomCanvas } = await import('../utils/faceUtils');
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = imagePreview;
      img.onload = () => {
        if (canvasRef.current) drawClassroomCanvas(canvasRef.current, img, updatedDetections);
      };
    }
    setTaggingFace(null);
  };

  const handleSaveAttendance = async () => {
    if (!selectedCourseId) { alert('Please select a course.'); return; }
    if (!isWindowOpen) { alert(windowStatus.reason); return; }
    setSavingAttendance(true); setSuccessBanner('');
    try {
      const primaryPhoto = classroomPhotos[0] || activePhoto;
      // Upload teacher + primary classroom photos in parallel to cut wait time in half
      const [teacherPhotoUrl, classroomPhotoUrl] = await Promise.all([
        teacherSelfieFile  ? api.uploadBlob(teacherSelfieFile, 'classroom') : Promise.resolve(null),
        primaryPhoto?.file ? api.uploadBlob(primaryPhoto.file, 'classroom') : Promise.resolve(null)
      ]);

      const formData = new FormData();
      formData.append('courseId',   selectedCourseId);
      formData.append('classroom',  classroomName);
      formData.append('timeSlot',   timeSlot);
      if (selectedSlot?.course?._id === selectedCourseId)
        formData.append('division', selectedSlot.division);

      // Teacher photo
      if (teacherPhotoUrl)        formData.append('teacherPhotoUrl', teacherPhotoUrl);
      else if (teacherSelfieFile) formData.append('teacherPhoto',    teacherSelfieFile);
      else if (teacherSelfiePreview) formData.append('teacherPhoto', teacherSelfiePreview);

      // Classroom photo
      if (classroomPhotoUrl)                              formData.append('classroomPhotoUrl', classroomPhotoUrl);
      else if (primaryPhoto?.file)                        formData.append('classroomPhoto',    primaryPhoto.file);
      else if (primaryPhoto?.isSample && primaryPhoto?.preview) formData.append('samplePhotoUrl', primaryPhoto.preview);

      // Merge detections across all analyzed photos (any student matched in any photo is kept)
      const mergedDetections = [];
      const seenMatchedIds = new Set();
      for (const p of classroomPhotos) {
        for (const d of (p.result?.detections || [])) {
          if (d.isMatch && d.student) {
            const sid = (d.student._id || d.student.id || d.student).toString();
            if (seenMatchedIds.has(sid)) continue;
            seenMatchedIds.add(sid);
          }
          mergedDetections.push({
            faceIndex: mergedDetections.length,
            box:       d.box,
            isMatch:   d.isMatch,
            student:   d.student ? { _id: d.student._id || d.student.id, name: d.student.name, usn: d.student.usn } : null,
            confidence: d.confidence
          });
        }
      }
      if (mergedDetections.length > 0) {
        formData.append('detections', JSON.stringify(mergedDetections));
      }
      formData.append('manualOverrides',   JSON.stringify(studentStatusMap));

      const res = await api.submitClassroomAttendance(formData);
      setLastSavedSession(res.session);
      setSuccessBanner(`Attendance saved! ${res.session.totalPresent}/${res.session.totalEnrolled} present.`);
      loadPastSessions();
      window.scrollTo({ top: 0, behavior: 'smooth' });

      // ── Background face learning ──────────────────────────────────────────
      // Trains the system automatically from teacher corrections across all uploaded photos
      // and persists 128D + 512D embeddings to MongoDB so any device recognizes the face.
      const learningPhotos = classroomPhotos.map(photo => ({
        ...photo, learningPreview: photo.file ? URL.createObjectURL(photo.file) : photo.preview
      }));
      void (async () => {
      try {
        const { extractDescriptorFromRegion, invalidateStudentCache } = await import('../utils/faceUtils');
        let learnedCount = 0;

        // Collect detections paired with their source photo across all analyzed photos
        const aiMatchedBySid = new Map();
        const unmatchedItems = [];
        for (const photo of learningPhotos) {
          if (!photo?.preview || !photo?.result?.detections?.length) continue;
          for (const d of photo.result.detections) {
            if (!d.box) continue;
            if (d.isMatch && d.student) {
              const matchedSid = (d.student._id || d.student.id || d.student).toString();
              if (!aiMatchedBySid.has(matchedSid)) {
                aiMatchedBySid.set(matchedSid, { preview: photo.learningPreview, detection: d });
              }
            } else if (!d.isMatch) {
              unmatchedItems.push({ preview: photo.learningPreview, detection: d });
            }
          }
        }

        const loadedImgCache = new Map();
        const getLoadedPhotoImg = async (previewUrl) => {
          if (!previewUrl) return null;
          if (loadedImgCache.has(previewUrl)) return loadedImgCache.get(previewUrl);
          try {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.src = previewUrl;
            await new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error('timeout')), 10000);
              img.onload = () => { clearTimeout(t); res(); };
              img.onerror = () => { clearTimeout(t); rej(new Error('load failed')); };
            });
            loadedImgCache.set(previewUrl, img);
            return img;
          } catch {
            loadedImgCache.set(previewUrl, null);
            return null;
          }
        };

        for (const [sid, finalStatus] of Object.entries(studentStatusMap)) {
          const wasOverridden = overriddenMap[sid];
          if (!wasOverridden || learnedStudentIdsRef.current.has(sid)) continue;

          if (finalStatus === 'Present') {
            // Only learn automatically from an unambiguous box: their matched box, or a single unmatched face
            const candidate = aiMatchedBySid.get(sid) || (unmatchedItems.length === 1 ? unmatchedItems[0] : null);
            if (!candidate) continue;

            const photoImg = await getLoadedPhotoImg(candidate.preview);
            if (!photoImg) continue;

            const descriptorsToLearn = [];
            if (Array.isArray(candidate.detection.descriptor) && candidate.detection.descriptor.length === 128) {
              descriptorsToLearn.push(candidate.detection.descriptor);
            }
            const regionDescs = await extractDescriptorFromRegion(photoImg, candidate.detection.box);
            if (Array.isArray(regionDescs)) descriptorsToLearn.push(...regionDescs);
            const cropUrl = createFaceCropUrl(photoImg, candidate.detection.box);
            if (descriptorsToLearn.length === 0 && !cropUrl) continue;

            try {
              const result = await api.learnDescriptor(sid, descriptorsToLearn, cropUrl || null);
              invalidateStudentCache(sid);
              learnedStudentIdsRef.current.add(sid);
              if (Array.isArray(result?.faceDescriptorVariants)) {
                setStudents(prev => prev.map(s =>
                  s._id?.toString() === sid
                    ? { ...s, faceRegistered: true, faceDescriptorVariants: result.faceDescriptorVariants }
                    : s
                ));
              }
              if (result?.learned) {
                learnedCount++;
                console.info(`[Face Learning] ✓ Learned ${descriptorsToLearn.length} variant(s) for student ${sid} (total stored: ${result.variantCount})`);
              }
            } catch (e) {
              console.warn('[Face Learning] Save failed:', e.message);
            }
          }
        }

        if (learnedCount > 0) {
          setSuccessBanner(prev =>
            prev + ` 🧠 AI self-trained on ${learnedCount} student${learnedCount > 1 ? 's' : ''} — will recognize them across all devices.`
          );
        }
      } catch (learningErr) {
        // Learning errors must never block or alert the teacher
        console.warn('[Face Learning] Background learning error:', learningErr.message);
      } finally {
        for (const photo of learningPhotos) if (photo.file) URL.revokeObjectURL(photo.learningPreview);
      }
      })();
    } catch (e) { alert('Failed to save: ' + e.message); }
    finally { setSavingAttendance(false); }
  };

  const selectedCourse = courses.find(c => c._id === selectedCourseId);
  const presentCount = Object.values(studentStatusMap).filter(s => s === 'Present').length;
  const attendanceRate = students.length > 0 ? Math.round((presentCount / students.length) * 100) : 0;

  // Determine if attendance submission is allowed
  const isWindowOpen = windowStatus.allowed;

  // Group assigned slots by day for the "My Classes" view
  const slotsByDay = assignedSlots.reduce((acc, slot) => {
    if (!acc[slot.day]) acc[slot.day] = [];
    acc[slot.day].push(slot);
    return acc;
  }, {});
  const orderedDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const timetableSourceSlots = timetableScope === 'department' ? departmentSlots : assignedSlots;
  const isPucTeacher = user?.institutionType === 'pu_college';
  const isSchoolTeacher = user?.institutionType === 'school';
  const isDiplomaTeacher = user?.institutionType === 'diploma';
  const teacherBranchLabel = isPucTeacher
    ? (user?.pucDept || user?.department || '')
    : isSchoolTeacher
      ? (user?.standard || '')
      : (user?.branch || user?.department || '');
  const branchDefaultCohorts = isPucTeacher
    ? PUC_YEARS
    : isSchoolTeacher
      ? SCHOOL_STDS
      : isDiplomaTeacher
        ? DIPLOMA_SEMESTERS
        : COLLEGE_SEMESTERS;
  const getTimetableCohort = slot => isPucTeacher
    ? slot.pucYear || slot.course?.pucYear || ''
    : isSchoolTeacher
      ? slot.standard || slot.course?.standard || ''
      : String(slot.semester || slot.course?.semester || '');
  const slotCohorts = timetableSourceSlots.map(getTimetableCohort).filter(Boolean);
  const timetableCohorts = (
    timetableScope === 'department'
      ? [...new Set([...branchDefaultCohorts, ...slotCohorts])]
      : [...new Set(slotCohorts)]
  ).sort((a, b) => /^\d+$/.test(a) && /^\d+$/.test(b) ? Number(a) - Number(b) : a.localeCompare(b));
  const activeTimetableCohort = timetableCohort === 'ALL'
    ? 'ALL'
    : timetableCohorts.includes(timetableCohort)
      ? timetableCohort
      : timetableCohorts[0] || '';
  const slotDivisions = timetableSourceSlots.map(slot => (slot.division || 'A').toUpperCase()).filter(Boolean);
  const timetableDivisions = (
    timetableScope === 'department'
      ? [...new Set([...DIVISIONS, ...slotDivisions])]
      : [...new Set(slotDivisions)]
  ).sort();
  const activeTimetableDivision = selectedTimetableDiv === 'ALL'
    ? 'ALL'
    : timetableDivisions.includes(selectedTimetableDiv)
      ? selectedTimetableDiv
      : timetableDivisions[0] || 'A';
  const timetableSlots = timetableSourceSlots.filter(slot =>
    (activeTimetableDivision === 'ALL' || (slot.division || 'A').toUpperCase() === activeTimetableDivision) &&
    (activeTimetableCohort === 'ALL' || !activeTimetableCohort || getTimetableCohort(slot) === activeTimetableCohort)
  );

  if (liveOnlineRoom) {
    return (
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8">
        <OnlineClassRoom
          classId={liveOnlineRoom._id || liveOnlineRoom.sessionId || liveOnlineRoom}
          user={user}
          onLeave={() => setLiveOnlineRoom(null)}
          onClassEnded={() => {
            setLiveOnlineRoom(null);
            loadPastSessions();
          }}
        />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8 space-y-4 sm:space-y-6">

      {/* Header */}
      <div>
        <div>
          <div className="flex items-center gap-2">
            <span className="p-1 px-2.5 rounded-lg bg-[#00a896]/15 text-[#00C49F] font-mono text-xs font-bold border border-[#00a896]/30">FACULTY PORTAL</span>
            <span className="text-xs text-slate-400 font-mono">ID: {user?.teacherId}</span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold text-white mt-1.5 tracking-tight">Welcome, {user?.name}</h1>
          <p className="text-xs sm:text-sm text-cyan-200/70 font-medium">Smart Classroom Attendance · Timetable · Session Reports</p>
        </div>
      </div>

      {/* Success banner */}
      {successBanner && (
        <div className="p-4 rounded-2xl bg-[#00a896]/15 border border-[#00a896]/40 text-[#67e8f9] text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
          <div className="flex items-center gap-2.5"><CheckCircle2 className="w-5 h-5 text-[#00C49F] shrink-0" /><span className="font-semibold">{successBanner}</span></div>
          <div className="flex items-center gap-2">
            {lastSavedSession && (
              <>
                <button onClick={() => downloadAttendance(lastSavedSession, 'pdf')} className="px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-bold flex items-center gap-1">
                  <FileText className="w-3.5 h-3.5" /> PDF
                </button>
                <button onClick={() => downloadAttendance(lastSavedSession, 'excel')} className="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-bold flex items-center gap-1">
                  <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
                </button>
                <button onClick={() => downloadAttendance(lastSavedSession, 'csv')} className="px-2.5 py-1 rounded-lg bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-xs font-bold flex items-center gap-1">
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
              </>
            )}
            <button onClick={() => setSuccessBanner('')} className="text-xs text-[#00C49F] hover:underline font-mono ml-2">Dismiss</button>
          </div>
        </div>
      )}

      {/* ====================================================================
          TAB: MY ASSIGNED CLASSES (from timetable)
      ==================================================================== */}
      {activeTab === 'my-classes' && (
        <div className="space-y-6">
          {/* Today's live class highlight */}
          {activeSlot ? (
            <div className="p-5 rounded-3xl bg-gradient-to-r from-[#00a896]/20 to-[#040d1a] border border-[#00C49F]/50 shadow-xl">
              <div className="flex items-center gap-2 mb-2">
                <div className="w-2 h-2 rounded-full bg-[#00C49F] animate-pulse" />
                <span className="text-xs font-bold uppercase tracking-wider text-[#00C49F]">Live Now — Class in Session</span>
              </div>
              <div className="text-lg font-extrabold text-white">{activeSlot.course?.code} — {activeSlot.course?.title}</div>
              <div className="text-xs text-slate-300 mt-1">{activeSlot.timeSlot} · {activeSlot.classroom} · Division {activeSlot.division}</div>
              <button onClick={() => handleSelectSlot(activeSlot)}
                className="mt-3 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] text-xs font-black flex items-center gap-2 w-fit">
                <Camera className="w-4 h-4" /> Take Attendance for This Class
              </button>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-[#071b34]/95 border border-[#133966] text-xs text-slate-400 flex items-center gap-2">
              <Info className="w-4 h-4 text-slate-500" />
              No live class right now. Your upcoming classes are listed below.
            </div>
          )}

          {/* Weekly schedule */}
          {loadingSlots ? (
            <div className="py-10 text-center text-slate-400 text-xs">Loading your schedule...</div>
          ) : assignedSlots.length === 0 ? (
            <div className="py-10 text-center text-slate-400 text-sm bg-[#071b34]/95 border border-[#133966] rounded-3xl">
              No classes assigned in the timetable yet. Contact admin to schedule your classes.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {orderedDays.filter(d => slotsByDay[d]?.length > 0).map(day => (
                <div key={day} className="bg-[#071b34]/95 border border-[#133966] rounded-2xl overflow-hidden shadow-lg">
                  <div className="bg-[#040d1a] px-4 py-2.5 border-b border-[#133966]">
                    <span className="text-xs font-bold text-white uppercase tracking-wider">{day}</span>
                    <span className="text-[10px] text-slate-400 ml-2">({slotsByDay[day].length} class{slotsByDay[day].length > 1 ? 'es' : ''})</span>
                  </div>
                  <div className="divide-y divide-[#133966]">
                    {slotsByDay[day].sort((a, b) => (a.startMinutes || 0) - (b.startMinutes || 0)).map(slot => {
                      const isLive = activeSlot?._id === slot._id;
                      return (
                        <div key={slot._id} className={`p-3 ${isLive ? 'bg-[#00a896]/10' : 'hover:bg-[#0b2444]/30'} transition-all`}>
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                {isLive && <div className="w-1.5 h-1.5 rounded-full bg-[#00C49F] animate-pulse shrink-0" />}
                                <span className="text-xs font-bold text-white truncate">{slot.course?.code}</span>
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-[#133966] text-slate-300">Div {slot.division}</span>
                              </div>
                              <div className="text-[10px] text-slate-400 mt-0.5 truncate">{slot.course?.title}</div>
                              <div className="text-[10px] text-[#00C49F] font-mono mt-0.5">{slot.timeSlot}</div>
                              <div className="text-[10px] text-slate-500 truncate">{slot.classroom}</div>
                            </div>
                            <button onClick={() => handleSelectSlot(slot)}
                              className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[10px] font-bold border transition-all ${isLive
                                ? 'bg-[#00C49F] text-[#040d1a] border-[#00C49F]'
                                : 'border-[#133966] text-slate-400 hover:text-[#00C49F] hover:border-[#00C49F]'}`}>
                              {isLive ? 'Take Now' : 'Select'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Subject summary */}
          {assignedSlots.length > 0 && (
            <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl p-4 shadow-lg">
              <h3 className="text-xs font-bold uppercase text-slate-400 mb-3 tracking-wider">My Subjects This Semester</h3>
              <div className="flex flex-wrap gap-2">
                {[...new Map(assignedSlots.map(s => [s.course?._id, s.course])).values()].filter(Boolean).map(course => (
                  <div key={course._id} className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#040d1a] border border-[#133966]">
                    <span className="text-[10px] font-mono font-bold text-[#00C49F] bg-[#00a896]/20 px-1.5 py-0.5 rounded border border-[#00a896]/30">{course.code}</span>
                    <span className="text-xs text-white">{course.title}</span>
                    <span className="text-[10px] text-slate-400">Sem {course.semester}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <AcademicHub user={user} page="calendar" />
        </div>
      )}

      {/* ====================================================================
          TAB: TAKE ATTENDANCE
      ==================================================================== */}
      {activeTab === 'take-attendance' && (
        <div className="space-y-6">

          {/* Session setup */}
          <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-6 shadow-xl">
            <div className="flex items-center gap-2 mb-4">
              <Calendar className="w-4 h-4 text-[#00C49F]" />
              <h2 className="text-sm font-bold uppercase tracking-wider text-cyan-200">1. Session Details</h2>
            </div>

            {/* Selected slot info */}
            {selectedSlot && (
              <div className="mb-4 p-3 rounded-xl bg-[#00a896]/10 border border-[#00C49F]/30 text-xs text-[#00C49F] flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                Taking attendance for: <strong className="text-white">{selectedSlot.course?.code} — {selectedSlot.course?.title}</strong>
                &nbsp;·&nbsp;{selectedSlot.timeSlot}&nbsp;·&nbsp;Division {selectedSlot.division}
                <button onClick={() => setActiveTab('my-classes')} className="ml-auto text-[10px] underline opacity-70 hover:opacity-100">Change class</button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="md:col-span-2">
                <label className="text-xs font-semibold text-slate-300 mb-1.5 block">Subject / Course</label>
                <select value={selectedCourseId} onChange={e => {
                  clearClassroomPhotos();
                  setSelectedCourseId(e.target.value);
                }}
                  className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]">
                  {courses.map(c => (
                    <option key={c._id} value={c._id}>{c.code} — {c.title} (Sem {c.semester})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-300 mb-1.5 block">Time Slot</label>
                <select value={timeSlot} onChange={e => setTimeSlot(e.target.value)}
                  className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896] font-mono">
                  {TIME_SLOTS.map(s => <option key={s}>{s}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-300 mb-1.5 block">Classroom</label>
                <input type="text" value={classroomName} onChange={e => setClassroomName(e.target.value)}
                  placeholder="e.g. AS-11" className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896] font-mono" />
              </div>
              <div className="md:col-span-4">
                <label className="text-xs font-semibold text-slate-300 mb-1.5 block">Attendance Date</label>
                <input type="date" value={getLocalAttendanceDate()} disabled
                  className="w-full sm:w-64 bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-slate-400 font-mono disabled:opacity-70" />
              </div>
            </div>

            {/* Attendance window status */}
            <div className={`mt-4 p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs transition-all ${
              isWindowOpen
                ? 'bg-[#00a896]/10 border-[#00a896]/30'
                : 'bg-amber-500/10 border-amber-500/30'}`}>
              <div className="flex items-center gap-2">
                {isWindowOpen
                  ? <Unlock className="w-4 h-4 text-[#00C49F] shrink-0" />
                  : <Lock className="w-4 h-4 text-amber-400 shrink-0" />}
                <div>
                  <span className={`font-bold mr-2 ${isWindowOpen ? 'text-[#00C49F]' : 'text-amber-300'}`}>
                    {isWindowOpen ? 'Attendance Window Open' : 'Attendance Window Locked'}
                  </span>
                  <span className="text-slate-300 text-[11px] font-mono">
                    {windowStatus.reason}
                  </span>
                </div>
              </div>
            </div>

            {/* Today's schedule quick reference */}
            {todaySlots.length > 0 && (
              <div className="mt-3 p-3 rounded-xl bg-[#040d1a] border border-[#133966]">
                <div className="text-[10px] font-bold uppercase text-slate-400 mb-2 tracking-wider">Today's Schedule</div>
                <div className="flex flex-wrap gap-2">
                  {todaySlots.map(s => {
                    const isActive = activeSlot?._id === s._id;
                    return (
                      <button key={s._id} onClick={() => handleSelectSlot(s)}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10px] font-bold border transition-all ${
                          isActive ? 'bg-[#00C49F] text-[#040d1a] border-[#00C49F]' :
                          selectedSlot?._id === s._id ? 'bg-[#00a896]/20 text-[#00C49F] border-[#00a896]/50' :
                          'border-[#133966] text-slate-400 hover:text-[#00C49F] hover:border-[#00C49F]'}`}>
                        {isActive && <div className="w-1.5 h-1.5 rounded-full bg-[#040d1a] animate-pulse" />}
                        {s.course?.code} · Div {s.division} · {s.timeSlot}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Teacher selfie */}
          <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-6 shadow-xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-[#00C49F]" />
                <h2 className="text-sm font-bold uppercase tracking-wider text-cyan-200">2. Faculty Verification Selfie</h2>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => { setTeacherSelfiePreview(user?.profileImage || '/logo.jpg'); setTeacherSelfieFile(null); }}
                  className="px-3 py-1.5 rounded-xl bg-[#0b2444] text-cyan-200 text-xs font-semibold border border-[#133966]">
                  Use Profile Photo
                </button>
                <button onClick={() => teacherFileInputRef.current?.click()}
                  className="px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] text-xs font-bold flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" /> Upload Selfie
                </button>
                <input type="file" ref={teacherFileInputRef} accept=".jpg,.jpeg,.png,.webp" onChange={e => {
                  const f = e.target.files[0];
                  if (f) {
                    setTeacherSelfieFile(f);
                    const r = new FileReader();
                    r.onload = ev => setTeacherSelfiePreview(ev.target.result);
                    r.readAsDataURL(f);
                  }
                }} className="hidden" />
              </div>
            </div>
            <div className="flex items-center gap-4 p-4 rounded-2xl bg-[#040d1a] border border-[#133966]">
              <div className="w-14 h-14 rounded-2xl overflow-hidden border-2 border-[#00C49F] bg-[#071b34] shadow-md shrink-0">
                <img src={teacherSelfiePreview} alt="Faculty" className="w-full h-full object-cover" onError={e => { e.target.src = '/logo.jpg'; }} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-white text-xs">{user?.name}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40">
                    ID: {user?.teacherId}
                  </span>
                </div>
                <div className="text-[11px] text-[#00C49F] mt-1 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Faculty verified · Attendance for: {classroomName || selectedSlot?.classroom || 'Not set'}
                </div>
              </div>
            </div>
          </div>

          {/* Classroom photo */}
          <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-6 shadow-xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4 text-[#00C49F]" />
                <h2 className="text-sm font-bold uppercase tracking-wider text-cyan-200">3. Classroom Photo (Face Recognition)</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => handleUseSampleClassroom('/classroom_60_divA.jpg')} disabled={!isWindowOpen}
                  className="px-3.5 py-2 rounded-xl bg-[#0b2444] text-[#00C49F] text-xs font-bold border border-[#00a896]/40 flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
                  <Sparkles className="w-3.5 h-3.5" /> Sample (Div A)
                </button>
                <button type="button" onClick={() => handleUseSampleClassroom('/classroom_60_divB.jpg')} disabled={!isWindowOpen}
                  className="px-3.5 py-2 rounded-xl bg-[#0b2444] text-[#38bdf8] text-xs font-bold border border-cyan-500/40 flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
                  <Sparkles className="w-3.5 h-3.5" /> Sample (Div B)
                </button>
                <button type="button" onClick={() => fileInputRef.current?.click()} disabled={!isWindowOpen || classroomPhotos.length >= 5}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] text-xs font-extrabold shadow-md flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
                  <Upload className="w-3.5 h-3.5" /> {classroomPhotos.length > 0 ? `Add Photo (${classroomPhotos.length}/5)` : 'Upload Photos (Up to 5)'}
                </button>
                <input type="file" multiple ref={fileInputRef} onChange={handlePhotoUpload} accept=".jpg,.jpeg,.png,.webp" disabled={!isWindowOpen} className="hidden" />
              </div>
            </div>

            {classroomPhotos.length > 0 ? (
              <div className="space-y-4">
                {/* 5-Photo Thumbnail Strip */}
                <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                  {classroomPhotos.map((p, idx) => {
                    const isActive = idx === activePhotoIdx;
                    const pMatched = p.result?.matchedCount || 0;
                    const pTotal = p.result?.totalFaces || 0;
                    return (
                      <div
                        key={p.id}
                        onClick={() => setActivePhotoIdx(idx)}
                        className={`relative group cursor-pointer shrink-0 w-24 rounded-xl overflow-hidden border-2 transition-all bg-[#040d1a] ${
                          isActive ? 'border-[#00C49F] shadow-lg shadow-teal-500/20' : 'border-[#133966] hover:border-cyan-400/60'
                        }`}
                      >
                        <img src={p.preview} alt={`Group ${idx + 1}`} className="w-24 h-16 object-cover" />
                        <button
                          type="button"
                          onClick={(ev) => { ev.stopPropagation(); handleRemoveClassroomPhoto(idx); }}
                          title="Remove photo"
                          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-rose-600/90 hover:bg-rose-500 text-white text-[10px] font-black flex items-center justify-center opacity-85 group-hover:opacity-100"
                        >
                          ×
                        </button>
                        <div className="px-1.5 py-0.5 text-[10px] font-mono flex items-center justify-between bg-[#071b34]/95">
                          <span className={isActive ? 'text-[#00C49F] font-bold' : 'text-slate-300'}>#{idx + 1}</span>
                          {p.result && (
                            <span className="text-cyan-300">{pMatched}/{pTotal}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {classroomPhotos.length < 5 && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={!isWindowOpen}
                      className="shrink-0 w-24 h-[84px] rounded-xl border-2 border-dashed border-[#133966] hover:border-[#00C49F] bg-[#040d1a]/60 text-slate-400 hover:text-[#00C49F] flex flex-col items-center justify-center gap-1 text-[10px] font-bold transition-colors"
                    >
                      <Upload className="w-4 h-4" />
                      <span>Add ({5 - classroomPhotos.length} left)</span>
                    </button>
                  )}
                </div>
                <div className="relative rounded-2xl overflow-hidden border-2 border-[#133966] bg-[#040d1a] flex items-center justify-center min-h-[300px] max-h-[560px] shadow-2xl">
                  <canvas
                    ref={canvasRef}
                    onClick={handleCanvasClick}
                    onMouseMove={handleCanvasMouseMove}
                    onMouseLeave={() => setHoveringFace(null)}
                    title={
                      hoveringFace
                        ? (hoveringFace.isMatch && hoveringFace.student
                            ? `Click to correct ${hoveringFace.student.name} & teach AI`
                            : 'Click to tag this unrecognized face & teach AI')
                        : undefined
                    }
                    className={`max-w-full max-h-[560px] object-contain ${detectionResults ? 'block' : 'hidden'} ${hoveringFace ? 'cursor-pointer' : ''}`}
                  />
                  {!detectionResults && (
                    <img ref={imgRef} src={imagePreview} alt="Classroom" className="max-w-full max-h-[560px] object-contain" />
                  )}
                  {isAnalyzing && (
                    <div className="absolute inset-0 bg-[#040d1a]/85 backdrop-blur-sm flex flex-col items-center justify-center z-10 gap-3">
                      <div className="w-12 h-12 border-4 border-[#00C49F] border-t-transparent rounded-full animate-spin" />
                      <div className="text-base font-extrabold text-white">AI Vision Scanning…</div>
                      <div className="text-xs text-[#00C49F] font-mono">
                        {analyzeStatus || 'Processing…'}
                      </div>
                      <div className="flex gap-1.5 mt-1">
                        {['Loading models', 'Detecting faces', 'Matching students'].map((step, i) => {
                          const stepIndex = analyzeStatus.includes('model') ? 0 : analyzeStatus.includes('photo') ? 0 : analyzeStatus.includes('Detect') ? 1 : analyzeStatus.includes('Match') ? 2 : 3;
                          return (
                            <div key={step} className={`h-1.5 w-16 rounded-full transition-all ${i <= stepIndex ? 'bg-[#00C49F]' : 'bg-slate-700'}`} />
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
                {detectionResults && detectionResults.totalFaces > 0 && (
                  <div className="px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>
                      Tip: Click any face box (yellow <strong>? Unrecognized Face</strong> or blue matched face) in the photo to assign or correct that student — the system will mark them Present and remember their face for future scans.
                    </span>
                  </div>
                )}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl bg-[#040d1a] border border-[#133966]">
                  <div className="flex items-center gap-4 text-xs">
                    <div><span className="text-slate-400 block text-[10px] uppercase font-bold">Enrolled</span><span className="text-white font-mono font-bold text-sm">{students.length}</span></div>
                    {detectionResults && (
                      <>
                        <div className="h-8 w-px bg-[#133966]" />
                        <div>
                          <span className="text-slate-400 block text-[10px] uppercase font-bold">Detected</span>
                          <span className={`font-mono font-bold text-sm ${detectionResults.totalFaces === 0 ? 'text-amber-400' : 'text-[#38bdf8]'}`}>
                            {detectionResults.totalFaces}
                          </span>
                        </div>
                        <div className="h-8 w-px bg-[#133966]" />
                        <div>
                          <span className="text-slate-400 block text-[10px] uppercase font-bold">
                            {classroomPhotos.length > 1 ? 'Total Matched (All)' : 'Matched'}
                          </span>
                          <span className={`font-mono font-bold text-sm ${
                            Object.values(studentStatusMap).filter(v => v === 'Present').length === 0 ? 'text-rose-400' : 'text-[#00C49F]'
                          }`}>
                            {classroomPhotos.length > 1
                              ? `${Object.values(studentStatusMap).filter(v => v === 'Present').length} (${detectionResults.matchedCount} here)`
                              : detectionResults.matchedCount}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                  <button type="button" onClick={handleAnalyzePhoto} disabled={isAnalyzing || !isWindowOpen}
                    className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] text-xs font-black uppercase shadow-lg flex items-center gap-2 disabled:opacity-50">
                    <Sparkles className="w-4 h-4" />
                    {detectionResults ? 'Re-Analyze' : 'Scan & Recognize'}
                  </button>
                </div>
              </div>
            ) : (
              <div onClick={() => isWindowOpen && fileInputRef.current?.click()}
                className={`border-2 border-dashed border-[#133966] rounded-3xl p-12 text-center bg-[#040d1a]/60 transition-all group ${isWindowOpen ? 'hover:border-[#00C49F] hover:bg-[#040d1a] cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
                <div className="w-16 h-16 rounded-2xl bg-[#00a896]/15 border border-[#00a896]/30 text-[#00C49F] flex items-center justify-center mx-auto mb-4 group-hover:scale-110 transition-transform">
                  <Camera className="w-8 h-8" />
                </div>
                <h3 className="text-base font-bold text-white mb-1">{isWindowOpen ? 'Upload up to 5 classroom photos or use a sample' : 'Classroom photo upload is locked'}</h3>
                <p className="text-xs text-slate-300 max-w-md mx-auto">Upload multiple angles/rows (up to 5 photos) — if a student is recognized in any photo, they are automatically marked Present.</p>
              </div>
            )}
          </div>

          {/* Attendance roster */}
          {students.length > 0 && (
            <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-xl">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 mb-4">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#00C49F]" />
                  <h2 className="text-sm font-bold uppercase tracking-wider text-cyan-200">4. Attendance Roster</h2>
                </div>
                <div className="flex sm:flex-col items-center sm:items-end gap-1">
                  <div className="text-xs font-bold text-white">
                    <span className="text-[#00C49F]">{presentCount} Present</span> · <span className="text-rose-400">{students.length - presentCount} Absent</span>
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono">
                    Rate: <span className={attendanceRate >= 75 ? 'text-[#00C49F] font-bold' : 'text-amber-400 font-bold'}>{attendanceRate}%</span>
                  </div>
                </div>
              </div>

              {!isWindowOpen && (
                <div className="mb-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center gap-2">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>Attendance is locked. {windowStatus.reason} Photo upload and attendance submission unlock only during the scheduled class and for 2 hours afterward.</span>
                </div>
              )}

              {loadingStudents ? (
                <div className="py-8 text-center text-slate-400 text-xs">Loading students...</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {students.map(s => {
                    const status = studentStatusMap[s._id] || 'Absent';
                    const isPresent = status === 'Present';
                    const wasOverridden = overriddenMap[s._id];
                    return (
                      <div key={s._id} className={`flex items-center gap-3 p-3 rounded-2xl border transition-all ${isPresent
                        ? 'bg-[#00a896]/10 border-[#00C49F]/30' : 'bg-[#040d1a] border-[#133966]'}`}>
                        <div className="w-10 h-10 rounded-xl overflow-hidden border border-[#133966] shrink-0">
                          <img src={s.profileImage || '/logo.jpg'} alt={s.name} className="w-full h-full object-cover"
                            onError={e => { e.target.src = '/logo.jpg'; }} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-bold text-white truncate">{s.name}</div>
                          <div className="text-[10px] text-slate-400 font-mono">{s.usn || '—'}</div>
                          {wasOverridden && <div className="text-[9px] text-amber-400">Manual override</div>}
                        </div>
                        <div className="flex flex-col gap-1 shrink-0">
                          <button onClick={() => handleToggleStatus(s._id, 'Present')}
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-all ${isPresent
                              ? 'bg-[#00C49F] text-[#040d1a] border-[#00C49F]' : 'border-[#133966] text-slate-400 hover:border-[#00C49F] hover:text-[#00C49F]'}`}>
                            P
                          </button>
                          <button onClick={() => handleToggleStatus(s._id, 'Absent')}
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold border transition-all ${!isPresent
                              ? 'bg-rose-500 text-white border-rose-500' : 'border-[#133966] text-slate-400 hover:border-rose-500 hover:text-rose-400'}`}>
                            A
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* ── Save button after the student list ── */}
              {!loadingStudents && students.length > 0 && (
                <div className="mt-5 flex items-center justify-between gap-3 pt-4 border-t border-[#133966]">
                  <div className="text-xs text-slate-400">
                    <span className="text-[#00C49F] font-bold">{presentCount}</span> present ·{' '}
                    <span className="text-rose-400 font-bold">{students.length - presentCount}</span> absent ·{' '}
                    <span className={attendanceRate >= 75 ? 'text-[#00C49F] font-bold' : 'text-amber-400 font-bold'}>{attendanceRate}%</span>
                  </div>
                  <button
                    onClick={handleSaveAttendance}
                    disabled={savingAttendance || !isWindowOpen}
                    className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-black uppercase transition-all ${isWindowOpen
                      ? 'bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] shadow-lg hover:opacity-95 active:scale-95'
                      : 'bg-[#133966] text-slate-500 cursor-not-allowed'} disabled:opacity-50`}
                  >
                    {savingAttendance
                      ? <><RefreshCw className="w-4 h-4 animate-spin" /> Saving…</>
                      : <><Save className="w-4 h-4" /> Save Attendance</>}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ── Attendance Register ──────────────────────────────────────────
              Date-wise record for the selected course. Loads automatically
              when a course is selected, refreshes after each save.
          ──────────────────────────────────────────────────────────────────── */}
          {selectedCourseId && <AttendanceRegisterInline courseId={selectedCourseId} division={selectedSlot?.division || ''} refreshKey={lastSavedSession?._id} />}
        </div>
      )}

      {/* ====================================================================
          TAB: TIMETABLE
      ==================================================================== */}
      {activeTab === 'timetable' && (
        <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-6 shadow-xl space-y-6">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <h2 className="text-base font-bold text-white flex items-center gap-2"><Calendar className="w-5 h-5 text-[#00C49F]" /> Weekly Timetable</h2>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex bg-[#040d1a] p-1 rounded-xl border border-[#133966]">
                {[
                  { id: 'assigned', label: 'My Assigned Timetable' },
                  { id: 'department', label: 'Department Timetables' }
                ].map(scope => (
                  <button key={scope.id} onClick={() => setTimetableScope(scope.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${timetableScope === scope.id ? 'bg-[#00C49F] text-[#040d1a]' : 'text-slate-400 hover:text-white'}`}>
                    {scope.label}
                  </button>
                ))}
              </div>
              <select value={activeTimetableCohort} onChange={event => setTimetableCohort(event.target.value)}
                aria-label={isPucTeacher ? 'PUC Year' : isSchoolTeacher ? 'Standard' : 'Semester'}
                className="bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a896]">
                {timetableScope === 'department' && (
                  <option value="ALL">
                    {isPucTeacher ? 'All PUC Years' : isSchoolTeacher ? 'All Standards' : 'All Semesters'}
                  </option>
                )}
                {timetableCohorts.map(cohort => (
                  <option key={cohort} value={cohort}>
                    {isPucTeacher ? cohort : isSchoolTeacher ? cohort : `Semester ${cohort}`}
                  </option>
                ))}
              </select>
              <select value={activeTimetableDivision} onChange={event => setSelectedTimetableDiv(event.target.value)}
                aria-label="Division"
                className="bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#00a896]">
                {timetableScope === 'department' && (
                  <option value="ALL">All Divisions</option>
                )}
                {timetableDivisions.map(div => <option key={div} value={div}>Division {div}</option>)}
              </select>
            </div>
          </div>

          {timetableScope === 'department' && (
            <div className="p-3 rounded-xl bg-[#00a896]/10 border border-[#00a896]/30 text-xs text-[#00C49F] flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Department view{teacherBranchLabel ? ` (${teacherBranchLabel})` : ''} includes all semesters and divisions for your branch. Your own teaching assignments are highlighted.
              </span>
            </div>
          )}

          {loadingTimetable ? (
            <div className="py-10 text-center text-slate-400 text-xs">Loading timetable...</div>
          ) : timetableScope === 'department' && (activeTimetableCohort === 'ALL' || activeTimetableDivision === 'ALL') ? (
            <div className="py-6 px-4 text-center text-slate-400 text-xs bg-[#040d1a]/60 rounded-2xl border border-[#133966]">
              Select a specific {isPucTeacher ? 'PUC Year' : isSchoolTeacher ? 'Standard' : 'Semester'} and Division above to view the weekly timetable grid, or browse all matching slots below.
            </div>
          ) : timetableSlots.length === 0 ? (
            <div className="py-10 text-center text-slate-400 text-xs">
              {timetableScope === 'department'
                ? `No department timetable has been created for ${isPucTeacher || isSchoolTeacher ? activeTimetableCohort : `Semester ${activeTimetableCohort}`}, Division ${activeTimetableDivision} yet.`
                : 'No classes have been assigned to you yet.'}
            </div>
          ) : (
            <TimetableTable
              division={activeTimetableDivision}
              semester={!isPucTeacher && !isSchoolTeacher ? Number(activeTimetableCohort) : null}
              standard={isPucTeacher || isSchoolTeacher ? activeTimetableCohort : ''}
              pucYear={isPucTeacher ? activeTimetableCohort : ''}
              institutionType={user?.institutionType || 'institute'}
              branch={user?.branch || user?.department || ''}
              pucDept={user?.pucDept || user?.department || ''}
              slots={timetableSlots}
              courses={courses}
              teachers={[]}
              isAdmin={false}
              highlightTeacherId={user?._id}
            />
          )}
          {timetableScope === 'department' && (
            <div className="rounded-2xl border border-[#133966] overflow-hidden">
              <div className="px-4 py-3 bg-[#040d1a] text-xs font-bold text-white">
                Department schedule · {timetableSlots.length} {timetableSlots.length === 1 ? 'slot' : 'slots'}
                {teacherBranchLabel ? ` · ${teacherBranchLabel}` : ''}
              </div>
              <div className="max-h-80 overflow-auto divide-y divide-[#133966]">
                {timetableSlots.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-slate-500">
                    No scheduled slots match the selected filter.
                  </div>
                ) : timetableSlots.map(slot => {
                  const assignedToMe = (slot.teacher?._id || slot.teacher)?.toString() === user?._id?.toString();
                  const cohort = getTimetableCohort(slot);
                  return (
                    <div key={slot._id} className={`px-4 py-2.5 grid grid-cols-2 md:grid-cols-6 gap-2 text-[11px] ${assignedToMe ? 'bg-[#00a896]/10 text-[#9df5e7]' : 'text-slate-300'}`}>
                      <span>{slot.day} · {slot.timeSlot}</span>
                      <span>{isPucTeacher ? cohort : isSchoolTeacher ? cohort : `Sem ${cohort}`}</span>
                      <span>Div {slot.division}</span>
                      <span>{slot.course?.code} · {slot.course?.title}</span>
                      <span>{slot.teacher?.name || 'Faculty unassigned'}</span>
                      <span>{slot.classroom}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          TAB: SESSION HISTORY
      ==================================================================== */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-6 shadow-xl">
            <h2 className="text-base font-bold text-white flex items-center gap-2 mb-4"><Clock className="w-5 h-5 text-[#00C49F]" /> Attendance Session History</h2>
            <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="text-[11px] font-semibold text-slate-300">
                Semester
                <select
                  value={historySemester}
                  onChange={event => {
                    setHistorySemester(event.target.value);
                    setHistoryCourseId('all');
                    setHistoryDivision('all');
                  }}
                  className="mt-1 block w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2.5 text-xs text-white focus:border-[#00a896] focus:outline-none"
                >
                  <option value="all">All allocated semesters</option>
                  {historySemesterOptions.map(semester => <option key={semester} value={semester}>Semester {semester}</option>)}
                </select>
              </label>
              <label className="text-[11px] font-semibold text-slate-300">
                Subject
                <select
                  value={historyCourseId}
                  onChange={event => {
                    setHistoryCourseId(event.target.value);
                    setHistoryDivision('all');
                  }}
                  className="mt-1 block w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2.5 text-xs text-white focus:border-[#00a896] focus:outline-none"
                >
                  <option value="all">All allocated subjects</option>
                  {historyCourseOptions.map(course => (
                    <option key={course._id} value={course._id}>{course.code} — {course.title}</option>
                  ))}
                </select>
              </label>
              <label className="text-[11px] font-semibold text-slate-300">
                Division
                <select
                  value={historyDivision}
                  onChange={event => setHistoryDivision(event.target.value)}
                  className="mt-1 block w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2.5 text-xs text-white focus:border-[#00a896] focus:outline-none"
                >
                  <option value="all">All allocated divisions</option>
                  {historyDivisionOptions.map(division => <option key={division} value={division}>Division {division}</option>)}
                </select>
              </label>
            </div>
            {loadingSessions ? (
              <div className="py-8 text-center text-slate-400 text-xs">Loading sessions...</div>
            ) : sessions.length === 0 ? (
              <div className="py-12 text-center text-slate-400 text-sm">
                {historySemester !== 'all' || historyCourseId !== 'all' || historyDivision !== 'all'
                  ? 'No attendance sessions match these filters.'
                  : 'No attendance sessions recorded yet.'}
              </div>
            ) : (
              <div className="space-y-3">
                {sessions.map(s => (
                  <div key={s._id} className="p-4 rounded-2xl bg-[#040d1a] border border-[#133966]">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white">{s.course?.code} — {s.course?.title}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${s.attendancePercentage >= 75 ? 'bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/30' : 'bg-amber-500/20 text-amber-300 border amber-500/30'}`}>
                            {s.attendancePercentage}%
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {new Date(s.sessionDate).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })} · {s.timeSlot}
                        </div>
                        <div className="text-[11px] text-slate-400">Present: {s.totalPresent} / {s.totalEnrolled} · Absent: {s.totalAbsent}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        {s.classPhoto && (
                          <img src={s.classPhoto} alt="Class" className="w-10 h-10 rounded-xl object-cover border border-[#133966] cursor-pointer"
                            onClick={() => setPreviewPhotoModal({ url: s.classPhoto, title: 'Classroom Photo' })} />
                        )}
                        <button onClick={() => downloadAttendance(s, 'pdf')} className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-bold flex items-center gap-1">
                          <FileText className="w-3.5 h-3.5" /> PDF
                        </button>
                        <button onClick={() => downloadAttendance(s, 'excel')} className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-bold flex items-center gap-1">
                          <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
                        </button>
                        <a href={api.getExportCsvUrl(s._id)} target="_blank" rel="noreferrer"
                          className="px-2.5 py-1.5 rounded-lg bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-xs font-bold flex items-center gap-1">
                          <Download className="w-3.5 h-3.5" /> CSV
                        </a>
                      </div>
                    </div>

                    {/* Records preview (collapsed) */}
                    <details className="mt-3 group">
                      <summary className="text-[11px] text-slate-400 cursor-pointer hover:text-[#00C49F] list-none flex items-center gap-1.5">
                        <ChevronRight className="w-3.5 h-3.5 group-open:rotate-90 transition-transform" />
                        View student records ({s.records?.length || 0})
                      </summary>
                      <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                        {(s.records || []).map(r => (
                          <div key={r._id || r.usn} className={`flex items-center gap-2 p-2 rounded-xl border text-[10px] ${r.status === 'Present'
                            ? 'bg-[#00a896]/10 border-[#00C49F]/20' : 'bg-[#040d1a] border-[#133966]'}`}>
                            <span className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 font-bold ${r.status === 'Present' ? 'bg-[#00C49F] text-[#040d1a]' : 'bg-rose-500/80 text-white'}`}>
                              {r.status === 'Present' ? '✓' : '✗'}
                            </span>
                            <span className="text-white font-medium truncate">{r.name}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'online-class' && (
        <OnlineClassesManager
          user={user}
          onJoinClass={(liveSession) => setLiveOnlineRoom(liveSession)}
        />
      )}
      {activeTab === 'marks-entry' && <TeacherMarksEntry user={user} />}
      {activeTab === 'marks-overview' && <MarksOverviewPage user={user} isAdmin={false} />}
      {activeTab === 'calendar' && <AcademicHub user={user} page="calendar" />}
      {activeTab === 'announcements' && <AcademicHub user={user} page="announcements" />}
      {activeTab === 'materials' && <AcademicHub user={user} page="materials" />}

      {/* ====================================================================
          TAB: ATTENDANCE REGISTER
      ==================================================================== */}
      {activeTab === 'register' && (
        <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-4 sm:p-6 shadow-xl">
          <div className="flex items-center gap-2 mb-5">
            <ClipboardList className="w-5 h-5 text-[#00C49F]" />
            <h2 className="text-base font-bold text-white">Attendance Register</h2>
            <span className="text-xs text-slate-400 font-normal">— full semester / year view with CSV &amp; PDF export</span>
          </div>
          <React.Suspense fallback={<div className="py-16 text-center text-slate-400 text-sm flex items-center justify-center gap-2"><RefreshCw className="w-4 h-4 animate-spin text-[#00C49F]" />Loading register…</div>}>
            <AttendanceRegisterPage courses={courses} user={user} />
          </React.Suspense>
        </div>
      )}

      {/* ── TAG UNRECOGNIZED FACE MODAL ────────────────────────────────────── */}
      {taggingFace && (
        <div
          className="fixed inset-0 z-50 bg-[#040d1a]/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !taggingSaving && setTaggingFace(null)}
        >
          <div
            className="bg-[#071b34] border border-[#133966] rounded-3xl p-5 max-w-md w-full shadow-2xl space-y-4"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#133966] pb-3">
              <div className="flex items-center gap-3">
                {taggingFace.cropUrl && (
                  <img
                    src={taggingFace.cropUrl}
                    alt={taggingFace.isMatch ? 'Detected face' : 'Unrecognized face'}
                    className={`w-12 h-12 rounded-xl object-cover border-2 shrink-0 ${
                      taggingFace.isMatch ? 'border-[#00C49F]' : 'border-amber-400'
                    }`}
                  />
                )}
                <div>
                  <h4 className="text-sm font-black text-white">
                    {taggingFace.isMatch && taggingFace.student ? 'Correct & Mark Present' : 'Identify & Mark Present'}
                  </h4>
                  <p className="text-[11px] text-slate-300">
                    {taggingFace.isMatch && taggingFace.student
                      ? `Currently matched to ${taggingFace.student.name}${taggingFace.student.usn ? ` (${taggingFace.student.usn})` : ''} — select the right student to fix & teach AI.`
                      : 'Select the student for this face — AI will remember it for next time.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTaggingFace(null)}
                disabled={taggingSaving}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-[#0b2444]"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <input
              type="text"
              value={tagSearch}
              onChange={e => setTagSearch(e.target.value)}
              placeholder="Search student by name or USN..."
              autoFocus
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#040d1a] border border-[#133966] text-xs text-white focus:border-[#00C49F] focus:outline-none"
            />

            <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
              {[...students]
                .filter(s => {
                  const q = tagSearch.trim().toLowerCase();
                  if (!q) return true;
                  return (s.name || '').toLowerCase().includes(q) || (s.usn || '').toLowerCase().includes(q);
                })
                .sort((a, b) => {
                  const aPres = studentStatusMap[a._id] === 'Present' ? 1 : 0;
                  const bPres = studentStatusMap[b._id] === 'Present' ? 1 : 0;
                  return aPres - bPres || (a.usn || '').localeCompare(b.usn || '');
                })
                .map(s => {
                  const isPresent = studentStatusMap[s._id] === 'Present';
                  return (
                    <button
                      key={s._id}
                      type="button"
                      disabled={taggingSaving}
                      onClick={() => handleAssignFace(s)}
                      className="w-full flex items-center justify-between p-2.5 rounded-xl bg-[#040d1a] hover:bg-[#0b2444] border border-[#133966] hover:border-[#00C49F] transition-colors text-left disabled:opacity-50"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <img
                          src={s.profileImage || '/logo.jpg'}
                          alt={s.name}
                          className="w-8 h-8 rounded-lg object-cover border border-[#133966] shrink-0"
                          onError={e => { e.target.src = '/logo.jpg'; }}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">{s.name}</div>
                          <div className="text-[10px] font-mono text-cyan-300">{s.usn}</div>
                        </div>
                      </div>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                        isPresent
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40'
                      }`}>
                        {taggingSaving ? 'Saving...' : isPresent ? 'Present' : 'Mark Present'}
                      </span>
                    </button>
                  );
                })}
            </div>
            {taggingFace.isMatch && (
              <div className="pt-1 border-t border-[#133966] flex justify-end">
                <button
                  type="button"
                  disabled={taggingSaving}
                  onClick={handleClearMatchedFace}
                  className="text-[11px] font-bold text-amber-300 hover:text-amber-200 hover:underline disabled:opacity-50"
                >
                  Clear wrong match (mark unrecognized)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Photo lightbox */}
      {previewPhotoModal && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4" onClick={() => setPreviewPhotoModal(null)}>
          <div className="max-w-2xl w-full space-y-3" onClick={e => e.stopPropagation()}>
            <img src={previewPhotoModal.url} alt={previewPhotoModal.title} className="w-full rounded-2xl border border-[#133966] shadow-2xl max-h-[70vh] object-contain" />
            <button onClick={() => setPreviewPhotoModal(null)} className="block mx-auto px-6 py-2 rounded-xl bg-[#071b34] text-slate-300 text-xs font-bold border border-[#133966]">Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
