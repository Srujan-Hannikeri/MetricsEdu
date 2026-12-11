import { useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../services/api';
import {
  BookOpen, FileText, FileSpreadsheet,
  RefreshCw, Users, Calendar,
  Wifi, Camera, AlertCircle
} from 'lucide-react';

/**
 * AttendanceRegisterPage
 * Full semester / year attendance register — classroom + online sessions.
 * Shows a student × date matrix with P / A per cell, totals column,
 * and CSV / PDF download. Embedded inside TeacherDashboard's attendance tab.
 */
export default function AttendanceRegisterPage({ courses = [], user }) {
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [division, setDivision]                 = useState('');
  const [register, setRegister]                 = useState(null);
  const [loading, setLoading]                   = useState(false);
  const [error, setError]                       = useState('');
  const tableRef = useRef(null);

  // Load register whenever course or division changes
  const loadRegister = useCallback(async (cid, div) => {
    if (!cid) return;
    setLoading(true); setError(''); setRegister(null);
    try {
      const data = await api.getAttendanceRegister(cid, div || '');
      setRegister(data);
    } catch (e) {
      setError(e.message || 'Failed to load register.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedCourseId) loadRegister(selectedCourseId, division);
  }, [selectedCourseId, division, loadRegister]);

  // Auto-select first course
  useEffect(() => {
    if (courses.length > 0 && !selectedCourseId) setSelectedCourseId(courses[0]._id);
  }, [courses, selectedCourseId]);

  // ── CSV export ─────────────────────────────────────────────────────────────
  const downloadCSV = () => {
    if (!register) return;
    const { course, division: div, dateColumns, students } = register;

    const header = [
      'Sl No', 'USN', 'Student Name',
      ...dateColumns.map(c => `${c.label}${c.type === 'online' ? ' (Online)' : ''}`),
      'Total Present', 'Total Classes', 'Percentage'
    ];

    const rows = students.map((s, i) => [
      i + 1, s.usn, s.name,
      ...dateColumns.map(c => s.attendance[c.key] || '-'),
      s.totalPresent, s.totalClasses, `${s.percentage}%`
    ]);

    const lines = [
      `MetricsEdu — Attendance Register`,
      `Course: ${course.code} — ${course.title}`,
      `Division: ${div || 'All'}   Teacher: ${course.teacher}`,
      `Generated: ${new Date().toLocaleString('en-IN')}`,
      '',
      header.map(h => `"${h}"`).join(','),
      ...rows.map(r => r.map(v => `"${v}"`).join(','))
    ];

    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url; a.download = `register_${course.code}_${div || 'all'}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  // ── PDF export (browser print) ─────────────────────────────────────────────
  const downloadPDF = () => {
    if (!register || !tableRef.current) return;
    const { course, division: div } = register;
    const html = `<!DOCTYPE html><html><head>
      <title>Attendance Register — ${course.code}</title>
      <style>
        body { font-family: sans-serif; font-size: 10px; margin: 15mm; }
        h2 { font-size: 14px; margin: 0 0 2px; }
        p  { font-size: 10px; margin: 0 0 8px; color: #444; }
        table { border-collapse: collapse; width: 100%; }
        th, td { border: 1px solid #bbb; padding: 3px 5px; text-align: center; white-space: nowrap; }
        th { background: #1e3a5f; color: #fff; font-size: 9px; }
        td:nth-child(1), td:nth-child(2), td:nth-child(3) { text-align: left; }
        .P  { color: #16a34a; font-weight: 700; }
        .A  { color: #dc2626; }
        .low { background: #fef2f2; }
        .ok  { background: #f0fdf4; }
        tfoot td { font-weight: 700; background: #f8fafc; }
      </style>
    </head><body>
      <h2>Attendance Register — ${course.code}: ${course.title}</h2>
      <p>Division: ${div || 'All'} &nbsp;|&nbsp; Teacher: ${course.teacher} &nbsp;|&nbsp; Generated: ${new Date().toLocaleString('en-IN')}</p>
      ${tableRef.current.outerHTML}
    </body></html>`;
    const w = window.open('', '_blank');
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => { w.print(); }, 500);
  };

  // ── Color for attendance percentage ───────────────────────────────────────
  const pctColor = (p) =>
    p >= 75 ? 'text-emerald-400' : p >= 60 ? 'text-amber-400' : 'text-rose-400';
  const rowBg = (p) =>
    p >= 75 ? '' : p >= 60 ? 'bg-amber-500/5' : 'bg-rose-500/5';

  return (
    <div className="space-y-4">

      {/* Header controls */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
          <BookOpen className="w-4 h-4 text-[#00C49F] shrink-0" />
          <select
            value={selectedCourseId}
            onChange={e => setSelectedCourseId(e.target.value)}
            className="flex-1 bg-[#0d2137] border border-slate-700 text-white text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-[#00a896]"
          >
            <option value="">Select course…</option>
            {courses.map(c => (
              <option key={c._id} value={c._id}>{c.code} — {c.title}</option>
            ))}
          </select>
        </div>

        <input
          type="text"
          value={division}
          onChange={e => setDivision(e.target.value.toUpperCase())}
          placeholder="Division (e.g. A)"
          className="w-28 bg-[#0d2137] border border-slate-700 text-white text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-[#00a896]"
        />

        <button
          onClick={() => loadRegister(selectedCourseId, division)}
          disabled={!selectedCourseId || loading}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#00a896]/20 border border-[#00a896]/40 text-[#00C49F] text-xs font-semibold hover:bg-[#00a896]/30 disabled:opacity-40 transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>

        {register && (
          <>
            <button onClick={downloadCSV}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold hover:bg-emerald-500/25 transition">
              <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
            </button>
            <button onClick={downloadPDF}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold hover:bg-rose-500/25 transition">
              <FileText className="w-3.5 h-3.5" /> PDF
            </button>
          </>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0" />{error}
        </div>
      )}

      {/* Loading */}
      {loading && (
        <div className="flex items-center justify-center gap-3 py-16 text-slate-400 text-sm">
          <RefreshCw className="w-5 h-5 animate-spin text-[#00C49F]" />
          Loading register…
        </div>
      )}

      {/* Summary cards */}
      {register && !loading && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { label: 'Total Students', value: register.students.length, icon: Users,     color: 'text-cyan-400'    },
              { label: 'Total Sessions', value: register.dateColumns.length, icon: Calendar, color: 'text-purple-400' },
              { label: 'Classroom',      value: register.dateColumns.filter(d=>d.type==='classroom').length, icon: Camera, color: 'text-[#00C49F]' },
              { label: 'Online',         value: register.dateColumns.filter(d=>d.type==='online').length, icon: Wifi, color: 'text-blue-400' }
            ].map(c => (
              <div key={c.label} className="p-3 rounded-xl bg-[#071b34]/80 border border-slate-800 flex items-center gap-3">
                <c.icon className={`w-5 h-5 ${c.color} shrink-0`} />
                <div>
                  <p className="text-white font-bold text-lg leading-none">{c.value}</p>
                  <p className="text-slate-400 text-xs mt-0.5">{c.label}</p>
                </div>
              </div>
            ))}
          </div>

          {/* Register table */}
          <div className="overflow-auto rounded-xl border border-slate-800 bg-[#071b34]/60 max-h-[65vh]">
            <table ref={tableRef} className="text-xs w-full border-collapse">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className="bg-[#0a2540] text-slate-300 font-semibold px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-0 z-20">
                    #
                  </th>
                  <th className="bg-[#0a2540] text-slate-300 font-semibold px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-6 z-20 min-w-[80px]">
                    USN
                  </th>
                  <th className="bg-[#0a2540] text-slate-300 font-semibold px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-[120px] z-20 min-w-[130px]">
                    Name
                  </th>
                  {register.dateColumns.map(col => (
                    <th key={col.key}
                      className={`bg-[#0a2540] font-semibold px-2 py-2.5 border-b border-r border-slate-700 min-w-[64px] ${col.type === 'online' ? 'text-blue-300' : 'text-[#00C49F]'}`}>
                      <div className="flex flex-col items-center gap-0.5">
                        {col.type === 'online'
                          ? <Wifi className="w-3 h-3 text-blue-400" />
                          : <Camera className="w-3 h-3 text-[#00C49F]" />}
                        <span>{col.label}</span>
                        {col.timeSlot && col.timeSlot !== 'Online' && (
                          <span className="text-slate-500 font-normal text-[10px]">{col.timeSlot}</span>
                        )}
                      </div>
                    </th>
                  ))}
                  <th className="bg-[#0a2540] text-amber-300 font-semibold px-3 py-2.5 border-b border-r border-slate-700 min-w-[72px]">
                    Present
                  </th>
                  <th className="bg-[#0a2540] text-amber-300 font-semibold px-3 py-2.5 border-b border-r border-slate-700 min-w-[64px]">
                    Total
                  </th>
                  <th className="bg-[#0a2540] text-amber-300 font-semibold px-3 py-2.5 border-b border-slate-700 min-w-[64px]">
                    %
                  </th>
                </tr>
              </thead>
              <tbody>
                {register.students.map((s, i) => (
                  <tr key={s.id} className={`border-b border-slate-800/60 hover:bg-white/[0.02] transition ${rowBg(s.percentage)}`}>
                    <td className="px-3 py-2 text-slate-500 border-r border-slate-800 sticky left-0 bg-[#071b34]">{i+1}</td>
                    <td className="px-3 py-2 text-slate-300 font-mono border-r border-slate-800 sticky left-6 bg-[#071b34]">{s.usn || '—'}</td>
                    <td className="px-3 py-2 text-white font-medium border-r border-slate-800 sticky left-[120px] bg-[#071b34]">{s.name}</td>
                    {register.dateColumns.map(col => {
                      const v = s.attendance[col.key];
                      return (
                        <td key={col.key} className="px-2 py-2 text-center border-r border-slate-800">
                          {v === 'P'
                            ? <span className="text-emerald-400 font-bold">P</span>
                            : v === 'A'
                              ? <span className="text-rose-400">A</span>
                              : <span className="text-slate-600">—</span>}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-center font-semibold text-white border-r border-slate-800">{s.totalPresent}</td>
                    <td className="px-3 py-2 text-center text-slate-400 border-r border-slate-800">{s.totalClasses}</td>
                    <td className={`px-3 py-2 text-center font-bold ${pctColor(s.percentage)}`}>
                      {s.percentage}%
                    </td>
                  </tr>
                ))}
              </tbody>
              {/* Footer: per-column totals */}
              <tfoot className="sticky bottom-0">
                <tr className="bg-[#0a2540] border-t-2 border-slate-600">
                  <td colSpan={3} className="px-3 py-2 text-slate-300 font-semibold text-left border-r border-slate-700 sticky left-0 bg-[#0a2540]">
                    Class Total
                  </td>
                  {register.dateColumns.map(col => (
                    <td key={col.key} className="px-2 py-2 text-center text-emerald-400 font-bold border-r border-slate-700">
                      {col.totalPresent}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-center text-amber-300 font-bold border-r border-slate-700">
                    —
                  </td>
                  <td className="px-3 py-2 text-center text-amber-300 font-bold border-r border-slate-700">
                    {register.dateColumns.length}
                  </td>
                  <td className="px-3 py-2 text-center text-amber-300 font-bold">—</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400 pt-1">
            <span className="flex items-center gap-1.5"><Camera className="w-3.5 h-3.5 text-[#00C49F]" /> Classroom session</span>
            <span className="flex items-center gap-1.5"><Wifi className="w-3.5 h-3.5 text-blue-400" /> Online session</span>
            <span className="flex items-center gap-1.5"><span className="text-emerald-400 font-bold">P</span> Present</span>
            <span className="flex items-center gap-1.5"><span className="text-rose-400">A</span> Absent</span>
            <span className="flex items-center gap-1.5"><span className="text-slate-600">—</span> No class record</span>
            <span className="flex items-center gap-1.5 ml-auto">
              <span className={`${pctColor(75)} font-semibold`}>≥75%</span> OK &nbsp;
              <span className={`${pctColor(60)} font-semibold`}>60–74%</span> Low &nbsp;
              <span className={`${pctColor(0)} font-semibold`}>&lt;60%</span> Critical
            </span>
          </div>
        </>
      )}

      {/* Empty state */}
      {!loading && !error && !register && selectedCourseId && (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-slate-500">
          <BookOpen className="w-10 h-10 text-slate-700" />
          <p className="text-sm">Select a course to view the attendance register.</p>
        </div>
      )}
    </div>
  );
}
