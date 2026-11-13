import { Fragment } from 'react'
import { useQuery } from 'react-query'
import { CheckIcon } from '@heroicons/react/24/solid'
import { settingsAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const AREA_LABELS = {
  dashboard: 'Dashboard', reports: 'Reports', audit: 'Audit log', employees: 'Employees',
  departments: 'Departments', positions: 'Designations', users: 'Users & roles', attendance: 'Attendance',
  leave: 'Leave', holidays: 'Holidays', payroll: 'Payroll', settings: 'Settings', notifications: 'Notifications'
}

// Read-only view of Backend/src/config/permissions.js
const PermissionsTab = () => {
  const { data, isLoading } = useQuery('permission-matrix', settingsAPI.getPermissions)
  if (isLoading) return <div className="py-10 flex justify-center"><LoadingSpinner /></div>

  const roles = data?.data?.roles || []
  const permissions = data?.data?.permissions || {}
  const byArea = Object.keys(permissions).reduce((acc, key) => {
    const area = key.split('.')[0]
    ;(acc[area] = acc[area] || []).push(key)
    return acc
  }, {})

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600">
        What each role is allowed to do. The server enforces this list on every request.
        HR and Manager access will be added when their portals are built.
      </p>
      <div className="overflow-x-auto border border-gray-200 rounded-md">
        <table className="min-w-full text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-4 py-2 text-left font-medium text-gray-600">Permission</th>
              {roles.map((r) => <th key={r} className="px-4 py-2 text-center font-medium text-gray-600">{r}</th>)}
            </tr>
          </thead>
          <tbody>
            {Object.entries(byArea).map(([area, keys]) => (
              <Fragment key={area}>
                <tr className="bg-gray-50/60 border-t border-gray-200">
                  <td colSpan={roles.length + 1} className="px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">
                    {AREA_LABELS[area] || area}
                  </td>
                </tr>
                {keys.map((k) => (
                  <tr key={k} className="border-t border-gray-100">
                    <td className="px-4 py-1.5 font-mono text-xs text-gray-700">{k}</td>
                    {roles.map((r) => (
                      <td key={r} className="px-4 py-1.5 text-center">
                        {permissions[k].includes(r)
                          ? <CheckIcon className="h-4 w-4 text-green-600 inline" aria-label="allowed" />
                          : <span className="text-gray-300" aria-label="not allowed">—</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default PermissionsTab
