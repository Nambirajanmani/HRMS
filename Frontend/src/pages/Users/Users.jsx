import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { PlusIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { userAPI, employeeAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import { useDebounce } from '../../hooks/useDebounce'
import Badge from '../../components/UI/Badge'
import Modal from '../../components/UI/Modal'
import Pagination from '../../components/UI/Pagination'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import CredentialsDialog from '../../components/UI/CredentialsDialog'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import LoginHistoryTab, { REASONS } from './LoginHistoryTab'

const ROLES = ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE']
const ROLE_LABEL = { ADMIN: 'Admin', HR: 'HR', MANAGER: 'Manager', EMPLOYEE: 'Employee' }
const STATUS = {
  ACTIVE: ['success', 'Active'],
  MUST_CHANGE_PASSWORD: ['info', 'Temporary password'],
  TEMP_LOCKED: ['warning', 'Locked (failed sign-ins)'],
  LOCKED: ['error', 'Locked by Admin'],
  DISABLED: ['default', 'Disabled'],
  PENDING: ['warning', 'Pending approval']
}
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const when = (d) => (d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never')

const Users = () => {
  const { user: me, can } = useAuth()
  const canManage = can('users.manage')
  const canAssignRole = can('users.assignRole')
  const queryClient = useQueryClient()

  const [tab, setTab] = useState('accounts')
  const [search, setSearch] = useState('')
  const [role, setRole] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const debouncedSearch = useDebounce(search, 300)

  const [createOpen, setCreateOpen] = useState(false)
  const [details, setDetails] = useState(null)        // account id
  const [pending, setPending] = useState(null)        // { kind, account, role? }
  const [credentials, setCredentials] = useState(null)

  const params = { page, limit: 20, search: debouncedSearch.trim(), role, status }
  const { data, isLoading, error } = useQuery(['users', params], () => userAPI.getAll(params), { keepPreviousData: true })
  const accounts = data?.data?.users || []
  const pagination = data?.data?.pagination
  const roleCounts = data?.data?.roleCounts || {}

  const { data: detailRes, isLoading: detailLoading } = useQuery(['user', details], () => userAPI.getById(details), { enabled: !!details })
  const detail = detailRes?.data?.user

  const { data: empRes } = useQuery(['employees', 'without-login'], () => employeeAPI.getAll({ limit: 200, employmentStatus: 'WORKING' }), { enabled: createOpen })
  const linkable = (empRes?.data?.employees || []).filter((e) => !e.user)

  const refresh = () => { queryClient.invalidateQueries('users'); queryClient.invalidateQueries('user'); queryClient.invalidateQueries('employees') }
  const onError = (err) => toast.error(err?.message || 'Action failed')

  const act = useMutation(async ({ kind, account, reason, role: newRole }) => {
    switch (kind) {
      case 'role': return userAPI.changeRole(account.id, newRole)
      case 'reset': return userAPI.resetPassword(account.id)
      case 'lock': return userAPI.lock(account.id, reason)
      case 'unlock': return userAPI.unlock(account.id)
      case 'disable': return userAPI.disable(account.id, reason)
      case 'enable': return userAPI.enable(account.id)
      default: throw new Error('Unknown action')
    }
  }, {
    onSuccess: (res) => {
      toast.success(res?.message || 'Done')
      if (res?.data?.credentials) setCredentials(res.data.credentials)
      setPending(null)
      refresh()
    },
    onError: (err) => { onError(err); setPending(null) }
  })

  const create = useMutation((payload) => userAPI.create(payload), {
    onSuccess: (res) => {
      setCreateOpen(false)
      if (res.data.credentials) setCredentials(res.data.credentials)
      else toast.success(res.message || 'Account created. Click Approve to let it sign in.')
      refresh()
    },
    onError
  })

  const isLocked = (a) => a.status === 'LOCKED' || a.status === 'TEMP_LOCKED'
  const isDisabled = (a) => a.status === 'DISABLED' || a.status === 'PENDING'

  const confirmCopy = {
    reset: ['Reset password?', 'A new temporary password is issued and they are signed out everywhere.', 'Reset password', false, false],
    lock: ['Lock account?', 'They are signed out and cannot sign in until an Admin unlocks the account.', 'Lock', true, true],
    unlock: ['Unlock account?', 'They will be able to sign in again with their current password.', 'Unlock', false, false],
    disable: ['Disable account?', 'They are signed out and the login is switched off. Their records are kept.', 'Disable', true, true],
    enable: ['Enable account?', 'The login is switched on with a new temporary password, which you will see next.', 'Enable', false, false],
    role: ['Change role?', null, 'Change role', false, false]
  }
  const pc = pending && confirmCopy[pending.kind]

  const actions = (a) => {
    if (!canManage) return null
    const self = a.id === me?.id
    const btn = (kind, text, cls = 'text-indigo-600 hover:text-indigo-900') => (
      <button key={kind} type="button" onClick={() => setPending({ kind, account: a })} className={`text-xs ${cls}`}>{text}</button>
    )
    return (
      <div className="flex flex-wrap justify-end gap-x-3 gap-y-1">
        <button type="button" onClick={() => setDetails(a.id)} className="text-xs text-gray-600 hover:text-gray-900">Details</button>
        {!isDisabled(a) && !self && btn('reset', 'Reset password')}
        {isLocked(a) ? btn('unlock', 'Unlock', 'text-green-700 hover:text-green-900') : (!self && !isDisabled(a) && btn('lock', 'Lock', 'text-amber-700 hover:text-amber-900'))}
        {isDisabled(a)
          ? btn('enable', a.status === 'PENDING' ? 'Approve' : 'Enable', 'text-green-700 hover:text-green-900')
          : !self && btn('disable', 'Disable', 'text-red-600 hover:text-red-800')}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Users &amp; roles</h1>
          <p className="mt-1 text-sm text-gray-600">
            {ROLES.filter((r) => roleCounts[r]).map((r) => `${roleCounts[r]} ${ROLE_LABEL[r]}`).join(' · ') || 'Login accounts'}
          </p>
        </div>
        {canManage && tab === 'accounts' && (
          <button type="button" onClick={() => setCreateOpen(true)}
            className="inline-flex items-center px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">
            <PlusIcon className="h-5 w-5 mr-1" /> Add account
          </button>
        )}
      </div>

      <div className="border-b border-gray-200">
        <nav className="flex gap-6" aria-label="Users sections">
          {[['accounts', 'Accounts'], ['history', 'Sign-in history']].map(([k, v]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`py-2 text-sm border-b-2 -mb-px ${tab === k ? 'border-indigo-600 text-indigo-700 font-medium' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>
              {v}
            </button>
          ))}
        </nav>
      </div>

      {tab === 'history' ? <LoginHistoryTab /> : (
        <>
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
              <input type="search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }}
                placeholder="Search by email, name or employee ID" aria-label="Search accounts" className={`${inputClass} w-full pl-10`} />
            </div>
            <select value={role} onChange={(e) => { setRole(e.target.value); setPage(1) }} aria-label="Role" className={inputClass}>
              <option value="">All roles</option>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
            <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} aria-label="Status" className={inputClass}>
              <option value="">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="MUST_CHANGE_PASSWORD">Temporary password</option>
              <option value="LOCKED">Locked</option>
              <option value="DISABLED">Disabled</option>
              <option value="PENDING">Pending approval</option>
            </select>
          </div>

          <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
            {isLoading ? (
              <div className="py-16 flex justify-center"><LoadingSpinner /></div>
            ) : error ? (
              <p className="py-16 text-center text-sm text-red-600">{error.message}</p>
            ) : accounts.length === 0 ? (
              <p className="py-16 text-center text-sm text-gray-500">No accounts match.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left font-medium text-gray-600">Account</th>
                      <th className="px-4 py-3 text-left font-medium text-gray-600">Role</th>
                      <th className="px-4 py-3 text-left font-medium text-gray-600">Status</th>
                      <th className="px-4 py-3 text-left font-medium text-gray-600">Last sign-in</th>
                      <th className="px-4 py-3" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {accounts.map((a) => {
                      const [variant, text] = STATUS[a.status] || ['default', a.status]
                      const self = a.id === me?.id
                      return (
                        <tr key={a.id} className="hover:bg-gray-50 align-top">
                          <td className="px-4 py-3">
                            <div className="font-medium text-gray-900">{a.email}{self && <span className="ml-2 text-xs text-gray-500">(you)</span>}</div>
                            {a.employee ? (
                              <Link to={`/employees/${a.employee.id}`} className="text-xs text-indigo-700 hover:text-indigo-900">
                                {a.employee.firstName} {a.employee.lastName} · {a.employee.employeeId}
                              </Link>
                            ) : <div className="text-xs text-gray-500">No employee record</div>}
                          </td>
                          <td className="px-4 py-3">
                            {canAssignRole && !self ? (
                              <select value={a.role} aria-label={`Role for ${a.email}`}
                                onChange={(e) => setPending({ kind: 'role', account: a, role: e.target.value })}
                                className="px-2 py-1 border border-gray-300 rounded-md text-sm">
                                {ROLES.map((r) => <option key={r} value={r} disabled={r === 'EMPLOYEE' && !a.employee}>{ROLE_LABEL[r]}</option>)}
                              </select>
                            ) : ROLE_LABEL[a.role]}
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={variant} size="sm">{text}</Badge>
                            {a.failedLoginAttempts > 0 && <div className="mt-1 text-xs text-amber-700">{a.failedLoginAttempts} failed attempt(s)</div>}
                          </td>
                          <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{when(a.lastLoginAt)}</td>
                          <td className="px-4 py-3">{actions(a)}</td>
                        </tr>
                      )
                    })}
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
          <p className="text-xs text-gray-500">
            The last Admin who can sign in cannot be demoted, locked or disabled. You cannot change your own role or lock yourself out.
            Employee logins are created on the Employees page.
          </p>
        </>
      )}

      {/* Confirm any account action */}
      <ConfirmDialog
        open={!!pending}
        onClose={() => setPending(null)}
        onConfirm={(reason) => act.mutate({ ...pending, reason })}
        title={pc?.[0]}
        message={pending?.kind === 'role'
          ? `${pending.account.email} will change from ${ROLE_LABEL[pending.account.role]} to ${ROLE_LABEL[pending.role]} and be signed out so the new access applies.`
          : pending && `${pending.account.email}: ${pc[1]}`}
        confirmLabel={pc?.[2]}
        danger={pc?.[3]}
        requireReason={pc?.[4]}
        loading={act.isLoading}
      />

      <CredentialsDialog credentials={credentials} onClose={() => setCredentials(null)} />

      {/* Create account */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Add account" size="sm">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const fd = new FormData(e.target)
            create.mutate({ email: fd.get('email'), role: fd.get('role'), employeeId: fd.get('employeeId') || undefined })
          }}
          className="space-y-4"
        >
          <p className="text-sm text-gray-600">For Admin, HR or Manager logins. Employees get their login from the Employees page.</p>
          <div>
            <label htmlFor="acc-email" className="block text-sm font-medium text-gray-700 mb-1">Email</label>
            <input id="acc-email" name="email" type="email" required className={`${inputClass} w-full`} />
          </div>
          <div>
            <label htmlFor="acc-role" className="block text-sm font-medium text-gray-700 mb-1">Role</label>
            <select id="acc-role" name="role" defaultValue="HR" className={`${inputClass} w-full`}>
              {ROLES.filter((r) => r !== 'EMPLOYEE').map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="acc-emp" className="block text-sm font-medium text-gray-700 mb-1">Link to employee (optional)</label>
            <select id="acc-emp" name="employeeId" defaultValue="" className={`${inputClass} w-full`}>
              <option value="">Not an employee</option>
              {linkable.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName} ({e.employeeId})</option>)}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={create.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {create.isLoading ? 'Creating…' : 'Create account'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Account details */}
      <Modal open={!!details} onClose={() => setDetails(null)} title="Account details" size="lg">
        {detailLoading || !detail ? <div className="py-10 flex justify-center"><LoadingSpinner /></div> : (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-3">
              <div><dt className="text-xs text-gray-500">Email</dt><dd className="text-gray-900 break-all">{detail.email}</dd></div>
              <div><dt className="text-xs text-gray-500">Role</dt><dd>{ROLE_LABEL[detail.role]}</dd></div>
              <div><dt className="text-xs text-gray-500">Status</dt><dd>{(STATUS[detail.status] || [])[1]}</dd></div>
              <div><dt className="text-xs text-gray-500">Created</dt><dd>{when(detail.createdAt)}</dd></div>
              <div><dt className="text-xs text-gray-500">Last sign-in</dt><dd>{when(detail.lastLoginAt)}</dd></div>
              <div><dt className="text-xs text-gray-500">Password last changed</dt><dd>{when(detail.passwordChangedAt)}</dd></div>
            </dl>
            <h3 className="font-semibold text-gray-900">Recent sign-ins</h3>
            {detail.loginHistory.length === 0 ? <p className="text-gray-500">No sign-in attempts recorded.</p> : (
              <ul className="divide-y divide-gray-100 border border-gray-200 rounded-md max-h-72 overflow-y-auto">
                {detail.loginHistory.map((h) => (
                  <li key={h.id} className="px-3 py-2 flex justify-between gap-3">
                    <span className="text-gray-700">{when(h.createdAt)} <span className="font-mono text-xs text-gray-500">{h.ipAddress}</span></span>
                    <span className={h.success ? 'text-green-700' : 'text-red-700'}>{h.success ? 'Signed in' : (REASONS[h.reason] || h.reason)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Modal>
    </div>
  )
}

export default Users
