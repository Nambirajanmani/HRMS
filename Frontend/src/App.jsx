import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import Layout from './components/Layout/Layout';
import ProtectedRoute from './components/Layout/ProtectedRoute';
import ErrorBoundary from './components/Layout/ErrorBoundary';
import LandingPage from './pages/LandingPage';
import Login from './pages/Auth/Login';
import ChangePassword from './pages/Auth/ChangePassword';
import Dashboard from './pages/Dashboard/Dashboard';
import Employees from './pages/Employees/Employees';
import EmployeeDetail from './pages/Employees/EmployeeDetail';
import CreateEmployee from './pages/Employees/CreateEmployee';
import EditEmployee from './pages/Employees/EditEmployee';
import Departments from './pages/Departments/Departments';
import DepartmentDetail from './pages/Departments/DepartmentDetail';
import Attendance from './pages/Attendance/Attendance';
import LeaveRequests from './pages/Leave/LeaveRequests';
import Payroll from './pages/Payroll/Payroll';
import Performance from './pages/Performance/Performance';
import Reports from './pages/Reports/Reports';
import Settings from './pages/Settings/Settings';
import Users from './pages/Users/Users';
import Profile from './pages/Profile/Profile';
import JobPostings from './pages/JobPostings/JobPostings';
import JobApplications from './pages/JobApplications/JobApplications';
import Interviews from './pages/Interviews/Interviews';
import TrainingPrograms from './pages/Training/TrainingPrograms';
import TrainingRecords from './pages/Training/TrainingRecords';
import Lifecycle from './pages/Lifecycle/Lifecycle';
import OrgChart from './pages/Org/OrgChart';
import TeamLeave from './pages/Leave/TeamLeave';
import Recruitment from './pages/Recruitment/Recruitment';
import MyTeam from './pages/Team/MyTeam';
import TeamAttendance from './pages/Team/TeamAttendance';
import TeamCalendar from './pages/Team/TeamCalendar';
import TeamDashboard from './pages/Team/TeamDashboard';
import TeamReports from './pages/Team/TeamReports';
import Documents from './pages/Documents/Documents';
import AuditLog from './pages/Audit/AuditLog';
import Notifications from './pages/Notifications/Notifications';
import LoadingSpinner from './components/UI/LoadingSpinner';
import UserDashboard from './pages/user/dashboard';
import EmployeeLeaveRequest from './pages/user/leaverequest';
import Time from './pages/user/time';
import EmployeePayslips from './pages/user/payslips'; // Changed to uppercase 'Time'

function App() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (!user) {
    return (
      <ErrorBoundary>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<Login portal="employee" />} />
          <Route path="/admin/login" element={<Login portal="admin" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </ErrorBoundary>
    );
  }

  // First login with a temporary password: nothing else is reachable until it's changed
  if (user.mustChangePassword) {
    return (
      <ErrorBoundary>
        <ChangePassword forced />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <Layout>
        <Routes>
          {/* Default redirect based on user role */}
          <Route 
            path="/" 
            element={
              (user?.role || '').toLowerCase() === 'employee' 
                ? <Navigate to="/user/dashboard" replace /> 
                : <Navigate to="/dashboard" replace />
            } 
          />
          
          {/* Admin Dashboard - Only for non-employee roles */}
          <Route 
            path="/dashboard" 
            element={
              <ProtectedRoute permission={'dashboard.view'}>
                <Dashboard />
              </ProtectedRoute>
            } 
          />
          
          {/* Employee Dashboard - Only for employee role */}
          <Route 
            path="/user/dashboard" 
            element={
              <ProtectedRoute requiredRoles={['employee']}>
                <UserDashboard />
              </ProtectedRoute>
            } 
          />
          
          <Route 
            path="/employees" 
            element={
              <ProtectedRoute permission={'employees.view'}>
                <Employees />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/employees/create" 
            element={
              <ProtectedRoute permission={'employees.create'}>
                <CreateEmployee />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/employees/:id" 
            element={
              <ProtectedRoute permission={['employees.view', 'employees.view.self']}>
                <EmployeeDetail />
              </ProtectedRoute>
            } 
          />
          <Route
            path="/employees/:id/edit"
            element={
              <ProtectedRoute permission={'employees.update'}>
                <EditEmployee />
              </ProtectedRoute>
            }
          />
          <Route
            path="/departments"
            element={
              <ProtectedRoute permission={'departments.view'}>
                <Departments />
              </ProtectedRoute>
            } 
          />
          <Route
            path="/departments/:id"
            element={
              <ProtectedRoute permission={'departments.view'}>
                <DepartmentDetail />
              </ProtectedRoute>
            }
          />
          <Route
            path="/user/time"
            element={ 
              <ProtectedRoute permission={'attendance.checkin.self'}>
                <Time />
              </ProtectedRoute>
            } 
          />
          
          {/* Common routes accessible to both admin and employee */}
          <Route 
            path="/attendance" 
            element={
              <ProtectedRoute permission={'attendance.view'}>
                <Attendance />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/leave" 
            element={
              <ProtectedRoute permission={'leave.view'}>
                <LeaveRequests />
              </ProtectedRoute>
            } 
          />
          
          <Route 
            path="/payroll" 
            element={
              <ProtectedRoute permission={'payroll.view'}>
                <Payroll />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/performance" 
            element={
              <ProtectedRoute requiredRoles={['admin']}>
                <Performance />
              </ProtectedRoute>
            } 
          />
          <Route
            path="/reports"
            element={
              <ProtectedRoute permission={'reports.view'}>
                <Reports />
              </ProtectedRoute>
            }
          />
          {/* The old analytics page showed sample data; reports replace it */}
          <Route
            path="/recruitment"
            element={
              <ProtectedRoute permission={'recruitment.view'}>
                <Recruitment />
              </ProtectedRoute>
            }
          />
          <Route
            path="/team"
            element={
              <ProtectedRoute permission={'team.view'}>
                <TeamDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/team/reports"
            element={
              <ProtectedRoute permission={'team.reports'}>
                <TeamReports />
              </ProtectedRoute>
            }
          />
          <Route
            path="/team/members"
            element={
              <ProtectedRoute permission={'team.view'}>
                <MyTeam />
              </ProtectedRoute>
            }
          />
          <Route
            path="/team/attendance"
            element={
              <ProtectedRoute permission={'team.view'}>
                <TeamAttendance />
              </ProtectedRoute>
            }
          />
          <Route
            path="/team/calendar"
            element={
              <ProtectedRoute permission={'team.view'}>
                <TeamCalendar />
              </ProtectedRoute>
            }
          />
          <Route
            path="/team/leave"
            element={
              <ProtectedRoute permission={'leave.approve.team'}>
                <TeamLeave />
              </ProtectedRoute>
            }
          />
          <Route
            path="/org-chart"
            element={
              <ProtectedRoute permission={'employees.view'}>
                <OrgChart />
              </ProtectedRoute>
            }
          />
          <Route path="/analytics" element={<Navigate to="/reports" replace />} />
          <Route
            path="/audit-log"
            element={
              <ProtectedRoute permission={'audit.view'}>
                <AuditLog />
              </ProtectedRoute>
            }
          />
          <Route
            path="/notifications"
            element={
              <ProtectedRoute requiredRoles={['admin', 'hr', 'manager', 'employee']}>
                <Notifications />
              </ProtectedRoute>
            }
          />
          <Route
            path="/users"
            element={
              <ProtectedRoute permission={'users.view'}>
                <Users />
              </ProtectedRoute>
            }
          />
          <Route 
            path="/settings" 
            element={
              <ProtectedRoute permission={'settings.view'}>
                <Settings />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/job-postings" 
            element={
              <ProtectedRoute requiredRoles={['admin']}>
                <JobPostings />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/job-applications" 
            element={
              <ProtectedRoute requiredRoles={['admin']}>
                <JobApplications />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/interviews" 
            element={
              <ProtectedRoute requiredRoles={['admin']}>
                <Interviews />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/training" 
            element={
              <ProtectedRoute requiredRoles={['admin']}>
                <TrainingPrograms />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/training-records" 
            element={
              <ProtectedRoute requiredRoles={['admin']}>
                <TrainingRecords />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/onboarding" 
            element={
              <ProtectedRoute permission={'employees.view'}>
                <Lifecycle />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/documents" 
            element={
              <ProtectedRoute requiredRoles={['admin']}>
                <Documents />
              </ProtectedRoute>
            } 
          />
          <Route 
            path="/user/leave" 
            element={  
              <ProtectedRoute permission={'leave.request'}>
                <EmployeeLeaveRequest />
              </ProtectedRoute>
            } 
          />
          <Route
            path="/user/payslips"
            element={
              <ProtectedRoute permission={'payroll.payslip.own'}>
                <EmployeePayslips />
              </ProtectedRoute>
            }
          />
          <Route path="/profile" element={<Profile />} />
          {['/login', '/admin/login'].map((path) => (
            <Route
              key={path}
              path={path}
              element={
                (user?.role || '').toLowerCase() === 'employee'
                  ? <Navigate to="/user/dashboard" replace />
                  : <Navigate to="/dashboard" replace />
              }
            />
          ))}
          
          {/* Catch all route - redirect based on role */}
          <Route 
            path="*" 
            element={
              (user?.role || '').toLowerCase() === 'employee' 
                ? <Navigate to="/user/dashboard" replace /> 
                : <Navigate to="/dashboard" replace />
            } 
          />
        </Routes>
      </Layout>
    </ErrorBoundary>
  );
}

export default App;