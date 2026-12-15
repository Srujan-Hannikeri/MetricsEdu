import { useState, useEffect, useMemo, useCallback } from 'react';
import { api } from '../services/api';
import {
  ClipboardList, RefreshCw, FileSpreadsheet, FileText,
  BookOpen, Users, Calendar, Camera, Wifi, AlertCircle, Filter
} from 'lucide-react';

/**
 * AdminAttendanceRegister
 * Full attendance register for admin — filter by semester, division, subject.
 * Shows date-wise P/A matrix, month filter, CSV & PDF (one month per page).
 */
export default function AdminAttendanceRegister({ user }) {
  const [allCourses,    setAllCourses]    = useState([]);
  const [configBranches, setConfigBranches] = useState([]);
  const [loadingCourses, setLoadingCourses] = useState(false);

  // Filters
  const [semester,  setSemester]  = useState('');
  const [division,  setDivision]  = useState('');
  const [branch,    setBranch]    = useState('');
  const [courseId,  setCourseId]  = useState('');
  const [month,     setMonth]     = useState('');

  // Register data
  const [register,  setRegister]  = useState(null);
  const [loading,   setLoading]   = useState(false);
  const [error,     setError]     = useState('');

  const tableRef = { current: null }; // plain ref for PDF

  // Load all courses & institution branches once on mount
  useEffect(() => {
    setLoadingCourses(true);
    Promise.all([
      api.getAdminRegisterCourses({}).catch(() => ({ courses: [] })),
      api.getInstitutionConfig().catch(() => ({}))
    ])
      .then(([coursesData, configData]) => {
        setAllCourses(coursesData?.courses || []);
        setConfigBranches(configData?.config?.branches || []);
      })
      .finally(() => setLoadingCourses(false));
  }, []);

  // Load register when course or month changes
  useEffect(() => {
    if (!courseId) return;
    let cancelled = false;
    setLoading(true); setError(''); setRegister(null);
    api.getAdminAttendanceRegister(courseId, division, month)
      .then(d  => { if (!cancelled) setRegister(d); })
      .catch(e => { if (!cancelled) setError(e.message || 'Failed to load register'); })
      .finally(()=> { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [courseId, month, division]);

  const pctColor = p => p >= 75 ? 'text-emerald-400' : p >= 60 ? 'text-amber-400' : 'text-rose-400';

  // Visible columns: month filter → all; default → last 4
  const visibleCols = useMemo(() => {
    if (!register) return [];
    return month ? register.dateColumns : register.dateColumns.slice(-4);
  }, [register, month]);

  const branches = useMemo(() => [
    ...new Set([
      ...configBranches,
      ...allCourses.map(c => c.branch || c.pucDept || c.standard).filter(Boolean)
    ])
  ].sort(), [configBranches, allCourses]);

  const branchScopedCourses = useMemo(() => {
    if (!branch) return allCourses;
    return allCourses.filter(c => (c.branch || c.pucDept || c.standard || '') === branch);
  }, [allCourses, branch]);

  const semesters = useMemo(
    () => [...new Set(branchScopedCourses.map(c => c.semester).filter(Boolean))].sort((a, b) => a - b),
    [branchScopedCourses]
  );

  const divisions = useMemo(() => {
    const semScoped = semester
      ? branchScopedCourses.filter(c => String(c.semester) === String(semester))
      : branchScopedCourses;
    return [...new Set(semScoped.map(c => c.section).filter(Boolean))].sort();
  }, [branchScopedCourses, semester]);

  const courses = useMemo(() => {
    return branchScopedCourses.filter(c => {
      if (semester && String(c.semester) !== String(semester)) return false;
      if (division && String(c.section || '').toUpperCase() !== String(division).toUpperCase()) return false;
      return true;
    });
  }, [branchScopedCourses, semester, division]);

  // ── CSV ────────────────────────────────────────────────────────────────────
  const downloadCSV = useCallback(() => {
    if (!register) return;
    const { course, division: div, dateColumns, students } = register;
    const months = [...new Map(dateColumns.map(c => [c.isoMonth, c.monthLabel])).entries()];
    const lines = [
      `MetricsEdu Attendance Register (Admin)`,
      `Course: ${course.code} — ${course.title} | Division: ${div || 'All'} | Teacher: ${course.teacher}`,
      `Generated: ${new Date().toLocaleString('en-IN')}`, ''
    ];
    for (const [iso, label] of months) {
      const cols = dateColumns.filter(c => c.isoMonth === iso);
      lines.push(`"Month: ${label}"`);
      lines.push(['#','USN','Name',
        ...cols.map(c=>`${c.label}${c.type==='online'?' (Online)':c.timeSlot?' '+c.timeSlot:''}`),
        'Monthly P', 'Monthly Tot', 'Sem %'
      ].map(h=>`"${h}"`).join(','));
      students.forEach((s,i) => {
        const mp = cols.filter(c=>s.attendance[c.key]==='P').length;
        lines.push([i+1, s.usn||'', s.name,
          ...cols.map(c=>s.attendance[c.key]||'-'),
          mp, cols.length, `${s.percentage}%`
        ].map(v=>`"${v}"`).join(','));
      });
      lines.push(['Class Total','','',
        ...cols.map(c=>c.totalPresent), '','',''
      ].map(v=>`"${v}"`).join(','));
      lines.push('');
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type:'text/csv' }));
    a.download = `register_${course.code}_${div||'all'}.csv`;
    a.click();
  }, [register]);

  // ── PDF ────────────────────────────────────────────────────────────────────
  const downloadPDF = useCallback(() => {
    if (!register) return;
    const { course, division: div, dateColumns, students } = register;
    const months = [...new Map(dateColumns.map(c=>[c.isoMonth,c.monthLabel])).entries()];
    let body = '';
    months.forEach(([iso, label], mi) => {
      const cols = dateColumns.filter(c => c.isoMonth === iso);
      const pb = mi > 0 ? 'page-break-before:always;' : '';
      body += `<div style="${pb}padding-top:${mi>0?'8mm':'0'}">
        <h2 style="font-size:13px;margin:0 0 2px">${course.code}: ${course.title} — Div ${div||'All'}</h2>
        <p style="font-size:9px;color:#555;margin:0 0 6px">Month: <b>${label}</b> | Teacher: ${course.teacher} | ${new Date().toLocaleString('en-IN')}</p>
        <table style="border-collapse:collapse;width:100%;font-size:9px">
          <thead><tr style="background:#1e3a5f;color:#fff">
            <th style="border:1px solid #bbb;padding:3px 5px;text-align:left">#</th>
            <th style="border:1px solid #bbb;padding:3px 5px;text-align:left">USN</th>
            <th style="border:1px solid #bbb;padding:3px 5px;text-align:left">Name</th>
            ${cols.map(c=>`<th style="border:1px solid #bbb;padding:3px 5px;text-align:center">${c.label}${c.type==='online'?' 🌐':''}<br><span style="font-weight:normal;font-size:8px">${c.timeSlot!=='Online'?c.timeSlot:''}</span></th>`).join('')}
            <th style="border:1px solid #bbb;padding:3px 5px;text-align:center">P</th>
            <th style="border:1px solid #bbb;padding:3px 5px;text-align:center">Tot</th>
            <th style="border:1px solid #bbb;padding:3px 5px;text-align:center">Sem%</th>
          </tr></thead>
          <tbody>
            ${students.map((s,i)=>{
              const mp=cols.filter(c=>s.attendance[c.key]==='P').length;
              const pStyle=s.percentage>=75?'color:#16a34a':s.percentage>=60?'color:#d97706':'color:#dc2626';
              return `<tr style="${i%2===0?'background:#f8fafc':''}">
                <td style="border:1px solid #bbb;padding:2px 4px">${i+1}</td>
                <td style="border:1px solid #bbb;padding:2px 4px;font-family:monospace">${s.usn||''}</td>
                <td style="border:1px solid #bbb;padding:2px 4px">${s.name}</td>
                ${cols.map(c=>{const v=s.attendance[c.key];const st=v==='P'?'color:#16a34a;font-weight:700':v==='A'?'color:#dc2626':'color:#aaa';return`<td style="border:1px solid #bbb;padding:2px 4px;text-align:center;${st}">${v||'—'}</td>`;}).join('')}
                <td style="border:1px solid #bbb;padding:2px 4px;text-align:center;font-weight:700">${mp}</td>
                <td style="border:1px solid #bbb;padding:2px 4px;text-align:center;color:#666">${cols.length}</td>
                <td style="border:1px solid #bbb;padding:2px 4px;text-align:center;font-weight:700;${pStyle}">${s.percentage}%</td>
              </tr>`;
            }).join('')}
          </tbody>
          <tfoot><tr style="background:#e2e8f0;font-weight:700">
            <td colspan="3" style="border:1px solid #bbb;padding:2px 5px">Class Total</td>
            ${cols.map(c=>`<td style="border:1px solid #bbb;padding:2px 4px;text-align:center;color:#16a34a">${c.totalPresent}</td>`).join('')}
            <td colspan="3" style="border:1px solid #bbb;padding:2px 4px;text-align:center">—</td>
          </tr></tfoot>
        </table></div>`;
    });
    const w = window.open('', '_blank');
    w.document.write(`<!DOCTYPE html><html><head><title>Register — ${course.code}</title>
      <style>body{font-family:sans-serif;margin:12mm}@media print{@page{margin:10mm}}</style>
      </head><body>${body}</body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 400);
  }, [register]);

  return (
    <div className="space-y-5">
      {/* Page header */}
      <div className="flex items-center gap-3">
        <ClipboardList className="w-5 h-5 text-[#00C49F]" />
        <div>
          <h2 className="text-base font-extrabold text-white">Attendance Registers</h2>
          <p className="text-xs text-slate-400">Filter by department, semester, division &amp; subject — view date-wise P/A register</p>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl p-4 flex flex-wrap gap-3 items-end">
        <div className="flex flex-col gap-1 min-w-[160px]">
          <label className="text-[11px] font-semibold text-slate-400">Department / Branch</label>
          <select value={branch} onChange={e => { setBranch(e.target.value); setSemester(''); setDivision(''); setCourseId(''); setRegister(null); }}
            className="bg-[#040d1a] border border-[#133966] text-white text-xs rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#00a896]">
            <option value="">All Departments</option>
            {branches.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1 min-w-[110px]">
          <label className="text-[11px] font-semibold text-slate-400">Semester</label>
          <select value={semester} onChange={e=>{setSemester(e.target.value); setCourseId(''); setRegister(null);}}
            className="bg-[#040d1a] border border-[#133966] text-white text-xs rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#00a896]">
            <option value="">All</option>
            {semesters.length > 0
              ? semesters.map(s=><option key={s} value={s}>Sem {s}</option>)
              : [1,2,3,4,5,6,7,8].map(s=><option key={s} value={s}>Sem {s}</option>)
            }
          </select>
        </div>
        <div className="flex flex-col gap-1 min-w-[100px]">
          <label className="text-[11px] font-semibold text-slate-400">Division</label>
          <select value={division} onChange={e=>{setDivision(e.target.value); setCourseId(''); setRegister(null);}}
            className="bg-[#040d1a] border border-[#133966] text-white text-xs rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#00a896]">
            <option value="">All</option>
            {divisions.map(d=><option key={d} value={d}>Div {d}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1 flex-1 min-w-[160px]">
          <label className="text-[11px] font-semibold text-slate-400">Subject / Course</label>
          <select value={courseId} onChange={e=>{setCourseId(e.target.value); setMonth(''); setRegister(null);}}
            className="bg-[#040d1a] border border-[#133966] text-white text-xs rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#00a896]">
            <option value="">— Select subject —</option>
            {courses.map(c=>(
              <option key={c._id} value={c._id}>
                {c.code} — {c.title} {c.semester ? `(Sem ${c.semester})` : ''} {c.section ? `Div ${c.section}` : ''} · {c.teacher?.name || ''}
              </option>
            ))}
          </select>
        </div>
        {register?.availableMonths?.length > 0 && (
          <div className="flex flex-col gap-1 min-w-[150px]">
            <label className="text-[11px] font-semibold text-slate-400">Month</label>
            <select value={month} onChange={e=>setMonth(e.target.value)}
              className="bg-[#040d1a] border border-[#133966] text-white text-xs rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#00a896]">
              <option value="">Last 4 sessions</option>
              {register.availableMonths.map(m=>(
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </div>
        )}
        {register && (
          <div className="flex items-center gap-2 pb-0.5">
            <button onClick={downloadCSV}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold hover:bg-emerald-500/25 transition">
              <FileSpreadsheet className="w-3.5 h-3.5" /> CSV
            </button>
            <button onClick={downloadPDF}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold hover:bg-rose-500/25 transition">
              <FileText className="w-3.5 h-3.5" /> PDF
            </button>
          </div>
        )}
      </div>

      {/* Loading / empty states */}
      {loadingCourses && (
        <div className="flex items-center justify-center gap-2 py-16 text-slate-400 text-xs">
          <RefreshCw className="w-4 h-4 animate-spin text-[#00C49F]" /> Loading subjects…
        </div>
      )}

      {!loadingCourses && !courseId && (
        <div className="py-16 flex flex-col items-center gap-3 bg-[#071b34]/80 rounded-2xl border border-[#133966]">
          <ClipboardList className="w-12 h-12 text-slate-700" />
          {courses.length === 0 ? (
            <>
              <p className="text-sm font-semibold text-slate-400">No subjects found</p>
              <p className="text-xs text-slate-600 text-center max-w-xs">
                {semester
                  ? `No courses are assigned for Semester ${semester}${division ? `, Division ${division}` : ''}. Try a different filter.`
                  : 'No courses have been created yet. Add courses from the Courses Directory.'}
              </p>
            </>
          ) : (
            <>
              <p className="text-sm font-semibold text-slate-400">Select a subject to view its register</p>
              <p className="text-xs text-slate-600">{courses.length} subject{courses.length !== 1 ? 's' : ''} available — use the filters above to narrow down</p>
            </>
          )}
        </div>
      )}

      {loading && (
        <div className="flex items-center justify-center gap-2 py-16 text-slate-400 text-xs">
          <RefreshCw className="w-4 h-4 animate-spin text-[#00C49F]" /> Loading register…
        </div>
      )}

      {error && !loading && (
        <div className="flex items-center gap-2 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <div>
            <p className="font-semibold">Could not load register</p>
            <p className="text-rose-400/80 mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* Register table */}
      {register && !loading && (
        register.students.length === 0 ? (
          <div className="py-16 flex flex-col items-center gap-3 bg-[#071b34]/80 rounded-2xl border border-[#133966]">
            <ClipboardList className="w-12 h-12 text-slate-700" />
            <p className="text-sm font-semibold text-slate-400">No attendance records yet</p>
            <p className="text-xs text-slate-600 text-center max-w-xs">
              No attendance sessions have been taken for <span className="text-slate-300">{register.course.code} — {register.course.title}</span>
              {register.division ? ` (Division ${register.division})` : ''} yet.
              Once teachers take attendance, it will appear here.
            </p>
          </div>
        ) : (
          <div className="bg-[#071b34]/95 border border-[#133966] rounded-2xl overflow-hidden">
            {/* Info bar */}
            <div className="px-4 py-3 bg-[#0a2540] border-b border-[#133966] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3 text-xs">
                <span className="text-white font-bold">{register.course.code} — {register.course.title}</span>
                <span className="text-slate-400">Div {register.division || 'All'} · {register.course.teacher}</span>
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-400">
                <span className="flex items-center gap-1"><Users className="w-3.5 h-3.5"/>{register.students.length} students</span>
                <span className="flex items-center gap-1"><Calendar className="w-3.5 h-3.5"/>{register.dateColumns.length} sessions</span>
                {!month && register.dateColumns.length > 4 && (
                  <span className="text-amber-400">Showing last 4 sessions — select a month to see all</span>
                )}
              </div>
            </div>

            <div className="overflow-auto max-h-[65vh]">
              <table className="text-xs w-full border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th className="bg-[#0a2540] text-slate-300 px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-0 z-20 w-8">#</th>
                    <th className="bg-[#0a2540] text-slate-300 px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-8 z-20 min-w-[76px]">USN</th>
                    <th className="bg-[#0a2540] text-slate-300 px-3 py-2.5 text-left border-b border-r border-slate-700 sticky left-[108px] z-20 min-w-[130px]">Name</th>
                    {visibleCols.map(col => (
                      <th key={col.key}
                        className={`bg-[#0a2540] px-2 py-2.5 border-b border-r border-slate-700 min-w-[64px] text-center ${col.type==='online'?'text-blue-300':'text-[#00C49F]'}`}>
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
          </div>
        )
      )}
    </div>
  );
}
