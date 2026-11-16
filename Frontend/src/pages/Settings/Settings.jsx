import { useState } from 'react'
import { useQuery } from 'react-query'
import {
  BuildingOfficeIcon,
  ClockIcon,
  CalendarDaysIcon,
  DocumentTextIcon,
  BanknotesIcon,
  ShieldCheckIcon,
  KeyIcon,
  BriefcaseIcon, UserGroupIcon, CheckBadgeIcon } from '@heroicons/react/24/outline'
import { settingsAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import SettingsCategoryForm from './SettingsCategoryForm'
import LeaveTypesTab from './LeaveTypesTab'
import HolidaysTab from './HolidaysTab'
import PermissionsTab from './PermissionsTab'
import DesignationsTab from './DesignationsTab'

const TABS = [
  { id: 'company', name: 'Company', icon: BuildingOfficeIcon, description: 'Company details, financial year and employee ID format.' },
  { id: 'attendance', name: 'Attendance rules', icon: ClockIcon, description: 'Work hours, late cut-off, half-day rule and weekly off days.' },
  { id: 'designations', name: 'Designations', icon: BriefcaseIcon, description: 'Job titles, optionally per department, with salary bands.' },
  { id: 'leave', name: 'Leave types', icon: DocumentTextIcon, description: 'Leave types, yearly entitlement and carry-forward.' },
  { id: 'holidays', name: 'Holidays', icon: CalendarDaysIcon, description: 'Company holiday list by year.' },
  { id: 'payroll', name: 'Payroll', icon: BanknotesIcon, description: 'Pay cycle, payday and standard deductions.' },
  { id: 'employment', name: 'Employment', icon: UserGroupIcon, description: 'Probation length and notice period.' },
  { id: 'approvals', name: 'Approvals', icon: CheckBadgeIcon, description: 'Reminders and escalation for waiting requests, team clash warning and minimum leave notice.' },
  { id: 'security', name: 'Security', icon: ShieldCheckIcon, description: 'Password rules, account lockout and session length.' },
  { id: 'permissions', name: 'Roles & permissions', icon: KeyIcon, description: 'Which role can do what.' }
]

const FORM_TABS = ['company', 'attendance', 'payroll', 'employment', 'approvals', 'security']

const Settings = () => {
  const [activeTab, setActiveTab] = useState('company')
  const { can } = useAuth()
  const canEdit = can('settings.manage')

  const { data, isLoading, error } = useQuery('settings', settingsAPI.get, { staleTime: 60 * 1000 })
  const settings = data?.data
  const tab = TABS.find((t) => t.id === activeTab)

  const renderTab = () => {
    if (FORM_TABS.includes(activeTab)) {
      if (isLoading) return <div className="py-10 flex justify-center"><LoadingSpinner /></div>
      if (error) return <p className="text-sm text-red-600">{error.message || 'Could not load settings'}</p>
      return (
        <SettingsCategoryForm
          key={activeTab}
          category={activeTab}
          definitions={settings.definitions}
          values={settings.values}
          canEdit={canEdit}
        />
      )
    }
    if (activeTab === 'designations') return <DesignationsTab canEdit={can('positions.manage')} />
    if (activeTab === 'leave') return <LeaveTypesTab canEdit={can('leave.policies.manage')} />
    if (activeTab === 'holidays') return <HolidaysTab canEdit={can('holidays.manage')} />
    if (activeTab === 'permissions') return <PermissionsTab />
    return null
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
        <p className="mt-1 text-sm text-gray-600">
          Company rules used by attendance, leave and payroll. Every change is recorded in the audit log.
        </p>
      </div>

      <div className="flex flex-col lg:flex-row gap-6">
        <nav className="lg:w-60 flex lg:flex-col gap-1 overflow-x-auto" aria-label="Settings sections">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm whitespace-nowrap text-left ${
                activeTab === t.id ? 'bg-indigo-50 text-indigo-700 font-medium' : 'text-gray-700 hover:bg-gray-100'
              }`}
            >
              <t.icon className="h-5 w-5 flex-shrink-0" />
              {t.name}
            </button>
          ))}
        </nav>

        <section className="flex-1 min-w-0 bg-white rounded-lg shadow-sm border border-gray-200 p-6">
          <h2 className="text-lg font-semibold text-gray-900">{tab.name}</h2>
          <p className="mt-1 mb-6 text-sm text-gray-500">{tab.description}</p>
          {renderTab()}
        </section>
      </div>
    </div>
  )
}

export default Settings
