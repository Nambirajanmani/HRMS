import { Fragment, useState } from 'react'
import { Dialog, Transition } from '@headlessui/react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { 
  XMarkIcon,
  KeyIcon,
  HomeIcon,
  UsersIcon,
  BuildingOfficeIcon,
  ClockIcon,
  CalendarDaysIcon,
  CurrencyDollarIcon,
  CogIcon,
  UserIcon,
  ArrowRightOnRectangleIcon,
  ChevronDoubleLeftIcon,
  ChevronDoubleRightIcon,
  DocumentChartBarIcon,
  ClipboardDocumentCheckIcon,
  ShareIcon,
  UserGroupIcon,
  BriefcaseIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline'
import { useAuth } from '../../contexts/AuthContext'
import { loginPathForRole } from '../../utils/portals'
import { cn } from '../../utils/cn'

// Admin / HR navigation: each item shows only if the user has its permission
// (the same list the server enforces), so HR automatically gets the HR menu.
const adminNavigation = [
  { name: 'Dashboard', href: '/dashboard', icon: HomeIcon, permission: 'dashboard.view' },
  { name: 'Employees', href: '/employees', icon: UsersIcon, permission: 'employees.view' },
  { name: 'Recruitment', href: '/recruitment', icon: BriefcaseIcon, permission: 'recruitment.view' },
  { name: 'Onboarding & Exits', href: '/onboarding', icon: ClipboardDocumentCheckIcon, permission: 'employees.view' },
  { name: 'Org Chart', href: '/org-chart', icon: ShareIcon, permission: 'employees.view' },
  { name: 'Departments', href: '/departments', icon: BuildingOfficeIcon, permission: 'departments.view' },
  { name: 'Attendance', href: '/attendance', icon: ClockIcon, permission: 'attendance.view' },
  { name: 'Leave Requests', href: '/leave', icon: CalendarDaysIcon, permission: 'leave.view' },
  { name: 'Team Leave', href: '/team/leave', icon: UserGroupIcon, permission: 'leave.approve.team' },
  { name: 'Payroll', href: '/payroll', icon: CurrencyDollarIcon, permission: 'payroll.view' },
  { name: 'Reports', href: '/reports', icon: DocumentChartBarIcon, permission: 'reports.view' },
  { name: 'Users & Roles', href: '/users', icon: KeyIcon, permission: 'users.view' },
  { name: 'Audit Log', href: '/audit-log', icon: ShieldCheckIcon, permission: 'audit.view' },
  { name: 'Settings', href: '/settings', icon: CogIcon, permission: 'settings.view' },
]

// Self-service for HR / Managers / Admins who are also employees
const selfNavigation = [
  { name: 'My Attendance', href: '/user/time', icon: ClockIcon, section: 'My Work' },
  { name: 'My Leave', href: '/user/leave', icon: CalendarDaysIcon, section: 'My Work' },
  { name: 'My Payslips', href: '/user/payslips', icon: CurrencyDollarIcon, section: 'My Work' },
  { name: 'My Profile', href: '/profile', icon: UserIcon, section: 'My Work' },
]

// Manager portal: team views (always limited to the manager's own team on the server)
const managerNavigation = [
  { name: 'Team Dashboard', href: '/team', icon: HomeIcon, section: 'My Team' },
  { name: 'My Team', href: '/team/members', icon: UsersIcon, section: 'My Team' },
  { name: 'Team Attendance', href: '/team/attendance', icon: ClockIcon, section: 'My Team' },
  { name: 'Leave Approvals', href: '/team/leave', icon: CalendarDaysIcon, section: 'My Team' },
  { name: 'Team Calendar', href: '/team/calendar', icon: CalendarDaysIcon, section: 'My Team' },
  { name: 'Team Reports', href: '/team/reports', icon: DocumentChartBarIcon, section: 'My Team', permission: 'team.reports' },
]

// Employee-only navigation
const employeeNavigation = [
  { name: 'Dashboard', href: '/user/dashboard', icon: HomeIcon },
  { name: 'Attendance', href: '/user/time', icon: ClockIcon },
  { name: 'Leave Requests', href: '/user/leave', icon: CalendarDaysIcon },
  { name: 'Payslips', href: '/user/payslips', icon: CurrencyDollarIcon },
]

const Sidebar = ({ open, setOpen, collapsed, setCollapsed }) => {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, logout, can } = useAuth()

  // Get user role safely - normalize to uppercase for comparison
  const userRole = (user?.role || 'EMPLOYEE').toUpperCase()
  
  // Determine which navigation to use based on user role
  const getNavigation = () => {
    if (userRole === 'EMPLOYEE') {
      return employeeNavigation
    }
    if (userRole === 'MANAGER') return [...managerNavigation, ...(user?.employee ? selfNavigation : [])]
    const items = adminNavigation.filter((item) => !item.permission || can(item.permission))
    return user?.employee ? [...items, ...selfNavigation] : items
  }

  const currentNavigation = getNavigation()

  const handleLogout = async () => {
    try {
      const loginPath = loginPathForRole(user?.role)
      await logout()
      navigate(loginPath)
    } catch (error) {
      console.error('Logout failed:', error)
    }
  }

  const SidebarContent = () => (
    <div className="flex grow flex-col gap-y-5 overflow-y-auto bg-white px-6 pb-4">
      <div className="flex h-16 shrink-0 items-center justify-between">
        {!collapsed && (
          <div className="flex items-center">
            <div className="h-8 w-8 bg-indigo-600 rounded-lg flex items-center justify-center mr-3">
              <UsersIcon className="h-5 w-5 text-white" />
            </div>
            <h1 className="text-xl font-bold text-gray-900">
              {userRole === 'EMPLOYEE' ? 'Employee Portal' : 'HRMS Pro'}
            </h1>
          </div>
        )}
        <button 
          onClick={() => setCollapsed(!collapsed)}
          className="p-1.5 rounded-md hover:bg-gray-100 text-gray-500 hover:text-gray-700 transition-colors"
        >
          {collapsed ? (
            <ChevronDoubleRightIcon className="h-5 w-5" />
          ) : (
            <ChevronDoubleLeftIcon className="h-5 w-5" />
          )}
        </button>
      </div>
      <nav className="flex flex-1 flex-col">
        <ul role="list" className="flex flex-1 flex-col gap-y-2">
          <li>
            <ul role="list" className="space-y-1">
              {currentNavigation.map((item, i) => (
                <li key={item.name}>
                  {item.section && item.section !== currentNavigation[i - 1]?.section && !collapsed && (
                    <div className="px-2 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-400">{item.section}</div>
                  )}
                  <Link
                    to={item.href}
                    className={cn(
                      location.pathname === item.href
                        ? 'bg-indigo-50 text-indigo-600 border-r-2 border-indigo-600'
                        : 'text-gray-700 hover:text-indigo-600 hover:bg-gray-50',
                      'group flex gap-x-3 rounded-l-md p-3 text-sm leading-6 font-medium transition-all duration-200',
                      collapsed ? 'justify-center' : ''
                    )}
                    title={collapsed ? item.name : ''}
                  >
                    <item.icon
                      className={cn(
                        location.pathname === item.href ? 'text-indigo-600' : 'text-gray-400 group-hover:text-indigo-600',
                        'h-5 w-5 shrink-0'
                      )}
                      aria-hidden="true"
                    />
                    {!collapsed && (
                      <span className="truncate">{item.name}</span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </li>
          <li className="mt-auto">
            <div className="border-t border-gray-200 pt-6">
              {/* User Profile Info - Only show when not collapsed */}
              {!collapsed && (
                <div className="flex items-center gap-x-3 px-3 py-3 text-sm font-semibold leading-6 text-gray-900">
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100">
                    <UserIcon className="h-5 w-5 text-indigo-600" />
                  </div>
                  <div className="flex flex-col">
                    <span className="truncate">{user?.name || user?.email || 'User'}</span>
                    <span className="text-xs font-normal text-gray-500 capitalize">
                      {userRole}
                    </span>
                  </div>
                </div>
              )}
              
              {/* Sign Out Button */}
              <button
                onClick={handleLogout}
                className={cn(
                  'group flex gap-x-3 rounded-md p-3 text-sm font-medium leading-6 text-gray-700 hover:bg-red-50 hover:text-red-600 w-full transition-colors mt-1',
                  collapsed ? 'justify-center' : ''
                )}
                title={collapsed ? 'Sign Out' : ''}
              >
                <ArrowRightOnRectangleIcon
                  className="h-6 w-6 shrink-0 text-gray-400 group-hover:text-red-600"
                  aria-hidden="true"
                />
                {!collapsed && <span>Sign Out</span>}
              </button>
            </div>
          </li>
        </ul>
      </nav>
    </div>
  )

  return (
    <>
      {/* Mobile sidebar */}
      <Transition.Root show={open} as={Fragment}>
        <Dialog as="div" className="relative z-50 lg:hidden" onClose={setOpen}>
          <Transition.Child
            as={Fragment}
            enter="transition-opacity ease-linear duration-300"
            enterFrom="opacity-0"
            enterTo="opacity-100"
            leave="transition-opacity ease-linear duration-300"
            leaveFrom="opacity-100"
            leaveTo="opacity-0"
          >
            <div className="fixed inset-0 bg-gray-900/80" />
          </Transition.Child>

          <div className="fixed inset-0 flex">
            <Transition.Child
              as={Fragment}
              enter="transition ease-in-out duration-300 transform"
              enterFrom="-translate-x-full"
              enterTo="translate-x-0"
              leave="transition ease-in-out duration-300 transform"
              leaveFrom="translate-x-0"
              leaveTo="-translate-x-full"
            >
              <Dialog.Panel className="relative mr-16 flex w-full max-w-xs flex-1">
                <Transition.Child
                  as={Fragment}
                  enter="ease-in-out duration-300"
                  enterFrom="opacity-0"
                  enterTo="opacity-100"
                  leave="ease-in-out duration-300"
                  leaveFrom="opacity-100"
                  leaveTo="opacity-0"
                >
                  <div className="absolute left-full top-0 flex w-16 justify-center pt-5">
                    <button type="button" className="-m-2.5 p-2.5" onClick={() => setOpen(false)}>
                      <span className="sr-only">Close sidebar</span>
                      <XMarkIcon className="h-6 w-6 text-white" aria-hidden="true" />
                    </button>
                  </div>
                </Transition.Child>
                <SidebarContent />
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </Dialog>
      </Transition.Root>

      {/* Desktop sidebar - ONLY ONE SIDEBAR */}
      <div className={cn(
        "hidden lg:fixed lg:inset-y-0 lg:z-50 lg:flex lg:flex-col",
        "transition-all duration-300 ease-in-out",
        collapsed ? "lg:w-20" : "lg:w-72"
      )}>
        <div className="flex grow flex-col gap-y-5 overflow-y-auto border-r border-gray-200 bg-white shadow-sm">
          <SidebarContent />
        </div>
      </div>
    </>
  )
}

export default Sidebar