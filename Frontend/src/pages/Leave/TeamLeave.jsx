import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { ExclamationTriangleIcon, CalendarDaysIcon } from '@heroicons/react/24/outline'
import { leaveAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'
import DelegationPanel from '../Team/DelegationPanel'

const fmt = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const range = (r) => (r.startDate.slice(0, 10) === r.endDate.slice(0, 10) ? fmt(r.startDate) : `${fmt(r.startDate)} – ${fmt(r.endDate)}`)
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// The context a manager needs before deciding: balance and who else is away at the same time
const Context = ({ r }) => (
  <div className="mt-2 space-y-1">
    {r.balance && (
      <p className="text-xs text-gray-600">
        Balance: <span className={r.balance.remaining < r.days ? 'text-red-700 font-medium' : 'font-medium text-gray-800'}>{r.balance.remaining}</span> of {r.balance.allocated} {r.policy.name} left
        {r.balance.remaining < r.days && ' (not enough — HR decides whether to allow it)'}
      </p>
    )}
    {r.alsoAway?.length > 0 && (
      <div className={`text-xs rounded-md px-2 py-1.5 ${r.clash ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'text-gray-600'}`}>
        {r.clash && <ExclamationTriangleIcon className="h-4 w-4 inline -mt-0.5 mr-1" aria-hidden="true" />}
        {r.clash ? 'Several people away: ' : 'Also away: '}
        {r.alsoAway.map((a) => `${a.name} (${a.from === a.to ? a.from : `${a.from} – ${a.to}`}${a.status === 'PENDING' ? ', pending' : ''})`).join('; ')}
      </div>
    )}
  </div>
)

// Managers: first approval of their team's leave; HR gives the final approval.
const TeamLeave = () => {
  const queryClient = useQueryClient()
  const { can } = useAuth()
  const [view, setView] = useState('pending')
  const [decision, setDecision] = useState(null) // { request, action, kind: 'leave'|'cancel' }
  const { data, isLoading } = useQuery(['team-leave', view], () => leaveAPI.getTeam({ view }), { keepPreviousData: true })
  const rows = data?.data?.requests || []
  const pending = data?.data?.pending || 0
  const cancellations = data?.data?.cancellations || 0

  const done = (res) => { toast.success(res?.message || 'Saved'); setDecision(null); queryClient.invalidateQueries('team-leave') }
  const fail = (err) => toast.error(err?.message || 'Could not save')
  const decide = useMutation(({ id, body }) => leaveAPI.decide(id, body), { onSuccess: done, onError: fail })
  const decideCancel = useMutation(({ id, body }) => leaveAPI.cancelDecision(id, body), { onSuccess: done, onError: fail })
  const saving = decide.isLoading || decideCancel.isLoading

  const submit = (e) => {
    e.preventDefault()
    const body = { action: decision.action, comment: new FormData(e.target).get('comment') }
    if (decision.kind === 'cancel') decideCancel.mutate({ id: decision.request.id, body })
    else decide.mutate({ id: decision.request.id, body })
  }
  const title = !decision ? '' : decision.kind === 'cancel'
    ? (decision.action === 'APPROVE' ? 'Agree to cancel' : 'Keep the leave')
    : (decision.action === 'APPROVE' ? 'Approve and send to HR' : 'Reject request')

  const tabs = [
    ['pending', `Waiting for you${pending ? ` (${pending})` : ''}`],
    ['cancellations', `Cancellation requests${cancellations ? ` (${cancellations})` : ''}`],
    ['history', 'Decided']
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Leave approvals</h1>
          <p className="mt-1 text-sm text-gray-600">Leave requests from your team. Your approval sends a request to HR for the final decision; a rejection ends it. Balances change only after HR approves.</p>
        </div>
        {can('team.view') && (
          <Link to="/team/calendar" className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 shrink-0">
            <CalendarDaysIcon className="h-4 w-4" aria-hidden="true" /> Team calendar
          </Link>
        )}
      </div>

      {can('team.delegate') && <DelegationPanel />}

      <div className="flex flex-wrap gap-2">
        {tabs.map(([k, v]) => (
          <button key={k} type="button" onClick={() => setView(k)}
            className={`px-3 py-1.5 rounded-full text-sm border ${view === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>{v}</button>
        ))}
      </div>
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : rows.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">
            {view === 'pending' ? 'Nothing waiting for you.' : view === 'cancellations' ? 'No one has asked to cancel approved leave.' : 'No decisions yet.'}
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {rows.map((r) => (
              <li key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-start gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-900">{r.employee.firstName} {r.employee.lastName}</p>
                  <p className="text-sm text-gray-700">{r.policy.name} · {range(r)} · {r.days} day{r.days === 1 ? '' : 's'}</p>
                  {view === 'cancellations'
                    ? <p className="text-sm text-gray-600">Wants to cancel: “{r.cancelRequestReason || 'no reason given'}”</p>
                    : <p className="text-sm text-gray-600">“{r.reason}”</p>}
                  {r.escalatedAt && <p className="text-xs text-amber-700 mt-1">Sent to HR after waiting too long</p>}
                  {view !== 'history' && <Context r={r} />}
                  {view === 'history' && (
                    <p className="text-xs text-gray-500 mt-1">
                      You {r.managerDecision ? r.managerDecision.toLowerCase() : 'did not decide'}{r.managerComment ? `: “${r.managerComment}”` : ''}
                      {' · '}now {r.status === 'PENDING' ? (r.stage === 'HR' ? 'with HR' : 'pending') : r.status.toLowerCase()}
                    </p>
                  )}
                </div>
                {view !== 'history' && (
                  <div className="flex gap-2 shrink-0">
                    <button type="button" onClick={() => setDecision({ request: r, action: 'APPROVE', kind: view === 'cancellations' ? 'cancel' : 'leave' })}
                      className="flex-1 sm:flex-none px-4 py-2 sm:px-3 sm:py-1.5 text-sm rounded-md bg-green-600 text-white hover:bg-green-700">
                      {view === 'cancellations' ? 'Agree to cancel' : 'Approve'}
                    </button>
                    <button type="button" onClick={() => setDecision({ request: r, action: 'REJECT', kind: view === 'cancellations' ? 'cancel' : 'leave' })}
                      className="flex-1 sm:flex-none px-4 py-2 sm:px-3 sm:py-1.5 text-sm rounded-md border border-red-300 text-red-700 hover:bg-red-50">
                      {view === 'cancellations' ? 'Keep leave' : 'Reject'}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal open={!!decision} onClose={() => setDecision(null)} title={title} size="sm">
        {decision && (
          <form className="space-y-3" onSubmit={submit}>
            <p className="text-sm text-gray-700">{decision.request.employee.firstName} {decision.request.employee.lastName} · {decision.request.policy.name} · {range(decision.request)}</p>
            {decision.kind === 'cancel' && decision.action === 'APPROVE' && <p className="text-sm text-gray-600">The leave is cancelled and the days go back to their balance.</p>}
            {decision.kind === 'leave' && decision.request.clash && decision.action === 'APPROVE' && (
              <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5">Others in the team are away at the same time. You can still approve.</p>
            )}
            <label className="block text-sm font-medium text-gray-700">
              Comment {decision.action === 'REJECT' ? <span className="text-red-600">*</span> : <span className="text-gray-400">(optional)</span>}
              <textarea name="comment" rows={3} maxLength={500} required={decision.action === 'REJECT'} minLength={decision.action === 'REJECT' ? 3 : undefined}
                placeholder="Shown to the employee" className={`${inputClass} mt-1`} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDecision(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Back</button>
              <button type="submit" disabled={saving}
                className={`px-4 py-2 text-sm rounded-md text-white disabled:opacity-50 ${decision.action === 'APPROVE' ? 'bg-green-600 hover:bg-green-700' : 'bg-red-600 hover:bg-red-700'}`}>
                {saving ? 'Saving…' : title}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}

export default TeamLeave
