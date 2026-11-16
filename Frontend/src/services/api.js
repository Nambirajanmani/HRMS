import axios from 'axios';

// ======================= AXIOS INSTANCE =======================
const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
    'Accept': 'application/json'
  },
  withCredentials: true
});

// ======================= REQUEST INTERCEPTOR =======================
api.interceptors.request.use(
  (config) => {
    // Use accessToken consistently
    const token = localStorage.getItem('accessToken');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    // Optional: Add unique request ID
    config.headers['X-Request-ID'] = crypto.randomUUID();

    // Debug logging for development
    if (import.meta.env.DEV) {
      console.log('Making API request:', {
        url: config.url,
        method: config.method?.toUpperCase(),
        params: config.params,
        data: config.data
      });
    }

    return config;
  },
  (error) => {
    console.error('Request error:', error);
    return Promise.reject(error);
  }
);

// ======================= RESPONSE INTERCEPTOR WITH RETRY =======================
const MAX_RETRIES = 2;
const RETRY_DELAY = 1000;

api.interceptors.response.use(
  (response) => {
    // Debug logging for development
    if (import.meta.env.DEV) {
      console.log('API response:', {
        url: response.config.url,
        status: response.status,
        data: response.data
      });
    }
    return response.data || response;
  },
  async (error) => {
    const originalConfig = error.config;

    // Debug logging for development
    if (import.meta.env.DEV) {
      console.error('API error:', {
        url: error.config?.url,
        status: error.response?.status,
        message: error.response?.data?.message || error.message,
        data: error.response?.data
      });
    }

    if (shouldRetry(error)) {
      return retryRequest(originalConfig);
    }

    // Access token expired: get a new one with the refresh token, then replay the request once
    const isAuthEndpoint = /\/auth\/(login|refresh|register)/.test(originalConfig?.url || '');
    if (error.response?.status === 401 && originalConfig && !originalConfig._refreshed && !isAuthEndpoint) {
      try {
        const accessToken = await refreshSession();
        originalConfig._refreshed = true;
        originalConfig.headers.Authorization = `Bearer ${accessToken}`;
        return api(originalConfig);
      } catch {
        // fall through: refresh failed, session is over
      }
    }

    return handleApiError(error);
  }
);

// Single-flight refresh: many requests failing at once share one refresh call
let refreshPromise = null;
function refreshSession() {
  if (!refreshPromise) {
    const refreshToken = localStorage.getItem('refreshToken');
    refreshPromise = (refreshToken
      ? axios.post(`${API_BASE_URL}/auth/refresh`, { refreshToken }, { withCredentials: true })
      : Promise.reject(new Error('No refresh token')))
      .then((res) => {
        const tokens = res.data?.data;
        localStorage.setItem('accessToken', tokens.accessToken);
        localStorage.setItem('refreshToken', tokens.refreshToken);
        return tokens.accessToken;
      })
      .finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

function shouldRetry(error) {
  // Only retry idempotent reads; retrying a POST could create duplicates
  const method = (error.config?.method || 'get').toLowerCase();
  return method === 'get' &&
         (error.code === 'ECONNABORTED' || !error.response) &&
         (!error.config.retryCount || error.config.retryCount < MAX_RETRIES);
}

async function retryRequest(config) {
  if (!config.retryCount) config.retryCount = 0;
  config.retryCount += 1;

  console.log(`Retrying request (attempt ${config.retryCount}):`, config.url);
  await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
  return api(config);
}

function handleApiError(error) {
  const { response } = error;

  if (!response) {
    return Promise.reject(new Error('Network error. Please check your connection.'));
  }

  // A failed login is a 401 too, but must not trigger the "session expired" redirect
  const isLoginRequest = /\/auth\/(login|change-password)/.test(error.config?.url || '');
  if (response.status === 401 && !isLoginRequest) {
    handleUnauthorized();
  } else if (response.status === 403) {
    console.error('Access forbidden:', response.data?.message);
  }

  return Promise.reject({
    status: response.status,
    message: response.data?.message || error.message,
    errors: response.data?.errors,
    code: response.data?.code,
    response: response
  });
}

function handleUnauthorized() {
  localStorage.removeItem('accessToken');
  localStorage.removeItem('refreshToken');
  localStorage.removeItem('user');
  const loginPath = window.location.pathname.startsWith('/user') ? '/login' : '/admin/login';
  window.location.href = `${loginPath}?redirect=${encodeURIComponent(window.location.pathname)}`;
}

// ======================= HELPER METHODS =======================
export const get = (url, config = {}) => api.get(url, config);
export const post = (url, data, config = {}) => api.post(url, data, config);
export const put = (url, data, config = {}) => api.put(url, data, config);
export const patch = (url, data, config = {}) => api.patch(url, data, config);
export const del = (url, config = {}) => api.delete(url, config);

// ======================= NAMED API GROUPS =======================

// Auth API
export const authAPI = {
  login: (credentials) => post('/auth/login', credentials),
  register: (userData) => post('/auth/register', userData),
  me: () => get('/auth/me'),
  logout: () => post('/auth/logout'),
  changePassword: (data) => post('/auth/change-password', data)
};

// Employee API
export const employeeAPI = {
  myDetails: () => get('/employees/me/personal'),
  updateMyDetails: (data) => patch('/employees/me/personal', data),
  getAll: (params) => get('/employees', { params }),
  getById: (id) => get(`/employees/${id}`),
  create: (data) => post('/employees', data),
  update: (id, data) => put(`/employees/${id}`, data),
  delete: (id) => del(`/employees/${id}`),
  approve: (id) => post(`/employees/${id}/approve`),
  revokeAccess: (id) => post(`/employees/${id}/revoke-access`),
  // lifecycle
  deactivate: (id, reason) => post(`/employees/${id}/deactivate`, { reason }),
  reactivate: (id, reason) => post(`/employees/${id}/reactivate`, { reason }),
  exit: (id, data) => post(`/employees/${id}/exit`, data),
  // salary
  saveSalary: (id, data) => put(`/employees/${id}/salary`, data),
  // documents
  getDocuments: (id) => get(`/employees/${id}/documents`),
  uploadDocument: (id, formData) => post(`/employees/${id}/documents`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 60000
  }),
  downloadDocument: (id, docId) => api.get(`/employees/${id}/documents/${docId}/download`, { responseType: 'blob' }),
  deleteDocument: (id, docId) => del(`/employees/${id}/documents/${docId}`),
  // import / export
  exportCsv: (params) => api.get('/employees/export', { params, responseType: 'blob' }),
  importRows: (rows, dryRun) => post('/employees/import', { rows, dryRun }, { timeout: 120000 })
};

// Save a Blob (from a download endpoint) as a file in the browser
export const saveBlob = (blob, fileName) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Department API - Updated with better error handling
export const departmentAPI = {
  getAll: async (params) => {
    try {
      // Clean and validate params
      const cleanParams = {};
      if (params) {
        Object.entries(params).forEach(([key, value]) => {
          if (value !== undefined && value !== null && value !== '') {
            cleanParams[key] = String(value).trim();
          }
        });
      }

      console.log('Department API - Making request with params:', cleanParams);
      const response = await get('/departments', { params: cleanParams });
      console.log('Department API - Response received:', response);
      return response;
    } catch (error) {
      console.error('Department API - Error in getAll:', error);
      throw error;
    }
  },
  getById: (id) => get(`/departments/${id}`),
  getEmployees: (id, params) => get(`/departments/${id}/employees`, { params }),
  create: (data) => post('/departments', data),
  update: (id, data) => put(`/departments/${id}`, data),
  setStatus: (id, isActive) => patch(`/departments/${id}/status`, { isActive }),
  moveEmployees: (id, data) => post(`/departments/${id}/move-employees`, data),
  // legacy helpers
  delete: (id) => del(`/departments/${id}`),
  toggleStatus: (id) => patch(`/departments/${id}/toggle-status`)
};

// Time Tracking API
export const timeAPI = {
  getHistory: (userId) => get(`/employees/time/${userId}`),
  checkIn: (userId) => post(`/employees/time/checkin/${userId}`, {}),
  checkOut: (userId) => post(`/employees/time/checkout/${userId}`, {})
};

// Attendance API
export const attendanceAPI = {
  getDaily: (params) => get('/attendance/daily', { params }),
  getMonthly: (params) => get('/attendance/monthly', { params }),
  getEmployeeMonth: (employeeId, month) => get(`/attendance/employee/${employeeId}`, { params: { month } }),
  correct: (data) => put('/attendance/correct', data),
  revert: (data) => post('/attendance/revert', data),
  resync: (from) => post('/attendance/resync', from ? { from } : {}),
  exportCsv: (params) => api.get('/attendance/export', { params, responseType: 'blob' })
};

// Leave API
export const leaveAPI = {
  getRequests: (params) => get('/leave', { params }),
  getById: (id) => get(`/leave/${id}`),
  create: (data) => post('/leave', data),
  createRequest: (data) => post('/leave', data),
  update: (id, data) => put(`/leave/${id}`, data),
  delete: (id) => del(`/leave/${id}`),
  // Employee specific
  getMyLeaveBalance: () => get('/leave-balances/my'),
  getMyLeaveHistory: () => get('/leave/my-history'),
  // Leave policies
  getPolicies: (params) => get('/leave-policies', { params }),
  createPolicy: (data) => post('/leave-policies', data),
  updatePolicy: (id, data) => put(`/leave-policies/${id}`, data),
  deletePolicy: (id) => del(`/leave-policies/${id}`),
  // Admin: decisions, calendar
  decide: (id, data) => post(`/leave/${id}/decision`, data),
  getTeam: (params) => get('/leave/team', { params }),
  cancelDecision: (id, data) => post(`/leave/${id}/cancel-decision`, data),
  cancel: (id, reason) => post(`/leave/${id}/cancel`, { reason }),
  getCalendar: (params) => get('/leave/calendar', { params }),
  // Leave balances
  getBalances: (params) => get('/leave-balances', { params }),
  allocateBalances: (year) => post('/leave-balances/allocate', { year }),
  adjustBalance: (id, delta, reason) => post(`/leave-balances/${id}/adjust`, { delta, reason })
};

// Payroll API
export const payrollAPI = {
  getRuns: (year) => get('/payroll/runs', { params: { year } }),
  getRun: (id) => get(`/payroll/runs/${id}`),
  run: (year, month) => post('/payroll/runs', { year, month }, { timeout: 120000 }),
  approve: (id) => post(`/payroll/runs/${id}/approve`),
  submit: (id) => post(`/payroll/runs/${id}/submit`),
  sendBack: (id, comment) => post(`/payroll/runs/${id}/send-back`, { comment }),
  publish: (id) => post(`/payroll/runs/${id}/publish`),
  salaryHistory: (employeeId) => get(`/employees/${employeeId}/salary/history`),
  decideSalary: (employeeId, revisionId, data) => post(`/employees/${employeeId}/salary/revisions/${revisionId}/decision`, data),
  reopen: (id, reason) => post(`/payroll/runs/${id}/reopen`, { reason }),
  markPaid: (id) => post(`/payroll/runs/${id}/mark-paid`),
  deleteDraft: (id) => del(`/payroll/runs/${id}`),
  exportCsv: (id, type) => api.get(`/payroll/runs/${id}/export`, { params: { type }, responseType: 'blob' }),
  adjustRecord: (id, data) => patch(`/payroll/records/${id}`, data),
  getPayslip: (recordId) => get(`/payroll/records/${recordId}/payslip`),
  getMyPayslips: () => get('/payroll/payslips/my'),
  saveBank: (employeeId, data) => put(`/payroll/employees/${employeeId}/bank`, data),
  getYearlyReport: (year) => get('/payroll/reports/yearly', { params: { year } })
};

// Job Posting API
export const jobPostingAPI = {
  getAll: (params) => get('/job-postings', { params }),
  getById: (id) => get(`/job-postings/${id}`),
  create: (data) => post('/job-postings', data),
  update: (id, data) => put(`/job-postings/${id}`, data),
  delete: (id) => del(`/job-postings/${id}`)
};

// Job Application API
export const jobApplicationAPI = {
  getAll: (params) => get('/job-applications', { params }),
  getById: (id) => get(`/job-applications/${id}`),
  create: (data) => post('/job-applications', data),
  update: (id, data) => put(`/job-applications/${id}`, data),
  delete: (id) => del(`/job-applications/${id}`)
};

// Interview API
export const interviewAPI = {
  getAll: (params) => get('/interviews', { params }),
  getById: (id) => get(`/interviews/${id}`),
  create: (data) => post('/interviews', data),
  update: (id, data) => put(`/interviews/${id}`, data),
  delete: (id) => del(`/interviews/${id}`)
};

// Performance Review API
export const performanceAPI = {
  getAll: (params) => get('/performance-reviews', { params }),
  getById: (id) => get(`/performance-reviews/${id}`),
  create: (data) => post('/performance-reviews', data),
  update: (id, data) => put(`/performance-reviews/${id}`, data),
  delete: (id) => del(`/performance-reviews/${id}`)
};

// Position API
export const positionAPI = {
  getAll: (params) => get('/positions', { params }),
  getById: (id) => get(`/positions/${id}`),
  create: (data) => post('/positions', data),
  update: (id, data) => put(`/positions/${id}`, data),
  setStatus: (id, isActive) => patch(`/positions/${id}/status`, { isActive }),
  delete: (id) => del(`/positions/${id}`)
};

// Training Record API
export const trainingRecordAPI = {
  getAll: (params) => get('/training-records', { params }),
  getById: (id) => get(`/training-records/${id}`),
  create: (data) => post('/training-records', data),
  update: (id, data) => put(`/training-records/${id}`, data),
  delete: (id) => del(`/training-records/${id}`)
};

// Training Program API
export const trainingProgramAPI = {
  getAll: (params) => get('/training-programs', { params }),
  getById: (id) => get(`/training-programs/${id}`),
  create: (data) => post('/training-programs', data),
  update: (id, data) => put(`/training-programs/${id}`, data),
  delete: (id) => del(`/training-programs/${id}`)
};

// Document API
export const documentAPI = {
  getAll: (params) => get('/documents', { params }),
  getById: (id) => get(`/documents/${id}`),
  upload: (formData) => post('/documents', formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }),
  update: (id, data) => put(`/documents/${id}`, data),
  delete: (id) => del(`/documents/${id}`),
  download: (id) => get(`/documents/${id}/download`, { responseType: 'blob' }),
  view: (id) => get(`/documents/${id}/view`, { responseType: 'blob' })
};

// Onboarding Task API
export const onboardingTaskAPI = {
  getAll: (params) => get('/onboarding-tasks', { params }),
  getById: (id) => get(`/onboarding-tasks/${id}`),
  create: (data) => post('/onboarding-tasks', data),
  update: (id, data) => put(`/onboarding-tasks/${id}`, data),
  delete: (id) => del(`/onboarding-tasks/${id}`)
};

// Onboarding Template API
export const onboardingTemplateAPI = {
  getAll: (params) => get('/onboarding-templates', { params }),
  getById: (id) => get(`/onboarding-templates/${id}`),
  create: (data) => post('/onboarding-templates', data),
  update: (id, data) => put(`/onboarding-templates/${id}`, data),
  delete: (id) => del(`/onboarding-templates/${id}`)
};

// Reports API
export const reportsAPI = {
  list: () => get('/reports'),
  run: (key, params) => get(`/reports/${key}`, { params }),
  exportCsv: (key, params) => api.get(`/reports/${key}/export`, { params, responseType: 'blob' })
};

// Onboarding / offboarding checklists, probation, planned exits
export const lifecycleAPI = {
  overview: () => get('/employees/lifecycle/overview'),
  get: (id) => get(`/employees/${id}/checklists`),
  startOnboarding: (id) => post(`/employees/${id}/checklists/onboarding`),
  addItem: (id, type, data) => post(`/employees/${id}/checklists/${type}/items`, data),
  updateItem: (id, itemId, data) => patch(`/employees/${id}/checklists/items/${itemId}`, data),
  deleteItem: (id, itemId) => del(`/employees/${id}/checklists/items/${itemId}`),
  startOffboarding: (id, data) => post(`/employees/${id}/offboarding`, data),
  cancelOffboarding: (id, data) => del(`/employees/${id}/offboarding`, { data }),
  confirmProbation: (id, data) => post(`/employees/${id}/probation/confirm`, data),
  extendProbation: (id, data) => post(`/employees/${id}/probation/extend`, data)
};

// Reporting structure
export const orgAPI = {
  chart: (params) => get('/employees/org-chart', { params }),
  reassign: (data) => post('/employees/reassign-manager', data),
  history: (id) => get(`/employees/${id}/manager-history`)
};

// Employee attendance correction requests (regularization)
export const attendanceRequestAPI = {
  create: (data) => post('/attendance-requests', data),
  my: () => get('/attendance-requests/my'),
  cancel: (id) => post(`/attendance-requests/${id}/cancel`),
  list: (params) => get('/attendance-requests', { params }),
  decide: (id, data) => post(`/attendance-requests/${id}/decision`, data)
};

// Recruitment (HR portal)
export const recruitmentAPI = {
  overview: () => get('/recruitment/overview'),
  jobs: (params) => get('/recruitment/jobs', { params }),
  createJob: (data) => post('/recruitment/jobs', data),
  job: (id) => get(`/recruitment/jobs/${id}`),
  updateJob: (id, data) => put(`/recruitment/jobs/${id}`, data),
  setJobStatus: (id, data) => patch(`/recruitment/jobs/${id}/status`, data),
  candidates: (jobId, params) => get(`/recruitment/jobs/${jobId}/candidates`, { params }),
  addCandidate: (jobId, formData) => post(`/recruitment/jobs/${jobId}/candidates`, formData),
  candidate: (id) => get(`/recruitment/candidates/${id}`),
  updateCandidate: (id, data) => put(`/recruitment/candidates/${id}`, data),
  uploadResume: (id, formData) => post(`/recruitment/candidates/${id}/resume`, formData),
  downloadResume: (id) => api.get(`/recruitment/candidates/${id}/resume`, { responseType: 'blob' }),
  moveStage: (id, data) => post(`/recruitment/candidates/${id}/stage`, data),
  scheduleInterview: (id, data) => post(`/recruitment/candidates/${id}/interviews`, data),
  recordInterview: (id, data) => patch(`/recruitment/interviews/${id}`, data),
  hire: (id, data) => post(`/recruitment/candidates/${id}/hire`, data)
};

// Manager portal: always limited to the caller's own team
export const teamAPI = {
  members: (params) => get('/team/members', { params }),
  member: (id) => get(`/team/members/${id}`),
  reportingLine: () => get('/team/reporting-line'),
  attendanceDaily: (params) => get('/team/attendance/daily', { params }),
  attendanceMonthly: (params) => get('/team/attendance/monthly', { params }),
  attendanceMember: (id, params) => get(`/team/attendance/members/${id}`, { params }),
  attendanceExport: (params) => api.get('/team/attendance/export', { params, responseType: 'blob' }),
  attendanceRequests: (params) => get('/team/attendance-requests', { params }),
  calendar: (params) => get('/team/calendar', { params }),
  dashboard: () => get('/team/dashboard'),
  report: (type, params) => get(`/team/reports/${type}`, { params }),
  reportExport: (type, params) => api.get(`/team/reports/${type}`, { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  delegations: () => get('/team/delegations'),
  delegateCandidates: () => get('/team/delegations/candidates'),
  createDelegation: (data) => post('/team/delegations', data),
  cancelDelegation: (id) => del(`/team/delegations/${id}`)
};

export const dashboardAPI = {
  get: () => get('/dashboard')
};

export const auditAPI = {
  list: (params) => get('/audit-logs', { params }),
  meta: () => get('/audit-logs/meta'),
  getById: (id) => get(`/audit-logs/${id}`),
  exportCsv: (params) => api.get('/audit-logs/export', { params, responseType: 'blob' })
};

export const notificationAPI = {
  list: (params) => get('/notifications', { params }),
  unreadCount: () => get('/notifications/unread-count'),
  markRead: (id) => patch(`/notifications/${id}/read`),
  markAllRead: () => post('/notifications/read-all')
};

export const searchAPI = {
  search: (q) => get('/search', { params: { q } })
};

// User API
export const userAPI = {
  getAll: (params) => get('/users', { params }),
  getById: (id) => get(`/users/${id}`),
  create: (data) => post('/users', data),
  update: (id, data) => put(`/users/${id}`, data),
  changePassword: (data) => post('/auth/change-password', data),
  // Admin: account management
  changeRole: (id, role) => patch(`/users/${id}/role`, { role }),
  resetPassword: (id) => post(`/users/${id}/reset-password`),
  lock: (id, reason) => post(`/users/${id}/lock`, { reason }),
  unlock: (id) => post(`/users/${id}/unlock`),
  disable: (id, reason) => post(`/users/${id}/disable`, { reason }),
  enable: (id) => post(`/users/${id}/enable`),
  getLoginHistory: (params) => get('/users/login-history', { params })
};

// Company settings (Admin)
export const settingsAPI = {
  get: () => get('/settings'),
  update: (values) => put('/settings', { values }),
  getPermissions: () => get('/settings/permissions')
};

// Holidays
export const holidayAPI = {
  getByYear: (year) => get('/holidays', { params: { year } }),
  create: (data) => post('/holidays', data),
  update: (id, data) => put(`/holidays/${id}`, data),
  delete: (id) => del(`/holidays/${id}`),
  copyYear: (fromYear, toYear) => post('/holidays/copy', { fromYear, toYear })
};

// ======================= DEFAULT EXPORT =======================
export default api;