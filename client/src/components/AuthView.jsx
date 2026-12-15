import React, { useEffect, useState } from 'react';
import {
  ShieldCheck, School as SchoolIcon, GraduationCap, Lock,
  Mail, User, KeyRound, ArrowRight, CheckCircle2, AlertCircle,
  Building2, RefreshCw, X, ChevronRight, BookOpen, Layers, Eye, EyeOff
} from 'lucide-react';
import { api, setToken } from '../services/api';
import { preloadDashboard } from '../App';

// ─── Institution type definitions ────────────────────────────────────────────
const INSTITUTION_TYPES = [
  {
    id: 'institute',
    label: 'Engineering Institute',
    shortLabel: 'Institute',
    emoji: '🏛️',
    color: 'text-[#38bdf8] border-cyan-500/40 bg-cyan-500/10',
    activeColor: 'bg-cyan-500/20 border-cyan-500/60',
    desc: 'B.E / B.Tech — 8 semester degree programmes'
  },
  {
    id: 'diploma',
    label: 'Diploma (Polytechnic)',
    shortLabel: 'Diploma',
    emoji: '📐',
    color: 'text-amber-300 border-amber-500/40 bg-amber-500/10',
    activeColor: 'bg-amber-500/20 border-amber-500/60',
    desc: 'Polytechnic diploma — 6 semester programmes'
  },
  {
    id: 'pu_college',
    label: 'PU College',
    shortLabel: 'PU College',
    emoji: '📚',
    color: 'text-purple-300 border-purple-500/40 bg-purple-500/10',
    activeColor: 'bg-purple-500/20 border-purple-500/60',
    desc: '1st & 2nd PUC — Science / Arts / Commerce'
  },
  {
    id: 'school',
    label: 'School (1st–10th Std)',
    shortLabel: 'School',
    emoji: '🏫',
    color: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10',
    activeColor: 'bg-emerald-500/20 border-emerald-500/60',
    desc: 'Primary & secondary school up to 10th standard'
  }
];

// Public demo accounts are shared and must only be used with synthetic data.
const DEMO_ACCOUNTS = {
  institute: [
    {
      role: 'admin',
      id: 'ADM-DEMO-001',
      pw: 'f16a0ebd7af064ecc61bd25291c7976617d14f4748482039',
      label: 'Demo Engineering College Admin',
      desc: 'Explore the synthetic demo college data'
    },
    {
      role: 'teacher',
      id: 'TCH-101',
      pw: 'fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0',
      label: 'Demo Engineering College Teacher',
      desc: 'Explore the synthetic engineering classes'
    },
    {
      role: 'student',
      id: '1MS22CS001',
      pw: '3a759955767ccec4e5693e5cacae4d45775479232c5529c6',
      label: 'Rohit Sharma (1MS22CS001)',
      desc: 'Men\'s Cricket Team · Register face & view attendance'
    },
    {
      role: 'student',
      id: '1MS22CS002',
      pw: '3a759955767ccec4e5693e5cacae4d45775479232c5529c6',
      label: 'Virat Kohli (1MS22CS002)',
      desc: 'Men\'s Cricket Team · Register face & view attendance'
    },
    {
      role: 'student',
      id: '1MS22CS017',
      pw: '3a759955767ccec4e5693e5cacae4d45775479232c5529c6',
      label: 'Smriti Mandhana (1MS22CS017)',
      desc: 'Women\'s Cricket Team · Register face & view attendance'
    }
  ],
  diploma: [
    {
      role: 'admin',
      id: 'ADM-DIP-001',
      pw: 'f16a0ebd7af064ecc61bd25291c7976617d14f4748482039',
      label: 'Demo Polytechnic Admin',
      desc: 'Explore the synthetic diploma institution data'
    },
    {
      role: 'teacher',
      id: 'TCH-DIP-DCS-01',
      pw: 'fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0',
      label: 'Demo Polytechnic Teacher',
      desc: 'Explore the synthetic diploma classes'
    },
    {
      role: 'student',
      id: 'DIP-DCS-001',
      pw: '3a759955767ccec4e5693e5cacae4d45775479232c5529c6',
      label: 'Demo Polytechnic Student',
      desc: 'Explore the synthetic diploma student account'
    }
  ],
  pu_college: [
    {
      role: 'admin',
      id: 'ADM-PUC-001',
      pw: 'f16a0ebd7af064ecc61bd25291c7976617d14f4748482039',
      label: 'Demo PU College Admin',
      desc: 'Explore the synthetic PU College data'
    },
    {
      role: 'teacher',
      id: 'TCH-PUC-SCI-01',
      pw: 'fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0',
      label: 'Demo PU College Teacher',
      desc: 'Explore the synthetic PU classes'
    },
    {
      role: 'student',
      id: 'PUC-1PUC-S-001',
      pw: '3a759955767ccec4e5693e5cacae4d45775479232c5529c6',
      label: 'Demo PU College Student',
      desc: 'Explore the synthetic PU student account'
    }
  ],
  school: [
    {
      role: 'admin',
      id: 'ADM-SCH-001',
      pw: 'f16a0ebd7af064ecc61bd25291c7976617d14f4748482039',
      label: 'Demo School Admin',
      desc: 'Explore the synthetic school data'
    },
    {
      role: 'teacher',
      id: 'TCH-SCH-01',
      pw: 'fa1e764f9ddba8d514dc81548ffd491a0082b0be714a78c0',
      label: 'Demo School Teacher',
      desc: 'Explore the synthetic school classes'
    },
    {
      role: 'student',
      id: 'SCH-10-001',
      pw: '3a759955767ccec4e5693e5cacae4d45775479232c5529c6',
      label: 'Demo School Student',
      desc: 'Explore the synthetic school student account'
    }
  ]
};

const SCHOOL_STANDARDS = ['1st Std','2nd Std','3rd Std','4th Std','5th Std',
                          '6th Std','7th Std','8th Std','9th Std','10th Std'];
const PUC_YEARS = ['1st PUC', '2nd PUC'];
const PUC_DEPTS = ['Science', 'Arts', 'Commerce'];
const INST_BRANCHES = [
  'Computer Science & Engineering',
  'Computer Science & Engineering (AI & ML)',
  'Computer Science & Engineering (Data Science)',
  'Information Science & Engineering',
  'Electronics & Communication Engineering',
  'Electrical & Electronics Engineering',
  'Mechanical Engineering',
  'Civil Engineering',
  'Chemical Engineering',
  'Biotechnology'
];
const DIPLOMA_BRANCHES = [
  'Computer Science & Engineering',
  'Information Science & Engineering',
  'Electronics & Communication Engineering',
  'Electrical & Electronics Engineering',
  'Mechanical Engineering',
  'Civil Engineering'
];

export default function AuthView({ onAuthSuccess, testingMode = false }) {
  const [mode, setMode] = useState('login');
  const [selectedRole, setSelectedRole] = useState('teacher');
  const [institutionType, setInstitutionType] = useState('institute');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sessionConflict, setSessionConflict] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showAdminRegistrationCode, setShowAdminRegistrationCode] = useState(false);
  const [showForgotNewPassword, setShowForgotNewPassword] = useState(false);
  const [showForgotConfirmPassword, setShowForgotConfirmPassword] = useState(false);
  const [registrationOtp, setRegistrationOtp] = useState('');
  const [registrationOtpSent, setRegistrationOtpSent] = useState(false);
  const [registrationOtpLoading, setRegistrationOtpLoading] = useState(false);
  const [registrationVerificationToken, setRegistrationVerificationToken] = useState('');
  const [registrationEmailNotice, setRegistrationEmailNotice] = useState('');
  const [registrationEmailError, setRegistrationEmailError] = useState('');

  // Form fields
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [adminId, setAdminId] = useState('');
  const [adminRegistrationCode, setAdminRegistrationCode] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [usn, setUsn] = useState('');
  const [parentsEmail, setParentsEmail] = useState('');
  const [department, setDepartment] = useState('Computer Science & Engineering');
  const [semester, setSemester] = useState(1);
  const [section, setSection] = useState('A');
  const [identifier, setIdentifier] = useState('');
  const [standard, setStandard] = useState('10th Std');
  const [pucYear, setPucYear] = useState('1st PUC');
  const [pucDept, setPucDept] = useState('Science');

  // Forgot password
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [forgotStep, setForgotStep] = useState(1);
  const [forgotRole, setForgotRole] = useState('teacher');
  const [forgotIdentifier, setForgotIdentifier] = useState('');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotError, setForgotError] = useState('');
  const [forgotSuccess, setForgotSuccess] = useState('');

  const instCfg = INSTITUTION_TYPES.find(t => t.id === institutionType);

  const resetRegistrationVerification = () => {
    setRegistrationOtp('');
    setRegistrationOtpSent(false);
    setRegistrationVerificationToken('');
    setRegistrationEmailNotice('');
    setRegistrationEmailError('');
  };

  useEffect(() => {
    resetRegistrationVerification();
  }, [testingMode]);

  const handleRequestRegistrationOtp = async () => {
    setRegistrationEmailError('');
    setRegistrationEmailNotice('');
    setRegistrationOtpLoading(true);
    try {
      const response = await api.requestRegistrationEmailOtp(email.trim(), selectedRole);
      setRegistrationOtpSent(true);
      setRegistrationEmailNotice(response.message || 'Verification code sent.');
    } catch (requestError) {
      setRegistrationEmailError(requestError.message || 'Could not send verification code.');
    } finally {
      setRegistrationOtpLoading(false);
    }
  };

  const handleVerifyRegistrationOtp = async () => {
    setRegistrationEmailError('');
    setRegistrationEmailNotice('');
    setRegistrationOtpLoading(true);
    try {
      const response = await api.verifyRegistrationEmailOtp(email.trim(), selectedRole, registrationOtp.trim());
      setRegistrationVerificationToken(response.verificationToken);
      setRegistrationEmailNotice('Email verified. You can create your account.');
    } catch (verificationError) {
      setRegistrationEmailError(verificationError.message || 'Could not verify the email code.');
    } finally {
      setRegistrationOtpLoading(false);
    }
  };

  const handleQuickDemo = (acc) => {
    setSelectedRole(acc.role);
    setMode('login');
    setError('');
    setIdentifier(acc.id);
    setPassword(acc.pw);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(''); setSuccessMsg(''); setSessionConflict(false); setLoading(true);
    try {
      if (mode === 'login') {
        const idToSubmit = identifier.trim() || email.trim();
        if (!idToSubmit || !password) throw new Error('Please provide identifier and password');
        preloadDashboard(selectedRole);
        const data = await api.login(idToSubmit, password, selectedRole);
        setToken(data.token);
        setSessionConflict(false);
        setSuccessMsg('Login successful! Loading your dashboard...');
        onAuthSuccess(data.user);
      } else {
        if (!name || !email || !password) throw new Error('Name, email and password are required');
        if (!testingMode && !registrationVerificationToken) throw new Error('Verify your email address before creating the account.');
        const payload = {
          name,
          email,
          password,
          role: selectedRole,
          institutionType
        };
        if (registrationVerificationToken) payload.emailVerificationToken = registrationVerificationToken;

        if (selectedRole === 'admin') {
          if (!adminId) throw new Error('Admin ID is required');
          if (!adminRegistrationCode) throw new Error('Admin invitation code is required');
          payload.adminId = adminId.trim();
          payload.adminRegistrationCode = adminRegistrationCode;
        } else if (selectedRole === 'teacher') {
          if (!teacherId) throw new Error('Teacher ID is required');
          payload.teacherId = teacherId.trim();
          if (institutionType === 'institute' || institutionType === 'diploma') {
            payload.department = department;
            payload.branch = department;
          }
          if (institutionType === 'pu_college') { payload.pucYear = pucYear; payload.pucDept = pucDept; }
        } else if (selectedRole === 'student') {
          if (!usn) throw new Error('Student ID / USN / Roll No is required');
          payload.usn = usn.trim().toUpperCase();
          payload.section = section.trim().toUpperCase();

          if (institutionType === 'school') {
            if (!parentsEmail) throw new Error("Parent's email is required for school students");
            payload.parentsEmail = parentsEmail.trim();
            payload.standard = standard;
          } else if (institutionType === 'pu_college') {
            payload.pucYear = pucYear;
            payload.pucDept = pucDept;
            if (parentsEmail) payload.parentsEmail = parentsEmail.trim();
          } else {
            payload.semester = Number(semester);
            payload.department = department;
            if (parentsEmail) payload.parentsEmail = parentsEmail.trim();
          }
        }

        const data = await api.register(payload);
        setToken(data.token);
        setSessionConflict(false);
        setSuccessMsg(data.welcomeEmailSent === false
          ? 'Account created. The welcome email could not be delivered; please contact support.'
          : 'Account created! A role-specific welcome email has been sent.');
        onAuthSuccess(data.user);
      }
    } catch (err) {
      if (err.sessionConflict || err.status === 409) {
        setSessionConflict(true);
        setError('This account is currently active on another device. Logout from old device and login here.');
      } else {
        setSessionConflict(false);
        setError(err.message || 'Authentication failed.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleForceLogin = async () => {
    setError(''); setSuccessMsg(''); setLoading(true);
    try {
      const idToSubmit = identifier.trim() || email.trim();
      preloadDashboard(selectedRole);
      const data = await api.login(idToSubmit, password, selectedRole, true);
      setToken(data.token);
      setSessionConflict(false);
      setSuccessMsg('Logged out from previous device. Loading your dashboard...');
      onAuthSuccess(data.user);
    } catch (err) {
      setError(err.message || 'Could not logout from previous device.');
    } finally {
      setLoading(false);
    }
  };

  const handleRequestForgotOtp = async (e) => {
    e.preventDefault();
    setForgotError(''); setForgotLoading(true);
    try {
      await api.forgotPassword(forgotRole, forgotIdentifier.trim(), forgotEmail.trim());
      setForgotSuccess('OTP sent to the registered email for this account.');
      setForgotStep(2);
    } catch (err) { setForgotError(err.message); }
    finally { setForgotLoading(false); }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    setForgotError('');
    if (forgotNewPassword !== forgotConfirmPassword) { setForgotError('Passwords do not match.'); return; }
    setForgotLoading(true);
    try {
      await api.verifyResetOTP(forgotRole, forgotIdentifier.trim(), forgotEmail.trim(), forgotOtp.trim());
      await api.resetPassword(forgotRole, forgotIdentifier.trim(), forgotEmail.trim(), forgotOtp.trim(), forgotNewPassword);
      setForgotSuccess('Password reset! Please sign in.');
      setTimeout(() => { setShowForgotModal(false); setForgotStep(1); setMode('login'); }, 1500);
    } catch (err) { setForgotError(err.message); }
    finally { setForgotLoading(false); }
  };

  const demoAccounts = DEMO_ACCOUNTS[institutionType] || [];
  const roleIcons = { admin: ShieldCheck, teacher: SchoolIcon, student: GraduationCap };

  return (
    <div className="min-h-[calc(100vh-5rem)] flex items-center justify-center p-3 sm:p-6 lg:p-8">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-0 bg-[#071b34]/95 border border-[#133966] rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden">

        {/* ── LEFT: demo accounts ───────────────────────────────────────────── */}
        <div className="lg:col-span-5 bg-gradient-to-br from-[#040d1a] to-[#071b34] p-4 sm:p-8 flex flex-col gap-4 sm:gap-5 border-t lg:border-t-0 lg:border-r border-[#133966] order-2 lg:order-1">

          {/* Logo */}
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-[#00a896]/20 border border-[#00a896]/40 p-1 flex items-center justify-center shrink-0">
              <img src="/logo.jpg" alt="Logo" className="w-full h-full object-cover rounded-lg" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-black text-white">MetricsEdu</h1>
              <p className="text-[9px] sm:text-[10px] text-[#00C49F] font-bold tracking-wider">SMART CLASSROOM</p>
            </div>
          </div>

          {/* Demo accounts for selected institution */}
          <div className="bg-[#040d1a]/85 rounded-2xl p-3.5 sm:p-4 border border-[#133966] flex-1">
            <div className="flex items-center justify-between mb-3">
              <span className="text-[11px] uppercase tracking-wider font-bold text-slate-300">⚡ Demo Accounts</span>
              <span className={`text-[10px] px-2 py-0.5 rounded-full border font-bold ${instCfg?.color || ''}`}>{instCfg?.shortLabel}</span>
            </div>
            <div className="space-y-2">
              {demoAccounts.length === 0 && (
                <p className="text-xs text-slate-400 py-3">No demo accounts are seeded for this institution type.</p>
              )}
              {demoAccounts.map((acc, i) => {
                const Icon = roleIcons[acc.role];
                const colors = { admin: 'text-rose-400 bg-rose-500/15 border-rose-500/30 hover:border-rose-500/60',
                  teacher: 'text-[#00C49F] bg-[#00a896]/15 border-[#00a896]/30 hover:border-[#00a896]',
                  student: 'text-[#38bdf8] bg-cyan-500/10 border-cyan-500/30 hover:border-cyan-500/60' };
                return (
                  <button key={i} onClick={() => handleQuickDemo(acc)}
                    className={`w-full text-left p-2 sm:p-2.5 rounded-xl border transition-all flex items-center justify-between group bg-[#071b34] ${colors[acc.role]}`}>
                    <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                      <div className={`p-1.5 rounded-lg border ${colors[acc.role]} shrink-0`}>
                        <Icon className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-100 truncate">{acc.label}</div>
                        <div className="text-[10px] text-slate-400 font-mono truncate">{acc.id}</div>
                        <div className="text-[9px] text-slate-500 mt-0.5 truncate">{acc.desc}</div>
                      </div>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-500 group-hover:translate-x-1 transition-transform shrink-0 ml-1" />
                  </button>
                );
              })}
            </div>
            {demoAccounts.length > 0 && (
              <p className="text-[10px] text-amber-300/80 mt-3">
                Public demo accounts are shared. Use only for synthetic demo data.
              </p>
            )}
          </div>

          <div className="text-[11px] text-slate-500 border-t border-[#133966] pt-3 flex items-center justify-between">
            <span className="text-[#00C49F] flex items-center gap-1 font-mono"><span className="w-1.5 h-1.5 rounded-full bg-[#00C49F] animate-pulse" /> 100% JS Vision</span>
          </div>
        </div>

        {/* ── RIGHT: Auth form ─────────────────────────────────────────────────── */}
        <div className="lg:col-span-7 p-4 sm:p-8 flex flex-col justify-center gap-4 sm:gap-5 order-1 lg:order-2">

          {/* Institution type selector */}
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">Select Institution Type:</p>
            <div className="grid grid-cols-2 gap-2">
              {INSTITUTION_TYPES.map(t => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setInstitutionType(t.id);
                    if (t.id === 'institute' || t.id === 'diploma') setDepartment((t.id === 'diploma' ? DIPLOMA_BRANCHES : INST_BRANCHES)[0]);
                    setError('');
                    setIdentifier('');
                    setPassword('');
                  }}
                  className={`p-2.5 sm:p-3 rounded-xl sm:rounded-2xl border text-left transition-all ${
                    institutionType === t.id
                      ? `${t.activeColor} ring-1 ring-offset-0 ring-current`
                      : 'border-[#133966] hover:border-slate-600 bg-[#040d1a]/60'
                  }`}
                >
                  <div className="text-sm sm:text-base mb-0.5">{t.emoji}</div>
                  <div className={`text-xs font-bold leading-tight ${institutionType === t.id ? t.color.split(' ')[0] : 'text-slate-300'}`}>{t.shortLabel}</div>
                  <div className="text-[9px] sm:text-[10px] text-slate-500 leading-tight mt-0.5 line-clamp-2">{t.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Mode switcher */}
          <div className="flex items-center justify-between pb-3 sm:pb-4 border-b border-[#133966]">
            <div>
              <h3 className="text-lg sm:text-xl font-black text-white">{mode === 'login' ? 'Sign In' : 'Create Account'}</h3>
              <p className="text-xs text-cyan-200/70 mt-0.5">{instCfg?.emoji} {instCfg?.label} Portal</p>
            </div>
            <div className="flex bg-[#040d1a] p-1 rounded-xl border border-[#133966]">
                  {['login','register'].map(m => (
                    <button key={m} onClick={() => {
                      setMode(m);
                      setError('');
                    }}
                  className={`px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all capitalize ${mode === m
                    ? 'bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] shadow-md'
                    : 'text-slate-400 hover:text-white'}`}>
                  {m === 'login' ? 'Login' : 'Register'}
                </button>
              ))}
            </div>
          </div>

          {/* Role selector */}
          <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
            {[
              { id: 'admin', label: 'Admin', sub: 'Admin ID' },
              { id: 'teacher', label: institutionType === 'school' ? 'Teacher' : 'Lecturer', sub: 'Teacher ID' },
              { id: 'student', label: 'Student', sub: institutionType === 'school' ? 'Roll No' : institutionType === 'pu_college' ? 'Roll No' : 'USN' }
            ].map(r => {
              const Icon = roleIcons[r.id];
              return (
                <button key={r.id} onClick={() => {
                    if (selectedRole !== r.id) resetRegistrationVerification();
                    setSelectedRole(r.id);
                    setError('');
                  }}
                  className={`p-2 sm:p-2.5 rounded-xl sm:rounded-2xl border text-center transition-all flex flex-col items-center gap-1 ${selectedRole === r.id
                    ? 'bg-[#0b2444] border-[#00C49F] ring-1 ring-[#00C49F]/50'
                    : 'bg-[#040d1a]/80 border-[#133966] hover:border-slate-600 text-slate-400'}`}>
                  <Icon className={`w-4 h-4 sm:w-5 sm:h-5 ${selectedRole === r.id ? 'text-[#00C49F]' : 'text-slate-500'}`} />
                  <span className={`text-[11px] sm:text-xs font-bold truncate max-w-full ${selectedRole === r.id ? 'text-white' : 'text-slate-300'}`}>{r.label}</span>
                  <span className="text-[9px] sm:text-[10px] font-mono text-cyan-200/60 truncate max-w-full">{r.sub}</span>
                </button>
              );
            })}
          </div>

          {/* Error / success */}
          {sessionConflict ? (
            <div className="p-4 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs space-y-3 animate-fade-in shadow-lg shadow-amber-950/30">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-amber-300 text-xs sm:text-sm">Active Session on Another Device</p>
                  <p className="text-amber-200/90 text-xs mt-1 leading-relaxed">
                    Another device has recently used this account. Sign out there first, or end that session and log in here. Inactive sessions expire automatically after a few minutes.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleForceLogin}
                disabled={loading}
                className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-md transition-all active:scale-95 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>End other session and log in here</span>
              </button>
            </div>
          ) : error ? (
            <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />{error}
            </div>
          ) : null}
          {successMsg && (
            <div className="p-3 rounded-xl bg-[#00a896]/15 border border-[#00a896]/30 text-[#67e8f9] text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />{successMsg}
            </div>
          )}

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-3">
            {mode === 'register' && (
              <div>
                <label className="text-xs font-semibold text-slate-300 mb-1 block">Full Name *</label>
                <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Prof. Nandini C.V" required
                  className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]" />
              </div>
            )}

            {/* Identifier (login) or ID field (register) */}
            {mode === 'login' ? (
              <div>
                <label className="text-xs font-semibold text-slate-300 mb-1 block">
                  {selectedRole === 'admin' ? 'Admin ID' : selectedRole === 'teacher' ? 'Teacher ID' : 'Student USN / Roll No'}
                </label>
                <input value={identifier} onChange={e => { setIdentifier(e.target.value); if (sessionConflict) setSessionConflict(false); }} placeholder="Enter your ID"
                  className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white font-mono focus:outline-none focus:border-[#00a896]" />
              </div>
            ) : (
              <>
                {selectedRole === 'admin' && (
                  <>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">Admin ID *</label>
                      <input value={adminId} onChange={e => setAdminId(e.target.value)} placeholder="e.g. ADM-INST-002" required
                        className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white font-mono focus:outline-none focus:border-[#00a896]" />
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">Admin invitation code *</label>
                      <div className="relative">
                        <input type={showAdminRegistrationCode ? 'text' : 'password'} value={adminRegistrationCode} onChange={e => setAdminRegistrationCode(e.target.value)} required autoComplete="new-password"
                          className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 pr-10 text-xs text-white focus:outline-none focus:border-[#00a896]" />
                        <button type="button" onClick={() => setShowAdminRegistrationCode(value => !value)}
                          aria-label={showAdminRegistrationCode ? 'Hide invitation code' : 'Show invitation code'}
                          aria-pressed={showAdminRegistrationCode}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                          {showAdminRegistrationCode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  </>
                )}
                {selectedRole === 'teacher' && (
                  <div>
                    <label className="text-xs font-semibold text-slate-300 mb-1 block">Teacher ID *</label>
                    <input value={teacherId} onChange={e => setTeacherId(e.target.value)} placeholder="e.g. TCH-INST-001" required
                      className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white font-mono focus:outline-none focus:border-[#00a896]" />
                  </div>
                )}
                {selectedRole === 'student' && (
                  <div>
                    <label className="text-xs font-semibold text-slate-300 mb-1 block">
                      {institutionType === 'school' ? 'Roll No *' : institutionType === 'pu_college' ? 'Roll No *' : 'USN *'}
                    </label>
                    <input value={usn} onChange={e => setUsn(e.target.value)} required
                      placeholder={institutionType === 'school' ? 'e.g. SCH-10-001' : institutionType === 'pu_college' ? 'e.g. PUC-1PUC-S-001' : 'e.g. 1MS22CS001'}
                      className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white font-mono focus:outline-none focus:border-[#00a896]" />
                  </div>
                )}
              </>
            )}

            {/* Email */}
            {mode === 'register' && (
              <div>
                <label className="text-xs font-semibold text-slate-300 mb-1 block">Email *</label>
                <div className="flex gap-2">
                  <input type="email" value={email} onChange={e => {
                    setEmail(e.target.value);
                    resetRegistrationVerification();
                  }} required placeholder="your@email.com"
                    className="min-w-0 flex-1 bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]" />
                  {!testingMode && (
                    <button type="button" onClick={handleRequestRegistrationOtp}
                      disabled={registrationOtpLoading || !email.trim() || Boolean(registrationVerificationToken)}
                      className="shrink-0 rounded-xl border border-[#00a896]/40 bg-[#00a896]/15 px-3 py-2 text-[10px] font-bold text-[#67e8f9] disabled:opacity-50">
                      {registrationOtpLoading ? 'Sending...' : registrationVerificationToken ? 'Verified' : registrationOtpSent ? 'Resend code' : 'Verify email'}
                    </button>
                  )}
                </div>
                {testingMode ? (
                  <p className="mt-1 text-[10px] text-amber-200">Testing mode is on. Email verification is skipped.</p>
                ) : (
                  <>
                    {registrationOtpSent && !registrationVerificationToken && (
                      <div className="mt-2 flex gap-2">
                        <input type="text" inputMode="numeric" autoComplete="one-time-code" value={registrationOtp}
                          onChange={e => setRegistrationOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          maxLength={6} placeholder="6-digit email code"
                          className="min-w-0 flex-1 bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2 text-xs text-white font-mono focus:outline-none focus:border-[#00a896]" />
                        <button type="button" onClick={handleVerifyRegistrationOtp}
                          disabled={registrationOtpLoading || registrationOtp.length !== 6}
                          className="shrink-0 rounded-xl border border-[#133966] bg-[#071b34] px-3 py-2 text-[10px] font-bold text-white disabled:opacity-50">
                          {registrationOtpLoading ? 'Checking...' : 'Confirm'}
                        </button>
                      </div>
                    )}
                    {registrationEmailNotice && <p className="mt-1 text-[10px] text-emerald-300">{registrationEmailNotice}</p>}
                    {registrationEmailError && <p role="alert" className="mt-1 text-[10px] text-rose-300">{registrationEmailError}</p>}
                  </>
                )}
              </div>
            )}

            {/* Password */}
            <div>
              <label className="text-xs font-semibold text-slate-300 mb-1 block">Password *</label>
              <div className="relative">
                <input type={showPassword ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); if (sessionConflict) setSessionConflict(false); }} required placeholder="••••••••"
                  className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 pr-10 text-xs text-white focus:outline-none focus:border-[#00a896]" />
                <button type="button" onClick={() => setShowPassword(value => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {mode === 'login' && (
                <button type="button" onClick={() => {
                  setForgotRole(selectedRole);
                  setForgotIdentifier(identifier.trim());
                  setForgotEmail('');
                  setForgotOtp('');
                  setForgotError('');
                  setForgotSuccess('');
                  setForgotStep(1);
                  setShowForgotModal(true);
                }} className="text-[10px] text-[#00C49F] hover:underline mt-1">Forgot password?</button>
              )}
            </div>

            {/* Institution-specific extra fields for register */}
            {mode === 'register' && (
              <>
                {/* School student */}
                {institutionType === 'school' && selectedRole === 'student' && (
                  <>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">Standard / Class *</label>
                      <select value={standard} onChange={e => setStandard(e.target.value)}
                        className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]">
                        {SCHOOL_STANDARDS.map(s => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">Parent's Email *</label>
                      <input type="email" value={parentsEmail} onChange={e => setParentsEmail(e.target.value)} required placeholder="parent@gmail.com"
                        className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]" />
                    </div>
                  </>
                )}

                {/* PU College student/teacher */}
                {institutionType === 'pu_college' && (selectedRole === 'student' || selectedRole === 'teacher') && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">PUC Year *</label>
                      <select value={pucYear} onChange={e => setPucYear(e.target.value)}
                        className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]">
                        {PUC_YEARS.map(y => <option key={y} value={y}>{y}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">Department *</label>
                      <select value={pucDept} onChange={e => setPucDept(e.target.value)}
                        className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]">
                        {PUC_DEPTS.map(d => <option key={d} value={d}>{d}</option>)}
                      </select>
                    </div>
                  </div>
                )}

                {/* Institute / Diploma teacher and student */}
                {(institutionType === 'institute' || institutionType === 'diploma') &&
                  (selectedRole === 'teacher' || selectedRole === 'student') && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">Department / Branch *</label>
                      <select value={department} onChange={e => setDepartment(e.target.value)} required
                        className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]">
                        {(institutionType === 'diploma' ? DIPLOMA_BRANCHES : INST_BRANCHES).map(b => <option key={b} value={b}>{b}</option>)}
                      </select>
                    </div>
                    {selectedRole === 'student' && <div>
                      <label className="text-xs font-semibold text-slate-300 mb-1 block">Semester *</label>
                      <select value={semester} onChange={e => setSemester(Number(e.target.value))}
                        className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#00a896]">
                        {(institutionType === 'diploma' ? [1,2,3,4,5,6] : [1,2,3,4,5,6,7,8]).map(s => (
                          <option key={s} value={s}>Semester {s}</option>
                        ))}
                      </select>
                    </div>}
                  </div>
                )}
              </>
            )}

            <button type="submit" disabled={loading || (mode === 'register' && !testingMode && !registrationVerificationToken)}
              className="w-full py-3 rounded-2xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] font-black text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 transition-all hover:opacity-95 mt-1">
              {loading
                ? <><RefreshCw className="w-4 h-4 animate-spin" /> {mode === 'login' ? 'Signing in...' : 'Creating account...'}</>
                : <>{mode === 'login' ? 'Sign In' : 'Create Account'} <ArrowRight className="w-4 h-4" /></>}
            </button>
          </form>
        </div>
      </div>

      {/* ── Forgot Password Modal ─────────────────────────────────────────────── */}
      {showForgotModal && (
        <div className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4" onClick={() => setShowForgotModal(false)}>
          <div className="bg-[#071b34] border border-[#133966] rounded-3xl p-6 w-full max-w-sm shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-white">Reset Password</h3>
              <button onClick={() => setShowForgotModal(false)} className="p-1.5 rounded-xl text-slate-400 hover:text-white"><X className="w-4 h-4" /></button>
            </div>
            {forgotError && <div className="p-2.5 rounded-xl bg-red-500/15 border border-red-500/30 text-red-300 text-xs mb-3">{forgotError}</div>}
            {forgotSuccess && <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs mb-3">{forgotSuccess}</div>}
            {forgotStep === 1 ? (
              <form onSubmit={handleRequestForgotOtp} className="space-y-3">
                <div>
                  <label className="text-xs font-semibold text-slate-300 mb-1 block">Account Type</label>
                  <select value={forgotRole} onChange={e => setForgotRole(e.target.value)}
                    className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none">
                    <option value="student">Student</option>
                    <option value="teacher">Teacher</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300 mb-1 block">
                    {forgotRole === 'admin' ? 'Admin ID' : forgotRole === 'teacher' ? 'Teacher ID' : 'Student ID / USN / Roll No'}
                  </label>
                  <input value={forgotIdentifier} onChange={e => setForgotIdentifier(e.target.value)} required placeholder="Enter your registered account ID"
                    className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white font-mono focus:outline-none" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300 mb-1 block">Email registered to this account</label>
                  <input type="email" value={forgotEmail} onChange={e => setForgotEmail(e.target.value)} required placeholder="your@email.com"
                    className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none" />
                </div>
                <button type="submit" disabled={forgotLoading} className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] text-xs font-black disabled:opacity-50">
                  {forgotLoading ? 'Sending...' : 'Send OTP'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleResetPassword} className="space-y-3">
                <div>
                  <label className="text-xs font-semibold text-slate-300 mb-1 block">6-Digit OTP</label>
                  <input value={forgotOtp} onChange={e => setForgotOtp(e.target.value)} required placeholder="123456" maxLength={6}
                    className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 text-xs text-white font-mono focus:outline-none" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300 mb-1 block">New Password</label>
                  <div className="relative">
                    <input type={showForgotNewPassword ? 'text' : 'password'} value={forgotNewPassword} onChange={e => setForgotNewPassword(e.target.value)} required placeholder="Min 6 characters"
                      className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 pr-10 text-xs text-white focus:outline-none" />
                    <button type="button" onClick={() => setShowForgotNewPassword(value => !value)}
                      aria-label={showForgotNewPassword ? 'Hide new password' : 'Show new password'} aria-pressed={showForgotNewPassword}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                      {showForgotNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300 mb-1 block">Confirm Password</label>
                  <div className="relative">
                    <input type={showForgotConfirmPassword ? 'text' : 'password'} value={forgotConfirmPassword} onChange={e => setForgotConfirmPassword(e.target.value)} required
                      className="w-full bg-[#040d1a] border border-[#133966] rounded-xl px-3 py-2.5 pr-10 text-xs text-white focus:outline-none" />
                    <button type="button" onClick={() => setShowForgotConfirmPassword(value => !value)}
                      aria-label={showForgotConfirmPassword ? 'Hide password confirmation' : 'Show password confirmation'} aria-pressed={showForgotConfirmPassword}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                      {showForgotConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <button type="submit" disabled={forgotLoading} className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-[#040d1a] text-xs font-black disabled:opacity-50">
                  {forgotLoading ? 'Resetting...' : 'Reset Password'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
