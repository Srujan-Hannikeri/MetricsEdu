const API_BASE = '/api';

const INACTIVITY_LIMIT_MS = 15 * 24 * 60 * 60 * 1000;
let lastActivityWrite = 0;

export const touchActivity = () => {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  if (now - lastActivityWrite < 60000) return;
  try {
    localStorage.setItem('metricsedu_last_activity', String(now));
    lastActivityWrite = now;
  } catch {}
};

export const isSessionInactiveExpired = () => {
  if (typeof window === 'undefined') return false;
  try {
    const raw = localStorage.getItem('metricsedu_last_activity');
    if (!raw) return false;
    const last = Number(raw);
    return Number.isFinite(last) && (Date.now() - last > INACTIVITY_LIMIT_MS);
  } catch {
    return false;
  }
};

export const removeToken = () => {
  localStorage.removeItem('metricsedu_token');
  localStorage.removeItem('metricsedu_cached_user');
  localStorage.removeItem('metricsedu_last_activity');
  getCache.clear();
};

export const getToken = () => {
  if (isSessionInactiveExpired()) {
    removeToken();
    return null;
  }
  return localStorage.getItem('metricsedu_token');
};

export const setToken = (token) => {
  localStorage.setItem('metricsedu_token', token);
  lastActivityWrite = 0;
  touchActivity();
};

export const getCachedUser = () => {
  if (typeof window === 'undefined') return null;
  if (isSessionInactiveExpired()) {
    removeToken();
    return null;
  }
  try {
    const raw = localStorage.getItem('metricsedu_cached_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const setCachedUser = (user) => {
  if (typeof window === 'undefined') return;
  try {
    if (user) {
      const { profileAngles, currentSessionId, lastActiveAt, ...session } = user;
      if (profileAngles) {
        session.photoAngleStatus = Object.fromEntries(['front', 'left', 'right', 'top', 'bottom']
          .map(angle => [angle, Boolean(profileAngles[angle] || (angle === 'front' && session.profileImage))]));
      }
      localStorage.setItem('metricsedu_cached_user', JSON.stringify(session));
      touchActivity();
    } else {
      localStorage.removeItem('metricsedu_cached_user');
    }
  } catch {}
};

const getCache = new Map();
const inflightGets = new Map();
let cacheGeneration = 0;
// Reference lists change less often than attendance, timetables and session state.
const getCacheTtl = endpoint => {
  const path = endpoint.split('?')[0];
  if (path === '/admin/timetables' || /^\/admin\/timetables\/teacher\/[^/]+$/.test(path)) return 5000;
  if (path === '/semesters' || path === '/admin/courses' || path === '/attendance/courses') return 15000;
  if (/^\/attendance\/course\/[^/]+\/students$/.test(path)) return 15000;
  return 0;
};

export const getSavedTab = (role, fallback) => {
  if (typeof window === 'undefined') return fallback;
  const hashMatch = window.location.hash.match(/^#tab=([^&]+)/);
  if (hashMatch?.[1]) return decodeURIComponent(hashMatch[1]);
  const storageKey = `metricsedu_tab_${role || 'user'}`;
  const stored = localStorage.getItem(storageKey) || sessionStorage.getItem(storageKey);
  return stored || fallback;
};

export const saveActiveTab = (role, tab) => {
  if (typeof window === 'undefined' || !tab) return;
  const storageKey = `metricsedu_tab_${role || 'user'}`;
  localStorage.setItem(storageKey, tab);
  sessionStorage.setItem(storageKey, tab);
  const nextHash = `#tab=${encodeURIComponent(tab)}`;
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${nextHash}`);
  }
};

export const clearSavedTab = (role) => {
  if (typeof window === 'undefined' || !role) return;
  const storageKey = `metricsedu_tab_${role}`;
  localStorage.removeItem(storageKey);
  sessionStorage.removeItem(storageKey);
};

export async function uploadBlob(file, category) {
  if (import.meta.env.VITE_USE_VERCEL_BLOB !== 'true') return null;
  try {
    const token = getToken();
    if (!token) return null;
    const { upload } = await import('@vercel/blob/client');
    const blob = await upload(`${category}/${file.name}`, file, {
      access: 'public',
      handleUploadUrl: '/api/campus/blob-upload',
      clientPayload: category,
      headers: { Authorization: `Bearer ${token}` },
      multipart: file.size > 5 * 1024 * 1024
    });
    return blob?.url || null;
  } catch (blobErr) {
    console.warn('Vercel Blob upload skipped or unavailable, falling back to direct server upload:', blobErr?.message);
    return null;
  }
}

export async function request(endpoint, options = {}) {
  const token = getToken();
  if (token) touchActivity();
  const method = (options.method || 'GET').toUpperCase();
  const isGet = method === 'GET' && !endpoint.startsWith('/auth/me') && !endpoint.startsWith('/online-class/');

  // Invalidate GET cache on any write mutation
  const realtimeOnlyWrite = /^\/online-class\/session\/[^/]+\/(signal|signals|heartbeat)(?:\?|$)/.test(endpoint);
  if (method !== 'GET' && !realtimeOnlyWrite) {
    getCache.clear();
    inflightGets.clear();
    cacheGeneration++;
  }

  const cacheKey = isGet ? `${token || 'anon'}:${endpoint}` : '';
  const ttl = isGet ? getCacheTtl(endpoint) : 0;
  const generation = cacheGeneration;
  if (isGet) {
    const cached = getCache.get(cacheKey);
    if (ttl && cached && Date.now() - cached.ts < ttl) {
      return cached.data;
    }
    if (inflightGets.has(cacheKey)) {
      return inflightGets.get(cacheKey);
    }
  }

  const headers = { ...options.headers };

  if (!headers['Authorization'] && token) headers['Authorization'] = `Bearer ${token}`;
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const execFetch = async (attempt = 0) => {
      const controller = new AbortController();
      const timeoutMs = options.timeoutMs || (
        options.body instanceof FormData ? 120000 : (method === 'GET' ? 15000 : 45000)
      );
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetch(`${API_BASE}${endpoint}`, {
          cache: 'no-store',
          ...options,
          headers,
          signal: options.signal || controller.signal
        });
      } catch (error) {
        if (error.name === 'AbortError') {
          if (isGet && attempt === 0 && !options.signal) {
            await new Promise(r => setTimeout(r, 300));
            return execFetch(1);
          }
          throw new Error(`Request timed out after ${Math.round(timeoutMs / 1000)} seconds. Please try again.`);
        }
        if (isGet && attempt === 0 && !options.signal) {
          await new Promise(r => setTimeout(r, 400));
          return execFetch(1);
        }
        throw error;
      } finally {
        clearTimeout(timeoutId);
      }
    if (isGet && attempt === 0 && [502, 503, 504].includes(response.status)) {
      await new Promise(r => setTimeout(r, 400));
      return execFetch(1);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        if (data.concurrentLogin || data.sessionExpired) {
          removeToken();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('metricsedu:concurrent-logout', {
                detail: {
                  message: data.message || 'This account was logged in from another device. Please logout from old device and login here.'
                }
              })
            );
          }
        }
      }
      const message = data.message || (response.status === 404
        ? 'API route not found. Restart the backend server to load the latest routes.'
        : `Request failed with status ${response.status}`);
      const err = new Error(message);
      err.status = response.status;
      err.concurrentLogin = !!data.concurrentLogin;
      err.sessionConflict = !!data.sessionConflict;
      err.data = data;
      throw err;
    }
    if (isGet && ttl && generation === cacheGeneration) {
      if (getCache.size >= 100) {
        const oldestKey = getCache.keys().next().value;
        if (oldestKey) getCache.delete(oldestKey);
      }
      getCache.set(cacheKey, { data, ts: Date.now() });
    }
    return data;
  };

  if (isGet) {
    const promise = execFetch().finally(() => {
      if (inflightGets.get(cacheKey) === promise) inflightGets.delete(cacheKey);
    });
    inflightGets.set(cacheKey, promise);
    return promise;
  }

  return execFetch();
}

export const api = {
  uploadBlob,
  getTestingMode: () => request('/test-mode'),
  setTestingMode: (enabled) => request('/test-mode', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  // ─── Auth ──────────────────────────────────────────────────────────────────
  requestRegistrationEmailOtp: (email, role) =>
    request('/auth/register/request-email-otp', { method: 'POST', body: JSON.stringify({ email, role }) }),
  verifyRegistrationEmailOtp: (email, role, otp) =>
    request('/auth/register/verify-email-otp', { method: 'POST', body: JSON.stringify({ email, role, otp }) }),
  register: (payload) => request('/auth/register', { method: 'POST', body: JSON.stringify(payload) }),
  login: (identifier, password, role, forceLogout = false) =>
    request('/auth/login', { method: 'POST', body: JSON.stringify({ identifier, password, role, forceLogout }) }),
  logout: () => request('/auth/logout', { method: 'POST', keepalive: true }).catch(() => {}),
  requestProfilePhotoOtp: () => request('/auth/profile-image/request-otp', { method: 'POST' }),
  verifyProfilePhotoOtp: (otp) => request('/auth/profile-image/verify-otp', { method: 'POST', body: JSON.stringify({ otp }) }),
  updateProfileImage: (formData) => request('/auth/profile-image', { method: 'PUT', body: formData }),
  forgotPassword: (role, identifier, email) =>
    request('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ role, identifier, email }) }),
  verifyResetOTP: (role, identifier, email, otp) =>
    request('/auth/verify-otp', { method: 'POST', body: JSON.stringify({ role, identifier, email, otp }) }),
  resetPassword: (role, identifier, email, otp, newPassword) =>
    request('/auth/reset-password', { method: 'POST', body: JSON.stringify({ role, identifier, email, otp, newPassword }) }),
  getMe: () => request('/auth/me', { timeoutMs: 10000 }),
  checkSession: () => request('/auth/session', { timeoutMs: 10000 }),
  getProfilePhotos: () => request('/auth/profile-photos'),

  // ─── Teacher / Attendance ──────────────────────────────────────────────────
  getTeacherCourses: () => request('/attendance/courses'),
  getCourseStudents: (courseId, division) => {
    const query = division ? `?division=${encodeURIComponent(division)}` : '';
    return request(`/attendance/course/${courseId}/students${query}`);
  },
  analyzeClassroomDeepFace: (formData, signal) => request('/attendance/deepface-analyze', { method: 'POST', body: formData, signal }),
  fingerprintClassroomPhoto: (file) => {
    const form = new FormData();
    form.append('photo', file);
    return request('/attendance/photo-fingerprint', { method: 'POST', body: form });
  },
  getAttendanceReview: (params) => request('/attendance/review?' + new URLSearchParams(
    Object.entries(params).filter(([, value]) => value != null && value !== '')
  ).toString()),
  saveAttendanceReview: (data) => request('/attendance/review', { method: 'PATCH', body: JSON.stringify(data) }),
  submitClassroomAttendance: (formData) => request('/attendance/process-photo', { method: 'POST', body: formData }),
  getAttendanceRegister: (courseId, division, month) => {
    const q = new URLSearchParams([
      division ? ['division', division] : null,
      month    ? ['month', month]       : null
    ].filter(Boolean)).toString();
    return request(`/attendance/register/${courseId}${q ? '?' + q : ''}`);
  },
  getStudentAttendanceSummary: (studentId) => request(`/attendance/student/${studentId}/summary`),
  // Admin register
  getAdminRegisterCourses: (params = {}) => {
    const q = new URLSearchParams(Object.entries(params).filter(([,v]) => v)).toString();
    return request(`/attendance/admin/register-courses${q ? '?' + q : ''}`);
  },
  getAdminAttendanceRegister: (courseId, division, month) => {
    const q = new URLSearchParams([
      division ? ['division', division] : null,
      month    ? ['month', month]       : null
    ].filter(Boolean)).toString();
    return request(`/attendance/admin/register/${courseId}${q ? '?' + q : ''}`);
  },
  learnDescriptor: (studentId, descriptors, faceCropBase64 = null, action = 'learn') => request('/student/learn-descriptor', {
    method: 'POST',
    body: JSON.stringify({
      studentId,
      action,
      // Accept single descriptor or array of descriptors
      descriptor: Array.isArray(descriptors?.[0]) ? descriptors : (descriptors ? [descriptors] : []),
      ...(faceCropBase64 ? { faceCropBase64 } : {})
    })
  }),
  getTeacherSessions: (filters = {}) => {
    const params = new URLSearchParams();
    if (filters.courseId) params.append('courseId', filters.courseId);
    if (filters.semester) params.append('semester', filters.semester);
    if (filters.division) params.append('division', filters.division);
    const query = params.toString();
    return request(`/attendance/sessions${query ? `?${query}` : ''}`);
  },
  getSessionById: (sessionId) => request(`/attendance/session/${sessionId}`),
  updateStudentRecord: (sessionId, studentId, status) =>
    request(`/attendance/session/${sessionId}/student/${studentId}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  getExportCsvUrl: (sessionId) => `${API_BASE}/attendance/session/${sessionId}/export-csv`,
  checkAttendanceWindow: (courseId, division, timeSlot) => {
    const params = new URLSearchParams();
    if (division) params.append('division', division);
    if (timeSlot) params.append('timeSlot', timeSlot);
    const query = params.toString();
    return request(`/attendance/window-check/${courseId}${query ? `?${query}` : ''}`);
  },

  // ─── Teacher timetable ─────────────────────────────────────────────────────
  getTeacherTimetable: (teacherId, includeDepartment = false) =>
    request(`/admin/timetables/teacher/${teacherId}${includeDepartment ? '?includeDepartment=true' : ''}`),
  getTeacherActiveSlot: (teacherId) => request(`/admin/timetables/teacher/${teacherId}/active-slot`),

  // ─── Student ───────────────────────────────────────────────────────────────
  getStudentDashboard: () => request('/student/dashboard'),
  registerStudentFace: (formData) => request('/student/register-face', { method: 'POST', body: formData }),
  registerStudentFaceAngles: (formData) => request('/student/register-face-angles', { method: 'POST', body: formData }),

  // ─── Admin: stats & users ─────────────────────────────────────────────────
  getAdminStats: (includePhotos = false) => request(`/admin/stats${includePhotos ? '?includePhotos=true' : ''}`),
  getUsers: (role, paramsObj = {}) => {
    const params = new URLSearchParams();
    if (role) params.append('role', role);
    if (paramsObj.semester) params.append('semester', paramsObj.semester);
    if (paramsObj.standard) params.append('standard', paramsObj.standard);
    if (paramsObj.branch)   params.append('branch', paramsObj.branch);
    if (paramsObj.division) params.append('division', paramsObj.division);
    if (paramsObj.pucYear) params.append('pucYear', paramsObj.pucYear);
    if (paramsObj.pucDept) params.append('pucDept', paramsObj.pucDept);
    if (paramsObj.page !== undefined) params.append('page', paramsObj.page);
    if (paramsObj.limit !== undefined) params.append('limit', paramsObj.limit);
    if (paramsObj.search) params.append('search', paramsObj.search);
    // Note: institutionType is now always injected server-side from admin's JWT
    return request(`/admin/users?${params.toString()}`);
  },
  toggleUserStatus: (userId) => request(`/admin/users/${userId}/toggle-status`, { method: 'PATCH' }),
  requestUserIdentityOtp: (userId, field, value) => request(`/admin/users/${userId}/identity-otp`, {
    method: 'POST', body: JSON.stringify({ field, value })
  }),
  confirmUserIdentity: (userId, challengeId, currentOtp, newOtp) => request(`/admin/users/${userId}/identity-confirm`, {
    method: 'POST', body: JSON.stringify({ challengeId, currentOtp, newOtp })
  }),

  // ─── Admin: courses ────────────────────────────────────────────────────────
  getCourses: (paramsObj = {}) => {
    const params = new URLSearchParams();
    if (paramsObj.branch) params.append('branch', paramsObj.branch);
    if (paramsObj.semester) params.append('semester', paramsObj.semester);
    if (paramsObj.institutionType) params.append('institutionType', paramsObj.institutionType);
    if (paramsObj.standard) params.append('standard', paramsObj.standard);
    if (paramsObj.pucYear) params.append('pucYear', paramsObj.pucYear);
    if (paramsObj.pucDept) params.append('pucDept', paramsObj.pucDept);
    if (paramsObj.section) params.append('section', paramsObj.section);
    return request(`/admin/courses?${params.toString()}`);
  },
  createCourse: (data) => request('/admin/courses', { method: 'POST', body: JSON.stringify(data) }),
  assignTeacherToCourse: (courseId, teacherId) =>
    request('/admin/courses/assign-teacher', { method: 'POST', body: JSON.stringify({ courseId, teacherId }) }),

  // ─── Admin: timetable ─────────────────────────────────────────────────────
  getTimetables: (division, semester, day, branch, standard, institutionType, pucYear, pucDept) => {
    const params = new URLSearchParams();
    if (division) params.append('division', division);
    if (semester) params.append('semester', semester);
    if (day) params.append('day', day);
    if (branch) params.append('branch', branch);
    if (standard) params.append('standard', standard);
    if (institutionType) params.append('institutionType', institutionType);
    if (pucYear) params.append('pucYear', pucYear);
    if (pucDept) params.append('pucDept', pucDept);
    return request(`/admin/timetables?${params.toString()}`);
  },
  createTimetableEntry: (data) => request('/admin/timetables', { method: 'POST', body: JSON.stringify(data) }),
  updateTimetableEntry: (id, data) => request(`/admin/timetables/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  swapTimetableSlots: (data) => request('/admin/timetables/swap', { method: 'POST', body: JSON.stringify(data) }),
  saveTimetableChanges: (changes) => request('/admin/timetables/save-batch', { method: 'POST', body: JSON.stringify({ changes }) }),
  deleteTimetableEntry: (id) => request(`/admin/timetables/${id}`, { method: 'DELETE' }),
  autoGenerateTimetable: (data) => request('/admin/timetables/auto-generate', { method: 'POST', body: JSON.stringify(data) }),

  // ─── Admin: division allocator ────────────────────────────────────────────
  allocateDivisions: (data) => request('/admin/divisions/allocate', { method: 'POST', body: JSON.stringify(data) }),
  getDivisionAllocationState: (scope) => request(`/admin/divisions/allocation-state?${new URLSearchParams(scope)}`),

  // ─── Faculty tracker ──────────────────────────────────────────────────────
  getFacultyTracker: () => request('/admin/faculty-tracker'),

  // ─── Semester management ──────────────────────────────────────────────────
  getInstitutionConfig: () => request('/semesters/config'),
  getTimingLayout: scope => request(`/semesters/timing-layout?${new URLSearchParams(scope)}`),
  saveTimingLayout: data => request('/semesters/timing-layout', { method: 'PUT', body: JSON.stringify(data) }),
  getBranchesMeta: () => request('/semesters/config'),
  getSemesters: (paramsObj = {}) => {
    const params = new URLSearchParams();
    if (paramsObj.branch) params.append('branch', paramsObj.branch);
    if (paramsObj.semesterNumber) params.append('semesterNumber', paramsObj.semesterNumber);
    if (paramsObj.standard) params.append('standard', paramsObj.standard);
    if (paramsObj.pucYear) params.append('pucYear', paramsObj.pucYear);
    if (paramsObj.pucDept) params.append('pucDept', paramsObj.pucDept);
    if (paramsObj.light) params.append('light', 'true');
    return request(`/semesters?${params.toString()}`);
  },
  createSemester: (data) => request('/semesters', { method: 'POST', body: JSON.stringify(data) }),
  updateSemester: (id, data) => request(`/semesters/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  lockSemester: (id) => request(`/semesters/${id}/lock`, { method: 'POST' }),
  unlockSemester: (id) => request(`/semesters/${id}/unlock`, { method: 'POST' }),
  deleteSemester: (id) => request(`/semesters/${id}`, { method: 'DELETE' }),
  addSubjectsToSemester: (id, subjects) =>
    request(`/semesters/${id}/subjects`, { method: 'POST', body: JSON.stringify({ subjects }) }),
  removeSubjectFromSemester: (id, subjectCode, division) =>
    request(`/semesters/${id}/subjects/${subjectCode}?division=${encodeURIComponent(division || '')}`, { method: 'DELETE' }),

  // ─── Academic calendar and learning posts ────────────────────────────────
  getAcademicEvents: () => request('/campus/events'),
  createAcademicEvent: (data) => request('/campus/events', { method: 'POST', body: JSON.stringify(data) }),
  updateAcademicEventDetails: (ids, details) => request('/campus/events/details', { method: 'PATCH', body: JSON.stringify({ ids, ...details }) }),
  deleteAcademicEvent: (eventId) => request(`/campus/events/${eventId}`, { method: 'DELETE' }),
  getLearningPosts: () => request('/campus/posts'),
  createLearningPost: (formData) => request('/campus/posts', { method: 'POST', body: formData }),
  deleteLearningPost: (postId) => request(`/campus/posts/${postId}`, { method: 'DELETE' }),
  submitQuiz: (postId, answers) => request(`/campus/posts/${postId}/quiz-submit`, { method: 'POST', body: JSON.stringify({ answers }) }),
  updateQuizDeadline: (postId, deadlineAt) => request(`/campus/posts/${postId}/quiz-deadline`, { method: 'PATCH', body: JSON.stringify({ deadlineAt }) }),
  getQuizResults: (postId) => request(`/campus/posts/${postId}/quiz-results`),
  submitFeedback: (payload) => request('/campus/feedback', { method: 'POST', body: JSON.stringify(payload) }),

  // ─── Developer Portal ─────────────────────────────────────────────────────
  devLogin: (accessKey) => request('/dev/auth', { method: 'POST', body: JSON.stringify({ accessKey }) }),
  getDevMetrics: (token) => request('/dev/metrics', { headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  createDevInstitution: (token, payload) => request('/dev/institutions', { method: 'POST', body: JSON.stringify(payload), headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  checkDevInstitutionCode: (token, code) => request(`/dev/institutions/code/${encodeURIComponent(code)}`, { headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  requestDevAdminEmailOtp: (token, email) => request('/dev/institutions/admin-email-otp/request', { method: 'POST', body: JSON.stringify({ email }), headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  verifyDevAdminEmailOtp: (token, email, otp) => request('/dev/institutions/admin-email-otp/verify', { method: 'POST', body: JSON.stringify({ email, otp }), headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  getDevIds: (token, params) => {
    const q = new URLSearchParams(params).toString();
    return request(`/dev/generated-ids?${q}`, { headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } });
  },
  generateDevIds: (token, payload) => request('/dev/generate-ids', { method: 'POST', body: JSON.stringify(payload), headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  getDevBugs: (token, params = {}) => {
    const cleanParams = Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
    );
    const q = new URLSearchParams(cleanParams).toString();
    return request(`/dev/bugs${q ? '?' + q : ''}`, { headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } });
  },
  updateDevBugStatus: (token, bugId, payload) => request(`/dev/bugs/${bugId}`, { method: 'PATCH', body: JSON.stringify(payload), headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  deleteDevBug: (token, bugId) => request(`/dev/bugs/${bugId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  getDevKeys: (token) => request('/dev/keys', { headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  createDevKey: (token, payload) => request('/dev/keys', { method: 'POST', body: JSON.stringify(payload), headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  toggleDevKey: (token, keyId) => request(`/dev/keys/${keyId}/toggle`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),
  deleteDevKey: (token, keyId) => request(`/dev/keys/${keyId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}`, 'x-dev-key': token } }),

  // ─── Student Marks & Analytics ────────────────────────────────────────────
  getMarksCourses: () => request('/marks/teacher-courses'),
  getMarksRoster: (paramsObj = {}) => {
    const params = new URLSearchParams();
    if (paramsObj.courseId) params.append('courseId', paramsObj.courseId);
    if (paramsObj.division) params.append('division', paramsObj.division);
    if (paramsObj.assessmentName) params.append('assessmentName', paramsObj.assessmentName);
    return request(`/marks/roster?${params.toString()}`);
  },
  batchSaveMarks: (data) => request('/marks/batch-save', { method: 'POST', body: JSON.stringify(data) }),
  getMarksOverview: (paramsObj = {}) => {
    const params = new URLSearchParams();
    if (paramsObj.courseId) params.append('courseId', paramsObj.courseId);
    if (paramsObj.division) params.append('division', paramsObj.division);
    if (paramsObj.semester) params.append('semester', paramsObj.semester);
    if (paramsObj.branch) params.append('branch', paramsObj.branch);
    if (paramsObj.standard) params.append('standard', paramsObj.standard);
    if (paramsObj.pucYear) params.append('pucYear', paramsObj.pucYear);
    if (paramsObj.pucDept) params.append('pucDept', paramsObj.pucDept);
    if (paramsObj.assessmentName) params.append('assessmentName', paramsObj.assessmentName);
    if (paramsObj.search) params.append('search', paramsObj.search);
    return request(`/marks/overview?${params.toString()}`);
  },
  getStudentMarksHistory: (studentId) => request(`/marks/student/${studentId}`),

  // ─── Online Classes & Automated 80% Attendance ─────────────────────────────
  startOnlineClass: (payload) => request('/online-class/start', { method: 'POST', body: JSON.stringify(payload) }),
  getActiveOnlineClass: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request(`/online-class/active${q ? '?' + q : ''}`);
  },
  getOnlineClassById: (sessionId) => request(`/online-class/session/${sessionId}`),
  joinOnlineClass: (sessionId) => request(`/online-class/session/${sessionId}/join`, { method: 'POST' }),
  leaveOnlineClass: (sessionId) => request(`/online-class/session/${sessionId}/leave`, { method: 'POST' }),
  pingOnlineClassHeartbeat: (sessionId, deltaSeconds = 5) =>
    request(`/online-class/session/${sessionId}/heartbeat`, { method: 'POST', body: JSON.stringify({ deltaSeconds }) }),
  sendOnlineClassSignal: (sessionId, payload) =>
    request(`/online-class/session/${sessionId}/signal`, { method: 'POST', body: JSON.stringify(payload) }),
  getOnlineClassSignals: (sessionId, since = 0, sinceSeq = 0) =>
    request(`/online-class/session/${sessionId}/signals?since=${since}&sinceSeq=${sinceSeq}`),
  sendOnlineClassMessage: (sessionId, text) =>
    request(`/online-class/session/${sessionId}/message`, { method: 'POST', body: JSON.stringify({ text }) }),
  toggleOnlineClassRaiseHand: (sessionId) =>
    request(`/online-class/session/${sessionId}/raise-hand`, { method: 'POST', body: JSON.stringify({}) }),
  lowerOnlineClassHand: (sessionId, studentId) =>
    request(`/online-class/session/${sessionId}/lower-hand`, { method: 'POST', body: JSON.stringify({ studentId }) }),
  endOnlineClass: (sessionId) =>
    request(`/online-class/session/${sessionId}/end`, { method: 'POST' }),
  getOnlineClassHistory: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request(`/online-class/history${q ? '?' + q : ''}`);
  }
};
