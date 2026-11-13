import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import LoadingSpinner from '../UI/LoadingSpinner'

const ProtectedRoute = ({ children, requiredRoles = [] }) => {
  const { user, loading, hasPermission } = useAuth()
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

  if (requiredRoles.length > 0 && !hasPermission(requiredRoles)) {
    // Redirect to the dashboard that matches the user's role (avoids redirect loops)
    const home = (user.role || '').toLowerCase() === 'employee' ? '/user/dashboard' : '/dashboard'
    return <Navigate to={home} replace />
  }

  return children
}

export default ProtectedRoute