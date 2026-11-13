import { useState } from 'react'
import { useQuery } from 'react-query'
import { userAPI } from '../../services/api'
import { useDebounce } from '../../hooks/useDebounce'
import Badge from '../../components/UI/Badge'
import Pagination from '../../components/UI/Pagination'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

export const REASONS = {
  INVALID_CREDENTIALS: 'Wrong email or password',
  LOCKED: 'Account locked',
  INACTIVE: 'Account disabled / not approved',
  EMPLOYEE_INACTIVE: 'Employee no longer active',
  ROLE_MISMATCH: 'Used the wrong portal'
}

const browser = (ua) => {
  if (!ua) return '—'
  const name = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /curl/i.test(ua) ? 'curl' : 'Other'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${name} on ${os}` : name
}

const LoginHistoryTab = () => {
  const [result, setResult] = useState('')
  const [email, setEmail] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const debouncedEmail = useDebounce(email, 300)

  const params = { page, limit: 50, result, email: debouncedEmail.trim(), from, to }
  const { data, isLoading } = useQuery(['login-history', params], () => userAPI.getLoginHistory(params), { keepPreviousData: true })
  const entries = data?.data?.entries || []
  const pagination = data?.data?.pagination
  const change = (setter) => (e) => { setter(e.target.value); setPage(1) }
  const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm'

  return (
    <div className="space-y-4">
      {data?.data?.failedLast24h > 0 && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
          {data.data.failedLast24h} failed sign-in attempt(s) in the last 24 hours.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <input type="search" value={email} onChange={change(setEmail)} placeholder="Filter by email" aria-label="Filter by email" className={`${inputClass} flex-1 min-w-[12rem]`} />
        <select value={result} onChange={change(setResult)} aria-label="Result" className={inputClass}>
          <option value="">All attempts</option>
          <option value="success">Successful</option>
          <option value="failed">Failed</option>
        </select>
        <label className="text-sm text-gray-600 flex items-center gap-2">From <input type="date" value={from} onChange={change(setFrom)} className={inputClass} /></label>
        <label className="text-sm text-gray-600 flex items-center gap-2">To <input type="date" value={to} min={from || undefined} onChange={change(setTo)} className={inputClass} /></label>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="py-16 flex justify-center"><LoadingSpinner /></div>
        ) : entries.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">No sign-in attempts match.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">When</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">Email</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">Result</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">IP address</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">Device</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td className="px-4 py-2 whitespace-nowrap text-gray-700">{new Date(e.createdAt).toLocaleString()}</td>
                    <td className="px-4 py-2">
                      <div className="text-gray-900">{e.email}</div>
                      {e.user?.employee && <div className="text-xs text-gray-500">{e.user.employee.firstName} {e.user.employee.lastName}</div>}
                      {!e.user && <div className="text-xs text-gray-500">No such account</div>}
                    </td>
                    <td className="px-4 py-2">
                      {e.success
                        ? <Badge variant="success" size="sm">Signed in</Badge>
                        : <Badge variant="error" size="sm">{REASONS[e.reason] || e.reason || 'Failed'}</Badge>}
                    </td>
                    <td className="px-4 py-2 font-mono text-xs text-gray-600">{e.ipAddress || '—'}</td>
                    <td className="px-4 py-2 text-gray-600" title={e.userAgent || ''}>{browser(e.userAgent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pagination && pagination.pages > 1 && (
          <div className="px-4 py-3 border-t border-gray-200">
            <Pagination currentPage={pagination.page} totalPages={pagination.pages} totalItems={pagination.total} itemsPerPage={pagination.limit} onPageChange={setPage} />
          </div>
        )}
      </div>
    </div>
  )
}

export default LoginHistoryTab
