import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { PlusIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { leaveAPI, departmentAPI, employeeAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import { useDebounce } from '../../hooks/useDebounce'
import Badge from '../../components/UI/Badge'
import Modal from '../../components/UI/Modal'
import Pagination from '../../components/UI/Pagination'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import LeaveCalendarTab from './LeaveCalendarTab'
import LeaveBalancesTab from './LeaveBalancesTab'
import LeaveTypesTab from '../Settings/LeaveTypesTab'
import HolidaysTab from '../Settings/HolidaysTab'

const STATUS = {
  PENDING: ['warning', 'Pending'], APPROVED: ['success', 'Approved'],
  REJECTED: ['error', 'Rejected'], CANCELLED: ['default', 'Cancelled']
}
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const fmt = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const range = (r) => (r.startDate.slice(0, 10) === r.endDate.slice(0, 10) ? fmt(r.startDate) : `${fmt(r.startDate)} – ${fmt(r.endDate)}`)

const LeaveRequests = () => {
  const { can, user } = useAuth()
  const isAdmin = (user?.role || '').toUpperCase() === 'ADMIN'
  const canDecide = can('leave.approve')
  const canOverride = can('leave.override') // changing a decision / negative balance: Admin only
  const queryClient = useQueryClient()

  const [tab, setTab] = useState('requests')
  const [status, setStatus] = useState('STAGE:HR') // 'STAGE:<stage>' = pending at that approval step
  const [departmentId, setDepartmentId] = useState('')
  const [policyId, setPolicyId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const debouncedSearch = useDebounce(search, 300)

  const [decision, setDecision] = useState(null)   // { request, action }
  const [allowNegative, setAllowNegative] = useState(false)
  const [needsNegative, setNeedsNegative] = useState(false)
  const [cancelling, setCancelling] = useState(null)
  const [applyOpen, setApplyOpen] = useState(false)

  const { data: deptRes } = useQuery(['departments', 'leave-filter'], () => departmentAPI.getAll({ limit: 100 }), { staleTime: 300000 })
  const { data: polRes } = useQuery(['leave-policies', 'leave-filter'], () => leaveAPI.getPolicies({ limit: 100 }), { staleTime: 300000 })
  const departments = deptRes?.data?.departments || []
  const policies = polRes?.data?.policies || []

  const stageView = status.startsWith('STAGE:') ? status.slice(6) : null
  const params = { ...(stageView ? { stage: stageView } : { status }), departmentId, policyId, from, to, search: debouncedSearch.trim(), page, limit: 20 }
  const { data, isLoading, error } = useQuery(['leave', 'requests', params], () => leaveAPI.getRequests(params), { enabled: tab === 'requests', keepPreviousData: true })
  const requests = data?.data?.requests || []
  const pagination = data?.data?.pagination
  const counts = data?.data?.statusCounts || {}
  const stageCounts = data?.data?.stageCounts || {}

  const { data: empRes } = useQuery(['employees', 'leave-apply'], () => employeeAPI.getAll({ limit: 200, employmentStatus: 'WORKING' }), { enabled: applyOpen })
  const employees = empRes?.data?.employees || []

  const refresh = () => queryClient.invalidateQueries('leave')
  const decide = useMutation(({ id, payload }) => leaveAPI.decide(id, payload), {
    onSuccess: (res) => { toast.success(res?.message || 'Saved'); setDecision(null); refresh() },
    onError: (err) => {
      if (err?.code === 'INSUFFICIENT_BALANCE') setNeedsNegative(true)
      toast.error(err?.message || 'Could not save decision')
    }
  })
  const cancel = useMutation(({ id, reason }) => leaveAPI.cancel(id, reason), {
    onSuccess: () => { toast.success('Leave cancelled'); setCancelling(null); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not cancel')
  })
  const apply = useMutation((payload) => leaveAPI.create(payload), {
    onSuccess: (res) => { toast.success(res?.message || 'Leave added'); setApplyOpen(false); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not add leave')
  })

  const openDecision = (request, action) => { setDecision({ request, action }); setAllowNegative(false); setNeedsNegative(false) }
  const isOverride = decision && decision.request.status !== 'PENDING'
  const skipsManager = decision && decision.request.status === 'PENDING' && decision.request.stage === 'MANAGER'
  const commentRequired = decision && (isOverride || skipsManager || decision.action === 'REJECT')
  const filterChange = (setter) => (e) => { setter(e.target.value); setPage(1) }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Leave</h1>
          <p className="mt-1 text-sm text-gray-600">Leave days exclude weekly offs and holidays. Every decision is recorded and the employee is notified.</p>
        </div>
        {canDecide && (
          <button type="button" onClick={() => setApplyOpen(true)} className="inline-flex items-center px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">
            <PlusIcon className="h-5 w-5 mr-1" /> Add leave for an employee
          </button>
        )}
      </div>

      <div className="border-b border-gray-200">
        <nav className="flex gap-6" aria-label="Leave sections">
          {[['requests', `Requests${counts.PENDING ? ` (${counts.PENDING} pending)` : ''}`], ['calendar', 'Calendar'], ['balances', 'Balances'], ...(can('leave.policies.manage') ? [['types', 'Leave types']] : []), ...(can('holidays.manage') ? [['holidays', 'Holidays']] : [])].map(([k, v]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`py-2 text-sm border-b-2 -mb-px ${tab === k ? 'border-indigo-600 text-indigo-700 font-medium' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>
              {v}
            </button>
          ))}
        </nav>
      </div>

      {tab === 'calendar' && <LeaveCalendarTab departments={departments} />}
      {tab === 'balances' && <LeaveBalancesTab departments={departments} canManage={can('leave.balances.manage')} />}
      {tab === 'types' && <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-5"><LeaveTypesTab canEdit={can('leave.policies.manage')} /></div>}
      {tab === 'holidays' && <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-5"><HolidaysTab canEdit={can('holidays.manage')} /></div>}

      {tab === 'requests' && (
        <>
          <div className="flex flex-wrap gap-2">
            {[['STAGE:HR', 'Waiting for HR'], ['STAGE:MANAGER', 'With managers'], ...(isAdmin ? [['STAGE:ADMIN', 'Waiting for Admin']] : []), ['APPROVED', 'Approved'], ['REJECTED', 'Rejected'], ['CANCELLED', 'Cancelled'], ['', 'All']].map(([k, v]) => (
              <button key={k || 'all'} type="button" onClick={() => { setStatus(k); setPage(1) }}
                className={`px-3 py-1.5 rounded-full text-sm border ${status === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
                {v}{k.startsWith('STAGE:') ? (stageCounts[k.slice(6)] ? ` (${stageCounts[k.slice(6)]})` : '') : k && counts[k] ? ` (${counts[k]})` : ''}
              </button>
            ))}
          </div>

          <div className="flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1">
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input type="search" value={search} onChange={filterChange(setSearch)} placeholder="Search employee" aria-label="Search employee" className={`${inputClass} w-full pl-9`} />
            </div>
            <select value={departmentId} onChange={filterChange(setDepartmentId)} className={inputClass} aria-label="Department">
              <option value="">All departments</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <select value={policyId} onChange={filterChange(setPolicyId)} className={inputClass} aria-label="Leave type">
              <option value="">All leave types</option>
              {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <label className="flex items-center gap-2 text-sm text-gray-600">From <input type="date" value={from} onChange={filterChange(setFrom)} className={inputClass} /></label>
            <label className="flex items-center gap-2 text-sm text-gray-600">To <input type="date" value={to} min={from || undefined} onChange={filterChange(setTo)} className={inputClass} /></label>
          </div>

          <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
            {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div>
              : error ? <p className="py-16 text-center text-sm text-red-600">{error.message}</p>
                : requests.length === 0 ? <p className="py-16 text-center text-sm text-gray-500">No leave requests match.</p>
                  : (
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-sm">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-4 py-3 text-left font-medium text-gray-600">Employee</th>
                            <th className="px-4 py-3 text-left font-medium text-gray-600">Leave</th>
                            <th className="px-4 py-3 text-left font-medium text-gray-600">Dates</th>
                            <th className="px-4 py-3 text-right font-medium text-gray-600">Days</th>
                            <th className="px-4 py-3 text-left font-medium text-gray-600">Reason</th>
                            <th className="px-4 py-3 text-left font-medium text-gray-600">Status</th>
                            {canDecide && <th className="px-4 py-3" />}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {requests.map((r) => {
                            const [variant, label] = STATUS[r.status] || ['default', r.status]
                            return (
                              <tr key={r.id} className="align-top hover:bg-gray-50">
                                <td className="px-4 py-3">
                                  <div className="font-medium text-gray-900">{r.employee.firstName} {r.employee.lastName}</div>
                                  <div className="text-xs text-gray-500">{r.employee.employeeId}{r.employee.department?.name && ` · ${r.employee.department.name}`}</div>
                                </td>
                                <td className="px-4 py-3 text-gray-700">{r.policy.name}</td>
                                <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{range(r)}</td>
                                <td className="px-4 py-3 text-right tabular-nums">{r.days}</td>
                                <td className="px-4 py-3 text-gray-700 max-w-xs"><p className="line-clamp-2" title={r.reason}>{r.reason}</p></td>
                                <td className="px-4 py-3">
                                  <Badge variant={variant} size="sm">{label}{r.overridden ? ' (overridden)' : ''}</Badge>
                                  {r.status === 'PENDING' && (
                                    <div className="text-xs text-gray-600 mt-1">
                                      {r.stage === 'MANAGER' ? `Waiting for ${r.approver ? `${r.approver.firstName} ${r.approver.lastName}` : 'the manager'}` : r.stage === 'ADMIN' ? 'Waiting for an Admin' : 'Waiting for HR'}
                                    </div>
                                  )}
                                  {r.managerDecision && (
                                    <div className="text-xs text-gray-500 mt-0.5">Manager {r.managerDecision.toLowerCase()}{r.managerComment ? `: “${r.managerComment}”` : ''}</div>
                                  )}
                                  {r.decidedBy && <div className="text-xs text-gray-500 mt-1">by {r.decidedBy}</div>}
                                  {(r.decisionComment || r.cancellationReason) && <div className="text-xs text-gray-500 mt-0.5 max-w-[14rem]">“{r.decisionComment || r.cancellationReason}”</div>}
                                </td>
                                {canDecide && (
                                  <td className="px-4 py-3 text-right whitespace-nowrap">
                                    <div className="flex flex-col items-end gap-1">
                                      {r.status === 'PENDING' && r.stage === 'MANAGER' && !canOverride && <span className="text-xs text-gray-400">Manager decides first</span>}
                                      {r.status === 'PENDING' && r.stage === 'ADMIN' && !isAdmin && <span className="text-xs text-gray-400">An Admin decides</span>}
                                      {r.status === 'PENDING' && r.employee?.userId === user?.id && <span className="text-xs text-gray-400">Your own request</span>}
                                      {r.status === 'PENDING' && r.employee?.userId !== user?.id && (r.stage === 'HR' || !r.stage || (r.stage === 'ADMIN' && isAdmin) || (r.stage === 'MANAGER' && canOverride)) && (
                                        <div className="flex gap-2">
                                          <button type="button" onClick={() => openDecision(r, 'APPROVE')} className="px-2.5 py-1 text-xs rounded-md bg-green-600 text-white hover:bg-green-700">Approve</button>
                                          <button type="button" onClick={() => openDecision(r, 'REJECT')} className="px-2.5 py-1 text-xs rounded-md border border-red-300 text-red-700 hover:bg-red-50">Reject</button>
                                        </div>
                                      )}
                                      {r.status === 'APPROVED' && canOverride && <button type="button" onClick={() => openDecision(r, 'REJECT')} className="text-xs text-red-700 hover:text-red-900">Override: reject</button>}
                                      {r.status === 'REJECTED' && canOverride && <button type="button" onClick={() => openDecision(r, 'APPROVE')} className="text-xs text-green-700 hover:text-green-900">Override: approve</button>}
                                      {['PENDING', 'APPROVED'].includes(r.status) && <button type="button" onClick={() => setCancelling(r)} className="text-xs text-gray-500 hover:text-gray-800">Cancel</button>}
                                    </div>
                                  </td>
                                )}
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
        </>
      )}

      {/* Approve / reject / override */}
      <Modal open={!!decision} onClose={() => setDecision(null)}
        title={decision ? `${isOverride ? 'Override: ' : ''}${decision.action === 'APPROVE' ? 'Approve' : 'Reject'} leave` : ''} size="sm">
        {decision && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const comment = new FormData(e.target).get('comment')
              decide.mutate({ id: decision.request.id, payload: { action: decision.action, comment, allowNegativeBalance: allowNegative } })
            }}
            className="space-y-4"
          >
            <p className="text-sm text-gray-700">
              {decision.request.employee.firstName} {decision.request.employee.lastName} · {decision.request.policy.name} · {range(decision.request)} ({decision.request.days} day{decision.request.days === 1 ? '' : 's'})
            </p>
            {isOverride && (
              <p className="text-sm text-amber-800 bg-amber-50 rounded-md p-2">
                This request was already {decision.request.status.toLowerCase()}. {decision.action === 'REJECT' ? 'The days will be returned to the balance.' : 'The days will be deducted from the balance.'}
              </p>
            )}
            <div>
              <label htmlFor="dec-comment" className="block text-sm font-medium text-gray-700 mb-1">
                Comment {commentRequired ? <span className="text-red-600">*</span> : <span className="text-gray-400">(optional)</span>}
              </label>
              <textarea id="dec-comment" name="comment" rows={3} required={commentRequired} minLength={commentRequired ? 3 : undefined} maxLength={500}
                placeholder="Shown to the employee" className={`${inputClass} w-full`} />
            </div>
            {needsNegative && canOverride && decision.action === 'APPROVE' && (
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={allowNegative} onChange={(e) => setAllowNegative(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-gray-300 text-indigo-600" />
                Approve anyway and let the balance go negative
              </label>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDecision(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={decide.isLoading}
                className={`px-4 py-2 text-sm rounded-md text-white disabled:opacity-50 ${decision.action === 'APPROVE' ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700'}`}>
                {decide.isLoading ? 'Saving…' : decision.action === 'APPROVE' ? 'Approve' : 'Reject'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Cancel */}
      <Modal open={!!cancelling} onClose={() => setCancelling(null)} title="Cancel leave" size="sm">
        {cancelling && (
          <form onSubmit={(e) => { e.preventDefault(); cancel.mutate({ id: cancelling.id, reason: new FormData(e.target).get('reason') }) }} className="space-y-4">
            <p className="text-sm text-gray-700">
              {cancelling.employee.firstName} {cancelling.employee.lastName} · {cancelling.policy.name} · {range(cancelling)}.
              {cancelling.status === 'APPROVED' && ' The days will be returned to the balance.'}
            </p>
            <div>
              <label htmlFor="cancel-reason" className="block text-sm font-medium text-gray-700 mb-1">Reason <span className="text-red-600">*</span></label>
              <textarea id="cancel-reason" name="reason" rows={2} required minLength={3} maxLength={300} className={`${inputClass} w-full`} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelling(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Keep</button>
              <button type="submit" disabled={cancel.isLoading} className="px-4 py-2 text-sm rounded-md bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">
                {cancel.isLoading ? 'Cancelling…' : 'Cancel leave'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Add leave on behalf of an employee */}
      <Modal open={applyOpen} onClose={() => setApplyOpen(false)} title="Add leave for an employee" size="sm">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const fd = new FormData(e.target)
            apply.mutate({ employeeId: fd.get('employeeId'), policyId: fd.get('policyId'), startDate: fd.get('startDate'), endDate: fd.get('endDate'), reason: fd.get('reason') })
          }}
          className="space-y-4"
        >
          <p className="text-sm text-gray-600">The request is created as pending; approve it from the list.</p>
          <div>
            <label htmlFor="ap-emp" className="block text-sm font-medium text-gray-700 mb-1">Employee</label>
            <select id="ap-emp" name="employeeId" required className={`${inputClass} w-full`}>
              <option value="">Choose…</option>
              {employees.map((e) => <option key={e.id} value={e.id}>{e.firstName} {e.lastName} ({e.employeeId})</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="ap-pol" className="block text-sm font-medium text-gray-700 mb-1">Leave type</label>
            <select id="ap-pol" name="policyId" required className={`${inputClass} w-full`}>
              <option value="">Choose…</option>
              {policies.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ap-from" className="block text-sm font-medium text-gray-700 mb-1">From</label>
              <input id="ap-from" name="startDate" type="date" required className={`${inputClass} w-full`} />
            </div>
            <div>
              <label htmlFor="ap-to" className="block text-sm font-medium text-gray-700 mb-1">To</label>
              <input id="ap-to" name="endDate" type="date" required className={`${inputClass} w-full`} />
            </div>
          </div>
          <div>
            <label htmlFor="ap-reason" className="block text-sm font-medium text-gray-700 mb-1">Reason</label>
            <textarea id="ap-reason" name="reason" rows={2} required minLength={3} maxLength={500} className={`${inputClass} w-full`} />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setApplyOpen(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={apply.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {apply.isLoading ? 'Saving…' : 'Add leave'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}

export default LeaveRequests
