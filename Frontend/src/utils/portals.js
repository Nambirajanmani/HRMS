// One login page per role. The server refuses a sign-in whose portal does not match
// the account's role, so these paths must stay in step with authRoutes.js.
export const LOGIN_PATHS = {
  employee: '/login',
  hr: '/hr/login',
  manager: '/manager/login',
  admin: '/admin/login',
}

export const ALL_LOGIN_PATHS = Object.values(LOGIN_PATHS)

export const loginPathForRole = (role) => LOGIN_PATHS[(role || '').toLowerCase()] || LOGIN_PATHS.employee

export const homeForRole = (role) => {
  const r = (role || '').toLowerCase()
  if (r === 'employee') return '/user/dashboard'
  if (r === 'manager') return '/team'
  return '/dashboard'
}

// Remembered across sign-out so an expired session returns to the right login page
const LAST_PORTAL_KEY = 'lastPortal'
export const rememberPortal = (role) => {
  try { localStorage.setItem(LAST_PORTAL_KEY, (role || '').toLowerCase()) } catch { /* storage unavailable */ }
}
export const lastLoginPath = () => {
  let role = null
  try { role = localStorage.getItem(LAST_PORTAL_KEY) } catch { /* storage unavailable */ }
  if (role && LOGIN_PATHS[role]) return LOGIN_PATHS[role]
  return window.location.pathname.startsWith('/user') ? LOGIN_PATHS.employee : LOGIN_PATHS.admin
}
