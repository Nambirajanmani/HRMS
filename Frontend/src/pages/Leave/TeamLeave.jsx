import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { leaveAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'

const fmt = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const range = (r) => (r.startDate.slice(0, 10) === r.endDate.slice(0, 10) ? fmt(r.startDate) : `${fmt(r.startDate)} – ${fmt(r.endDate)}`)
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// Managers: first approval of their direct reports' leave. HR gives the final approval.
const TeamLeave = () => {
  const queryClient = useQueryClient()
  const [view, setView] = useState('pending')
  const [decision, setDecision] = useState(null) // { request, action }
  const { data, isLoading } = useQuery(['team-leave', view], () => leaveAPI.getTeam({ view }), { keepPreviousData: true })
  const rows = data?.data?.requests || []
  const pending = data?.data?.pending || 0

  const decide = useMutation(({ id, body }) => leaveAPI.decide(id, body), {
    onSuccess: (res) => { toast.success(res?.message || 'Saved'); setDecision(null); queryClient.invalidateQueries('team-leave') },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Team leave</h1>
        <p className="mt-1 text-sm text-gray-600">Leave requests from people who report to you. Your approval sends a request to HR for the final decision; a rejection ends it.</p>
      </div>
      <div className="flex gap-2">
        {[['pending', `Waiting for you${pending ? ` (${pending})` : ''}`], ['history', 'Decided']].map(([k, v]) => (
          <button key={k} type="button" onClick={() => setView(k)}
            className={`px-3 py-1.5 rounded-full text-sm border ${view === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>{v}</button>
        ))}
      </div>
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : rows.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">{view === 'pending' ? 'Nothing waiting for you.' : 'No decisions yet.'}</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {rows.map((r) => (
              <li key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-gray-900">{r.employee.firstName} {r.employee.lastName}</p>
                  <p className="text-sm text-gray-700">{r.policy.name} · {range(r)} · {r.days} day{r.days === 1 ? '' : 's'}</p>
                  <p className="text-sm text-gray-600">“{r.reason}”</p>
                  {view === 'history' && (
                    <p className="text-xs text-gray-500 mt-1">
                      You {r.managerDecision ? r.managerDecision.toLowerCase() : 'did not decide'}{r.managerComment ? `: “${r.managerComment}”` : ''}
                      {' · '}now {r.status === 'PENDING' ? (r.stage === 'HR' ? 'with HR' : 'pending') : r.status.toLowerCase()}
                    </p>
                  )}
                </div>
                {view === 'pending' && (
                  <div className="flex gap-2 shrink-0">
                    <button type="button" onClick={() => setDecision({ request: r, action: 'APPROVE' })} className="px-3 py-1.5 text-sm rounded-md bg-green-600 text-white hover:bg-green-700">Approve</button>
                    <button type="button" onClick={() => setDecision({ request: r, action: 'REJECT' })} className="px-3 py-1.5 text-sm rounded-md border border-red-300 text-red-700 hover:bg-red-50">Reject</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal open={!!decision} onClose={() => setDecision(null)} title={decision?.action === 'APPROVE' ? 'Approve and send to HR' : 'Reject request'} size="sm">
        {decision && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); decide.mutate({ id: decision.request.id, body: { action: decision.action, comment: new FormData(e.target).get('comment') } }) }}>
            <p className="text-sm text-gray-700">{decision.request.employee.firstName} {decision.request.employee.lastName} · {decision.request.policy.name} · {range(decision.request)}</p>
            <label className="block text-sm font-medium text-gray-700">
              Comment {decision.action === 'REJECT' ? <span className="text-red-600">*</span> : <span className="text-gray-400">(optional)</span>}
              <textarea name="comment" rows={3} maxLength={500} required={decision.action === 'REJECT'} minLength={decision.action === 'REJECT' ? 3 : undefined}
                placeholder="Shown to the employee" className={`${inputClass} mt-1`} />
            </label>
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
    </div>
  )
}

export default TeamLeave
