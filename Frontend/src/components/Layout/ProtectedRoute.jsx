import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import LoadingSpinner from '../UI/LoadingSpinner'

/**
 * Guards a page.
 *   permission="employees.view"                 user needs this permission (from the server's list)
 *   permission={['a', 'b']}                     user needs ANY of them
 *   requiredRoles={['admin']}                   legacy role check (older pages)
 * The server enforces the same rules; this only decides what the screen shows.
 */
const ProtectedRoute = ({ children, requiredRoles = [], permission = null }) => {
  const { user, loading, hasPermission, can } = useAuth()
  const location = useLocation()

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    )
  }

  if (!user) {
    // Redirect to login page with return url
    const loginPath = location.pathname.startsWith('/user') ? '/login' : '/admin/login'
    return <Navigate to={loginPath} state={{ from: location }} replace />
  }

  const role = (user.role || '').toLowerCase()
  const home = role === 'employee' ? '/user/dashboard' : role === 'manager' ? '/team/leave' : '/dashboard'
  const needed = permission ? (Array.isArray(permission) ? permission : [permission]) : []
  const allowedByPermission = needed.length === 0 || needed.some((p) => can(p))
  const allowedByRole = requiredRoles.length === 0 || hasPermission(requiredRoles)

  if (!allowedByPermission || !allowedByRole) {
    // Send them to their own home page; if that is the page itself, show a plain message (avoids loops)
    if (location.pathname === home) {
      return <div className="p-8 text-center text-gray-600">You do not have access to this page.</div>
    }
    return <Navigate to={home} replace />
  }

  return children
}

export default ProtectedRoute
