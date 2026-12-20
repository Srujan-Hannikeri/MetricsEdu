import React, { useState, useEffect, lazy, Suspense } from 'react';
import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import AuthView from './components/AuthView';
import FeedbackModal from './components/FeedbackModal';

const lazyWithRetry = (importer) =>
  lazy(async () => {
    try {
      const mod = await importer();
      if (typeof window !== 'undefined') sessionStorage.removeItem('metricsedu_chunk_retried');
      return mod;
    } catch (err) {
      if (typeof window !== 'undefined' && !sessionStorage.getItem('metricsedu_chunk_retried')) {
        sessionStorage.setItem('metricsedu_chunk_retried', '1');
        window.location.reload();
        return new Promise(() => {});
      }
      throw err;
    }
  });

class DashboardErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="p-8 text-center space-y-3">
          <div className="text-sm font-semibold text-slate-200">Could not load this view.</div>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-xl bg-[#00C49F] text-[#040d1a] text-xs font-bold"
          >
            Reload Page
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const loadTeacherDashboard = () => import('./components/TeacherDashboard');
const loadStudentDashboard = () => import('./components/StudentDashboard');
const loadAdminDashboard = () => import('./components/AdminDashboard');
const loadDeveloperPortal = () => import('./components/DeveloperPortal');

const TeacherDashboard = lazyWithRetry(loadTeacherDashboard);
const StudentDashboard = lazyWithRetry(loadStudentDashboard);
const AdminDashboard = lazyWithRetry(loadAdminDashboard);
const DeveloperPortal = lazyWithRetry(loadDeveloperPortal);

export const preloadDashboard = (role) => {
  const load = { teacher: loadTeacherDashboard, student: loadStudentDashboard, admin: loadAdminDashboard }[role];
  return load ? load().catch(() => {}) : Promise.resolve();
};

import { api, getToken, removeToken, getSavedTab, saveActiveTab, clearSavedTab, getCachedUser, setCachedUser } from './services/api';

export default function App() {
  const [user, setUser] = useState(() => (getToken() ? getCachedUser() : null));
  const [loading, setLoading] = useState(() => Boolean(getToken() && !getCachedUser()));
  const [currentPath, setCurrentPath] = useState(() => window.location.pathname);
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [currentActiveTab, setCurrentActiveTab] = useState(() => getSavedTab(null, 'overview'));
  const [concurrentLogoutNotice, setConcurrentLogoutNotice] = useState(null);
  const [testingModeAvailable, setTestingModeAvailable] = useState(false);
  const [testingMode, setTestingMode] = useState(false);
  const [testingModeLoading, setTestingModeLoading] = useState(false);
  const [testingModeError, setTestingModeError] = useState('');

  // Background initialization & auth restoration
  useEffect(() => {
    checkCurrentUser();
  }, []);

  useEffect(() => {
    let active = true;
    let timer;
    const refreshTestingMode = async () => {
      try {
        const mode = await api.getTestingMode();
        if (active) {
          setTestingModeAvailable(Boolean(mode.available));
          setTestingMode(Boolean(mode.enabled));
          setTestingModeError('');
          if (!user && mode.available) timer = setTimeout(refreshTestingMode, 30000);
        }
      } catch (error) {
        if (active) {
          setTestingModeAvailable(false);
          setTestingMode(false);
          console.error('Could not load testing mode:', error.message);
        }
      }
    };

    refreshTestingMode();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [Boolean(user)]);

  // Listen for single-session invalidation / concurrent login event
  useEffect(() => {
    const handleConcurrentLogout = (e) => {
      const message = e.detail?.message || 'Your session ended because this account was signed in on another device. Sign in again to continue here.';
      removeToken();
      setUser(null);
      setConcurrentLogoutNotice(message);
    };
    window.addEventListener('metricsedu:concurrent-logout', handleConcurrentLogout);
    return () => window.removeEventListener('metricsedu:concurrent-logout', handleConcurrentLogout);
  }, []);

  // Periodic heartbeat / active session validator (detects if account logged in on another device)
  useEffect(() => {
    if (!user) return;
    let checking = false;
    const check = async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        await api.checkSession();
      } catch (err) {
        // Automatically handled by metricsedu:concurrent-logout in api.js
      } finally { checking = false; }
    };
    const interval = setInterval(check, 30000);

    let lastFocusCheck = Date.now();
    const handleFocus = async () => {
      if (Date.now() - lastFocusCheck < 30000) return;
      lastFocusCheck = Date.now();
      await check();
    };
    window.addEventListener('focus', handleFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
    };
  }, [user]);

  // Listen for tab changes from dashboard
  useEffect(() => {
    const handleTabChange = (e) => {
      if (e.detail?.tab) setCurrentActiveTab(e.detail.tab);
    };
    window.addEventListener('metricsedu:tab-changed', handleTabChange);
    return () => window.removeEventListener('metricsedu:tab-changed', handleTabChange);
  }, []);

  // Path change / popstate listener and hidden dev shortcut (Ctrl+Shift+D)
  useEffect(() => {
    const handlePopState = () => setCurrentPath(window.location.pathname);
    window.addEventListener('popstate', handlePopState);

    const handleKeyDown = (e) => {
      // Secret developer shortcut: Ctrl+Shift+D on login page or to toggle dev portal
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
        const isDev = currentPath === '/developer' || currentPath === '/dev';
        if (!user || isDev) {
          e.preventDefault();
          const next = isDev ? '/' : '/developer';
          window.history.pushState({}, '', next);
          setCurrentPath(next);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [currentPath, user]);

  const checkCurrentUser = async () => {
    const token = getToken();
    if (!token) {
      setLoading(false);
      return;
    }

    try {
      const data = await api.getMe();
      if (data.user) {
        const defaultTab = data.user.role === 'teacher' ? 'my-classes' : data.user.role === 'student' ? 'attendance' : 'overview';
        setCurrentActiveTab(getSavedTab(data.user.role, defaultTab));
        setCachedUser(data.user);
        setUser(data.user);
      } else {
        removeToken();
        setUser(null);
      }
    } catch (err) {
      console.warn('Session check failed:', err.message);
      if (err.status === 401 || err.status === 403 || !getCachedUser()) {
        removeToken();
        setUser(null);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleAuthSuccess = (authenticatedUser) => {
    const defaultTab = authenticatedUser?.role === 'teacher' ? 'my-classes' : authenticatedUser?.role === 'student' ? 'attendance' : 'overview';
    setCurrentActiveTab(getSavedTab(authenticatedUser?.role, defaultTab));
    setCachedUser(authenticatedUser);
    setUser(authenticatedUser);
  };

  const handleLogout = () => {
    api.logout();
    if (user?.role) clearSavedTab(user.role);
    if (window.location.hash.startsWith('#tab=')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
    removeToken();
    setUser(null);
  };

  const navigateTo = (path) => {
    window.history.pushState({}, '', path);
    setCurrentPath(path);
  };

  const handleTestingModeChange = async () => {
    setTestingModeLoading(true);
    setTestingModeError('');
    try {
      const mode = await api.setTestingMode(!testingMode);
      setTestingModeAvailable(Boolean(mode.available));
      setTestingMode(Boolean(mode.enabled));
    } catch (error) {
      setTestingModeError(error.message || 'Could not change testing mode.');
    } finally {
      setTestingModeLoading(false);
    }
  };

  // ─── Hidden Web Developer Team Portal Route (Accessible via /developer, /dev, or Ctrl+Shift+D) ──
  const isDevRoute = currentPath === '/developer' || currentPath === '/dev' || (typeof window !== 'undefined' && window.location.hash === '#developer');

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4">
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-cyan-500 to-teal-400 p-0.5 shadow-xl animate-pulse mb-4">
          <img src="/logo.jpg" alt="Logo" className="w-full h-full object-cover rounded-[14px]" />
        </div>
        <div className="text-sm font-extrabold text-white">MetricsEdu</div>
        <div className="text-xs text-teal-400 font-mono mt-1">One Connected Platform. One Smart Classroom.</div>
      </div>
    );
  }

  if (isDevRoute) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#020813] flex items-center justify-center text-xs text-slate-400">Loading Core Console...</div>}>
        <DeveloperPortal onExit={() => navigateTo('/')} />
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-teal-500 selection:text-slate-950">
      {testingModeAvailable && (
        <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 sm:px-6 ${
          testingMode
            ? 'border-amber-400/50 bg-amber-500/15'
            : 'border-[#133966] bg-[#030914]'
        }`}>
          <div className="min-w-0">
            <p className={`text-xs font-bold ${testingMode ? 'text-amber-200' : 'text-slate-300'}`}>
              Testing mode is {testingMode ? 'ON' : 'OFF'}
            </p>
            <p className="text-[10px] text-slate-400">
              When on, registration/profile-photo OTP and related emails are skipped, and the attendance schedule lock is bypassed.
            </p>
            {testingModeError && <p role="alert" className="text-[10px] text-rose-300">{testingModeError}</p>}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={testingMode}
            onClick={handleTestingModeChange}
            disabled={testingModeLoading}
            className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors disabled:opacity-50 ${
              testingMode
                ? 'border-amber-300 bg-amber-400 text-slate-950'
                : 'border-[#00a896]/50 bg-[#00a896]/15 text-[#67e8f9]'
            }`}
          >
            {testingModeLoading ? 'Updating…' : `Testing ${testingMode ? 'ON' : 'OFF'}`}
          </button>
        </div>
      )}

      {/* Top Navbar */}
      <Navbar
        user={user}
        onUserUpdated={(updatedUser) => {
          setCachedUser(updatedUser);
          setUser(updatedUser);
        }}
        onLogout={handleLogout}
        onOpenFeedback={() => setShowFeedbackModal(true)}
        onToggleMobileMenu={() => setIsSidebarOpen(prev => !prev)}
        isMobileMenuOpen={isSidebarOpen}
      />

      {/* Main Layout: Sidebar on Desktop & Mobile Drawer + Content on Right */}
      <div className="flex-1 flex min-w-0 relative">
        {user && (
          <Sidebar
            user={user}
            activeTab={currentActiveTab}
            onSelectTab={(tabId) => {
              setCurrentActiveTab(tabId);
              saveActiveTab(user?.role, tabId);
              window.dispatchEvent(new CustomEvent('metricsedu:navigate-tab', { detail: { tab: tabId } }));
            }}
            isOpen={isSidebarOpen}
            onClose={() => setIsSidebarOpen(false)}
            onLogout={handleLogout}
            onOpenFeedback={() => setShowFeedbackModal(true)}
          />
        )}

        {/* Main Content Body */}
        <main className="flex-1 min-w-0 overflow-y-auto">
          <DashboardErrorBoundary>
            <Suspense fallback={<div className="p-8 text-center text-xs text-slate-400">Loading dashboard...</div>}>
            {!user ? (
              <AuthView onAuthSuccess={handleAuthSuccess} testingMode={testingMode} />
            ) : user.role === 'admin' ? (
              <AdminDashboard user={user} testingMode={testingMode} />
            ) : user.role === 'teacher' ? (
              <TeacherDashboard user={user} />
            ) : user.role === 'student' ? (
              <StudentDashboard
                user={user}
                onUserUpdated={(updatedUser) => {
                  setCachedUser(updatedUser);
                  setUser(updatedUser);
                }}
              />
            ) : (
              <div className="p-8 text-center text-xs text-slate-400">
                Unrecognized role. Contact system administrator.
              </div>
            )}
          </Suspense>
          </DashboardErrorBoundary>
        </main>
      </div>

      {/* Feedback Modal */}
      <FeedbackModal
        isOpen={showFeedbackModal}
        onClose={() => setShowFeedbackModal(false)}
        user={user}
      />

      {/* Concurrent Login Security Alert Modal */}
      {concurrentLogoutNotice && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md animate-fade-in">
          <div className="w-full max-w-md bg-gradient-to-b from-[#0d1f38] to-[#071324] border border-amber-500/40 rounded-2xl p-6 shadow-2xl text-center">
            <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 shadow-inner">
              <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </div>
            <h3 className="text-lg font-bold text-white mb-2">Session Terminated</h3>
            <p className="text-xs text-amber-200/90 leading-relaxed mb-5 font-medium">
              {concurrentLogoutNotice || 'Your session ended because this account was signed in on another device. Sign in again to continue here.'}
            </p>
            <div className="bg-[#040e1e]/90 border border-slate-800 rounded-xl p-3 mb-6 text-[11px] text-slate-300 text-left space-y-1.5">
              <div className="flex items-center gap-2 text-slate-200 font-semibold">
                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400"></span>
                <span>Single-Session Security Policy</span>
              </div>
              <p className="text-slate-400 text-[10px] leading-normal">
                MetricsEdu allows one active device per account. If you did not sign in elsewhere, your previous session may have expired or been replaced. Sign in again here to continue.
              </p>
            </div>
            <button
              onClick={() => setConcurrentLogoutNotice(null)}
              className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-teal-500 to-cyan-500 hover:from-teal-400 hover:to-cyan-400 text-slate-950 font-bold text-xs uppercase tracking-wider transition-all shadow-lg shadow-teal-500/20 active:scale-95"
            >
              Continue to Login
            </button>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="w-full border-t border-[#133966] bg-[#040d1a] py-3.5 sm:py-4 px-4 sm:px-6 text-center text-xs text-slate-400 font-medium">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-2">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5 sm:gap-2 text-[11px] sm:text-xs">
            <span className="font-extrabold text-white">MetricsEdu</span>
            <span>—</span>
            <span className="italic text-cyan-200/80">"One Connected Platform. One Smart Classroom"</span>
          </div>
          <div className="text-[10px] sm:text-[11px] font-mono text-slate-400 flex flex-wrap items-center justify-center sm:justify-end gap-2 sm:gap-3">
            <button
              onClick={() => setShowFeedbackModal(true)}
              className="text-slate-400 hover:text-[#00C49F] transition-colors underline decoration-dotted"
            >
              Feedback & Bug Report
            </button>
            <span>•</span>
            <span>MERN Stack</span>
            <span>•</span>
            <span className="text-[#00C49F]">JWT Auth</span>
            <span>•</span>
            <span className="text-[#38bdf8]">JS Vision</span>
          </div>
        </div>
      </footer>

    </div>
  );
}
