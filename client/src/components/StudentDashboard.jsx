import React, { useState, useEffect } from 'react';
import { 
  GraduationCap, CheckCircle2, AlertTriangle, Clock,
  BookOpen, ShieldCheck, ChevronDown, ChevronUp, Calendar, Megaphone,
  Award, Video, Camera
} from 'lucide-react';
import { api, getSavedTab, saveActiveTab } from '../services/api';
import { useProfilePhotos } from '../hooks/useProfilePhotos';
import MultiAngleFaceModal, { FACE_ANGLES } from './MultiAngleFaceModal';
const TimetableTable = React.lazy(() => import('./TimetableTable'));
const AcademicHub = React.lazy(() => import('./AcademicHub'));
const StudentMarksAnalyticsModal = React.lazy(() => import('./StudentMarksAnalyticsModal'));
const OnlineClassesManager = React.lazy(() => import('./OnlineClassesManager'));
const OnlineClassRoom = React.lazy(() => import('./OnlineClassRoom'));

export default function StudentDashboard({ user, onUserUpdated }) {
  const [activeTab, setActiveTab] = useState(() => getSavedTab(user?.role, 'attendance')); // 'attendance' | 'timetable'
  const [liveOnlineRoom, setLiveOnlineRoom] = useState(null);
  const [loading, setLoading] = useState(() => getSavedTab(user?.role, 'attendance') === 'attendance');
  const [metrics, setMetrics] = useState(null);
  const [showAngleModal, setShowAngleModal] = useState(false);
  const anglesComplete = ['front', 'left', 'right', 'top', 'bottom'].every(key =>
    user?.photoAngleStatus?.[key] || user?.profileAngles?.[key] || (key === 'front' && user?.profileImage));
  const profileUser = useProfilePhotos(user, !anglesComplete || showAngleModal);

  // Timetable state
  const [timetableSlots, setTimetableSlots] = useState([]);
  const [loadingTimetable, setLoadingTimetable] = useState(false);

  // Listen for mobile hamburger menu tab navigation events
  useEffect(() => {
    const handleNav = (e) => {
      if (e.detail?.tab) setActiveTab(e.detail.tab);
    };
    window.addEventListener('metricsedu:navigate-tab', handleNav);
    return () => window.removeEventListener('metricsedu:navigate-tab', handleNav);
  }, []);

  useEffect(() => {
    saveActiveTab(user?.role, activeTab);
    window.dispatchEvent(new CustomEvent('metricsedu:tab-changed', { detail: { tab: activeTab } }));
  }, [activeTab, user?.role]);

  useEffect(() => {
    if (activeTab === 'attendance') {
      loadDashboard();
    }
  }, [activeTab]);

  const loadDashboard = async () => {
    setLoading(true);
    try {
      const data = await api.getStudentDashboard();
      setMetrics(data.metrics);
    } catch (err) {
      console.error('Error loading student dashboard:', err);
    } finally {
      setLoading(false);
    }
  };

  const loadStudentTimetable = async () => {
    setLoadingTimetable(true);
    try {
      const div = user?.division || user?.section || 'C';
      const sem = user?.semester || 5;
      const data = await api.getTimetables(div, sem, null, null, null, user?.institutionType || 'institute');
      setTimetableSlots(data.slots || []);
    } catch (err) {
      console.error('Error loading student timetable:', err);
    } finally {
      setLoadingTimetable(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'timetable') {
      loadStudentTimetable();
    }
  }, [activeTab]);

  if (loading && activeTab === 'attendance') {
    return (
      <div className="max-w-7xl mx-auto px-4 py-20 text-center text-xs text-slate-400">
        <div className="w-8 h-8 border-2 border-[#00C49F] border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        Loading your academic attendance profile...
      </div>
    );
  }

  const hasRecordedClasses = Number(metrics?.totalClasses || 0) > 0;
  const overall = hasRecordedClasses ? metrics.overallPercentage : null;
  const isBelow75 = hasRecordedClasses && overall < 75;
  const studentCohortLabel = user?.institutionType === 'school'
    ? user?.standard || 'School'
    : user?.institutionType === 'pu_college'
      ? user?.pucYear || 'PUC'
      : `Semester ${user?.semester || '—'}`;

  if (liveOnlineRoom) {
    return (
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8">
        <OnlineClassRoom
          classId={liveOnlineRoom._id || liveOnlineRoom.sessionId || liveOnlineRoom}
          user={user}
          onLeave={() => setLiveOnlineRoom(null)}
          onClassEnded={() => {
            setLiveOnlineRoom(null);
            loadDashboard();
          }}
        />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-8 space-y-4 sm:space-y-8">
      
      {/* Student Profile Card (Logo Brand Colors) */}
      <div className="bg-gradient-to-r from-[#071b34] via-[#0b2444] to-[#071b34] border border-[#133966] rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 shadow-xl backdrop-blur-md relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-[#00a896]/10 rounded-full blur-3xl -z-10" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 sm:gap-6">
          <div className="flex items-center gap-3.5 sm:gap-6 min-w-0">
            <div className="relative shrink-0">
              {/* Real Student Avatar / Portrait */}
              <div className="w-14 h-14 sm:w-20 sm:h-20 rounded-xl sm:rounded-2xl overflow-hidden border-2 border-[#00C49F] p-0.5 shadow-lg bg-[#040d1a]">
                {user?.profileImage ? (
                  <img 
                    src={user.profileImage} 
                    alt={user.name} 
                    className="w-full h-full object-cover rounded-[10px] sm:rounded-[14px]"
                    onError={(e) => {
                      e.target.onerror = null;
                      e.target.src = '/logo.jpg';
                    }}
                  />
                ) : (
                  <div className="w-full h-full bg-[#040d1a] rounded-[10px] sm:rounded-[14px] flex items-center justify-center font-black text-xl sm:text-2xl text-[#00C49F]">
                    {user?.name?.charAt(0) || 'S'}
                  </div>
                )}
              </div>
              {user?.faceRegistered && (
                <span className="absolute -top-1 -right-1 p-0.5 sm:p-1 bg-[#00C49F] text-[#040d1a] rounded-full shadow-md" title="Face Profile Active">
                  <CheckCircle2 className="w-3 sm:w-3.5 h-3 sm:h-3.5" />
                </span>
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
                <span className="text-[9px] sm:text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40 uppercase font-mono">
                  {user?.institutionType === 'school' ? 'SCHOOL STUDENT' : 'COLLEGE STUDENT'}
                </span>
                <span className="text-[11px] sm:text-xs text-cyan-200 font-mono">
                  {user?.institutionType === 'school'
                    ? `Standard: ${user?.standard || '10th Std'} • Div ${user?.division || user?.section || 'A'}`
                    : `Division ${user?.division || user?.section || 'C'} • Semester ${user?.semester || 5}`}
                </span>
              </div>
              <h1 className="text-lg sm:text-2xl font-black text-white mt-1 truncate">
                {user?.name}
              </h1>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3 mt-1 text-[11px] sm:text-xs text-slate-300 font-mono">
                <span>{user?.institutionType === 'school' ? 'Roll No / ID:' : 'USN:'} <strong className="text-[#38bdf8] font-bold">{user?.usn}</strong></span>
                <span>•</span>
                <span>{user?.institutionType === 'school' ? (user?.standard || '10th Standard') : (user?.department || 'Computer Science & Engineering')}</span>
                {user?.parentsEmail && (
                  <>
                    <span>•</span>
                    <span className="text-[#00C49F] font-semibold bg-[#00a896]/15 px-2 py-0.5 rounded-md border border-[#00a896]/30">
                      Parent: {user.parentsEmail}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Biometric Status Summary Pill */}
          <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-center border-t sm:border-t-0 border-[#133966] pt-3 sm:pt-0">
            <div className="text-xs text-slate-300 font-medium">Biometric Recognition</div>
            <div className="mt-1 flex items-center gap-2">
              {user?.faceRegistered ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40 text-xs font-bold">
                  <CheckCircle2 className="w-4 h-4 text-[#00C49F]" />
                  Registered
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs font-bold">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                  Photo needed for attendance
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 5-Angle Face Profile Gallery (shown only until all 5 angles are uploaded) */}
        {!anglesComplete && (
          <div className="mt-4 pt-4 border-t border-[#133966]/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
                Face Angles:
              </span>
              {FACE_ANGLES.map(({ key, label }) => {
                const url = key === 'front'
                  ? (profileUser?.profileAngles?.front || user?.profileImage || '')
                  : (profileUser?.profileAngles?.[key] || '');
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setShowAngleModal(true)}
                    title={`${label} — click to upload/update`}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-xl bg-[#040d1a] border border-[#133966] hover:border-[#00C49F] transition-colors"
                  >
                    <div className="w-6 h-6 rounded-lg overflow-hidden bg-[#071b34] border border-[#133966] flex items-center justify-center shrink-0">
                      {url ? (
                        <img src={url} alt={label} className="w-full h-full object-cover" />
                      ) : (
                        <Camera className="w-3 h-3 text-slate-500" />
                      )}
                    </div>
                    <span className={`text-[10px] font-semibold ${url ? 'text-[#00C49F]' : 'text-slate-400'}`}>
                      {label.replace(' View', '')}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setShowAngleModal(true)}
              className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#00a896]/20 hover:bg-[#00a896]/35 text-[#00C49F] border border-[#00a896]/40 text-xs font-bold transition-colors"
            >
              <Camera className="w-3.5 h-3.5" />
              Upload 5-Angle Photos
            </button>
          </div>
        )}
      </div>

      <MultiAngleFaceModal
        isOpen={showAngleModal}
        onClose={() => setShowAngleModal(false)}
        user={profileUser}
        onUserUpdated={onUserUpdated}
      />

      {/* TAB 1: ATTENDANCE & SUBJECT DETAILS */}
      {activeTab === 'attendance' && (
        <div className="space-y-8">
      {/* Warning Alert if < 75% */}
      {isBelow75 && (
        <div className="p-4 sm:p-5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs sm:text-sm flex items-start gap-3 shadow-lg">
          <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-extrabold text-white text-sm">
              Attendance Alert: Below Minimum 75% Requirement
            </div>
            <p className="mt-0.5 text-rose-300/90 leading-relaxed">
              Your overall attendance is currently <strong className="font-mono text-white">{overall}%</strong>. University regulations require at least 75% attendance in each course to be eligible for semester end examinations. Please attend upcoming lectures regularly.
            </p>
          </div>
        </div>
      )}

      {/* Metrics Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        
        {/* Overall Percentage Card */}
        <div className="col-span-2 sm:col-span-1 bg-[#071b34]/95 border border-[#133966] rounded-2xl p-5 shadow-lg">
          <span className="text-slate-300 text-xs uppercase font-bold tracking-wider block">
            Overall Attendance
          </span>
          {hasRecordedClasses ? (
            <>
              <div className="flex items-baseline gap-2 mt-2">
                <span className={`text-4xl font-black font-mono ${overall >= 75 ? 'text-[#00C49F]' : 'text-rose-400'}`}>
                  {overall}%
                </span>
                <span className="text-xs text-slate-400 font-medium">/ 100%</span>
              </div>
              <div className="w-full bg-[#040d1a] h-2.5 rounded-full mt-3 overflow-hidden border border-[#133966]">
                <div
                  className={`h-full transition-all ${overall >= 75 ? 'bg-gradient-to-r from-[#00a896] to-[#00C49F]' : 'bg-rose-500'}`}
                  style={{ width: `${overall}%` }}
                />
              </div>
              <span className={`inline-block mt-2.5 text-[10px] font-bold ${overall >= 75 ? 'text-[#00C49F]' : 'text-rose-400'}`}>
                {overall >= 75 ? '✓ Exam Eligible (>= 75%)' : '⚠ Below Eligibility'}
              </span>
            </>
          ) : (
            <p className="mt-4 text-sm font-semibold text-slate-300">
              {metrics ? 'No classes have been recorded yet.' : 'Attendance data is unavailable.'}
            </p>
          )}
        </div>

        {/* Total Classes */}
        <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl p-5 shadow-lg">
          <span className="text-slate-300 text-xs uppercase font-bold tracking-wider block">
            Total Classes Held
          </span>
          <div className="text-3xl font-black font-mono text-white mt-2">
            {metrics?.totalClasses || 0}
          </div>
          <p className="text-[11px] text-cyan-200 mt-2">
            Enrolled subjects
          </p>
        </div>

        {/* Classes Attended */}
        <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl p-5 shadow-lg">
          <span className="text-slate-300 text-xs uppercase font-bold tracking-wider block">
            Attended (Present)
          </span>
          <div className="text-3xl font-black font-mono text-[#00C49F] mt-2">
            {metrics?.attendedClasses || 0}
          </div>
          <p className="text-[11px] text-[#00C49F]/80 mt-2">
            Recognized via Vision AI
          </p>
        </div>

        {/* Missed Classes */}
        <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl p-5 shadow-lg">
          <span className="text-slate-300 text-xs uppercase font-bold tracking-wider block">
            Missed (Absent)
          </span>
          <div className="text-3xl font-black font-mono text-rose-400 mt-2">
            {metrics?.missedClasses || 0}
          </div>
          <p className="text-[11px] text-slate-400 mt-2">
            Recorded absences
          </p>
        </div>

      </div>

      {/* Subject-wise Attendance Breakdown */}
      <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-xl backdrop-blur-sm">
        <div className="flex items-center gap-2 mb-4">
          <BookOpen className="w-4 h-4 text-[#00C49F]" />
          <h2 className="text-sm font-bold uppercase tracking-wider text-cyan-200">
            Subject-Wise Attendance Breakdown
          </h2>
        </div>

        {metrics?.subjects?.length > 0 ? (
          <div className="overflow-x-auto no-scrollbar rounded-xl sm:rounded-2xl border border-[#133966] touch-scroll">
            <table className="w-full text-left text-xs text-slate-300 min-w-[540px]">
              <thead className="bg-[#040d1a] text-cyan-300 font-bold uppercase tracking-wider text-[10px] border-b border-[#133966]">
                <tr>
                  <th className="py-3 px-3.5">Subject</th>
                  <th className="py-3 px-3.5">Lecturer</th>
                  <th className="py-3 px-3.5">Classes Held</th>
                  <th className="py-3 px-3.5">Attended (Present)</th>
                  <th className="py-3 px-3.5">Percentage</th>
                  <th className="py-3 px-3.5 text-center">Eligibility</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#133966]/60 font-medium">
                {metrics.subjects.map((sub) => (
                  <tr key={sub.courseId} className="hover:bg-[#0b2444]/40 transition-colors">
                    <td className="py-3 px-3.5">
                      <div className="font-bold text-white text-sm">{sub.code}</div>
                      <div className="text-[10px] text-slate-300">{sub.title}</div>
                    </td>
                    <td className="py-3 px-3.5 text-slate-300">
                      {sub.teacher}
                    </td>
                    <td className="py-3 px-3.5 font-mono">
                      {sub.totalHeld}
                    </td>
                    <td className="py-3 px-3.5 font-mono text-[#00C49F] font-bold">
                      {sub.totalAttended}
                    </td>
                    <td className="py-3 px-3.5">
                      {sub.totalHeld > 0 ? (
                        <div className="flex items-center gap-2">
                          <div className="w-16 sm:w-20 bg-[#040d1a] h-2 rounded-full overflow-hidden border border-[#133966]">
                            <div
                              className={`h-full ${sub.percentage >= 75 ? 'bg-[#00C49F]' : 'bg-rose-500'}`}
                              style={{ width: `${sub.percentage}%` }}
                            />
                          </div>
                          <span className={`font-mono font-bold ${sub.percentage >= 75 ? 'text-white' : 'text-rose-400'}`}>
                            {sub.percentage}%
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-400">No classes held</span>
                      )}
                    </td>
                    <td className="py-3 px-3.5 text-center">
                      {sub.totalHeld === 0 ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-500/10 text-slate-400 border border-slate-500/30 uppercase font-mono">
                          Pending
                        </span>
                      ) : sub.percentage >= 75 ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40 uppercase font-mono">
                          Eligible
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/30 uppercase font-mono">
                          Shortage
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="py-8 text-center text-xs text-slate-400">
            {metrics?.totalClasses === 0
              ? 'No classes have been recorded yet. Your attendance will appear after your first class.'
              : 'No subject records registered yet.'}
          </div>
        )}
      </div>

      {/* Recent Daily Lecture Logs */}
      <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl sm:rounded-3xl p-4 sm:p-6 shadow-xl backdrop-blur-sm">
        <div className="flex items-center gap-2 mb-4">
          <Clock className="w-4 h-4 text-[#00C49F]" />
          <h2 className="text-sm font-bold uppercase tracking-wider text-cyan-200">
            Daily Lecture Session Logs
          </h2>
        </div>

        {metrics?.recentLogs?.length > 0 ? (
          <div className="overflow-x-auto no-scrollbar rounded-xl sm:rounded-2xl border border-[#133966] touch-scroll">
            <table className="w-full text-left text-xs text-slate-300 min-w-[540px]">
              <thead className="bg-[#040d1a] text-cyan-300 font-bold uppercase tracking-wider text-[10px] border-b border-[#133966]">
                <tr>
                  <th className="py-3 px-3.5">Date</th>
                  <th className="py-3 px-3.5">Subject</th>
                  <th className="py-3 px-3.5">Lecturer</th>
                  <th className="py-3 px-3.5">Classroom</th>
                  <th className="py-3 px-3.5 text-center">Status (Present / Absent)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#133966]/60 font-medium">
                {metrics.recentLogs.map((log) => (
                  <tr key={log.sessionId} className="hover:bg-[#0b2444]/40 transition-colors">
                    <td className="py-3 px-3.5 font-mono text-white whitespace-nowrap">
                      {new Date(log.date).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric'
                      })}
                    </td>
                    <td className="py-3 px-3.5">
                      <div className="font-bold text-white">{log.courseCode}</div>
                      <div className="text-[10px] text-slate-300">{log.courseTitle}</div>
                    </td>
                    <td className="py-3 px-3.5 text-slate-300">
                      {log.teacherName}
                    </td>
                    <td className="py-3 px-3.5 font-mono text-cyan-200">
                      {log.classroom}
                    </td>
                    <td className="py-3 px-3.5 text-center whitespace-nowrap">
                      {log.status === 'Present' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40">
                          ✓ Present ({log.confidence}%)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/30">
                          ✗ Absent
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="py-8 text-center text-xs text-slate-400">
            No lecture logs recorded yet.
          </div>
        )}
      </div>

      <AcademicHub user={user} page="calendar" />
    </div>
  )}

  {/* TAB 2: CLASS WEEKLY TIMETABLE MATRIX */}
  {activeTab === 'timetable' && (
    <div className="bg-[#071b34]/95 border border-[#133966] rounded-3xl p-6 shadow-xl backdrop-blur-sm space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#133966]">
        <div>
          <div className="flex items-center gap-2">
            <Calendar className="w-5 h-5 text-[#00C49F]" />
            <h2 className="text-lg font-extrabold text-white">
              Official Class Weekly Timetable
            </h2>
          </div>
          <p className="text-xs text-slate-300 mt-0.5">
            Your official scheduled classes for Division {user?.division || user?.section || 'C'}. Maintained by Academic Administration.
          </p>
        </div>

        <div className="flex items-center gap-2 font-mono text-xs">
          <span className="px-3 py-1.5 rounded-xl bg-[#00a896]/20 text-[#00C49F] border border-[#00a896]/40 font-bold">
            Division {user?.division || user?.section || 'C'}
          </span>
          <span className="px-3 py-1.5 rounded-xl bg-[#040d1a] text-cyan-200 border border-[#133966] font-bold">
            {studentCohortLabel}
          </span>
        </div>
      </div>

      {loadingTimetable ? (
        <div className="py-12 text-center text-xs text-slate-400">Loading your timetable schedule...</div>
      ) : (
        <TimetableTable
          division={user?.division || user?.section || 'C'}
          semester={user?.semester || 5}
          standard={user?.standard || user?.pucYear || ''}
          pucYear={user?.pucYear || ''}
          institutionType={user?.institutionType || 'institute'}
          branch={user?.branch || user?.department || ''}
          pucDept={user?.pucDept || user?.department || ''}
          classroom={user?.division === 'C' ? 'Class Room: AS-11' : 'Smart Hall LH-301'}
          coordinator="Prof. Nandini C.V"
          slots={timetableSlots}
          isAdmin={false}
        />
      )}
    </div>
  )}

  {activeTab === 'online-class' && (
    <OnlineClassesManager
      user={user}
      onJoinClass={(liveSession) => setLiveOnlineRoom(liveSession)}
    />
  )}
  {activeTab === 'marks' && (
    <StudentMarksAnalyticsModal studentId={user?._id} studentInfo={user} isInline={true} />
  )}
  {activeTab === 'calendar' && <AcademicHub user={user} page="calendar" />}
  {activeTab === 'announcements' && <AcademicHub user={user} page="announcements" />}
  {activeTab === 'materials' && <AcademicHub user={user} page="materials" />}

    </div>
  );
}
