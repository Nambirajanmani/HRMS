import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { UserPlusIcon } from '@heroicons/react/24/outline'
import { teamAPI } from '../../services/api'
import Modal from '../../components/UI/Modal'

const fmt = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const todayStr = () => new Date().toLocaleDateString('en-CA')

// Who approves for me while I am away (and whose team I am covering)
const DelegationPanel = () => {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const { data } = useQuery('team-delegations', teamAPI.delegations)
  const { data: cand } = useQuery('team-delegate-candidates', teamAPI.delegateCandidates, { enabled: open, staleTime: 5 * 60 * 1000 })
  const given = data?.data?.given || []
  const received = data?.data?.received || []
  const candidates = cand?.data?.candidates || []

  const refresh = () => { queryClient.invalidateQueries('team-delegations'); queryClient.invalidateQueries('team-leave') }
  const create = useMutation((body) => teamAPI.createDelegation(body), {
    onSuccess: (res) => { toast.success(res?.message || 'Delegate set'); setOpen(false); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })
  const cancel = useMutation((id) => teamAPI.cancelDelegation(id), {
    onSuccess: (res) => { toast.success(res?.message || 'Delegation cancelled'); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not cancel')
  })

  const submit = (e) => {
    e.preventDefault()
    const f = new FormData(e.target)
    create.mutate({ delegateId: f.get('delegateId'), startDate: f.get('startDate'), endDate: f.get('endDate'), reason: f.get('reason') || undefined })
  }

  return (
    <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">Cover while you are away</h2>
          <p className="text-xs text-gray-600">Choose someone to approve your team's requests for a period. Without a delegate, requests go to HR while you are on leave.</p>
        </div>
        <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md border border-indigo-300 text-indigo-700 hover:bg-indigo-50 shrink-0">
          <UserPlusIcon className="h-4 w-4" aria-hidden="true" /> Set a delegate
        </button>
      </div>
      {given.length > 0 && (
        <ul className="divide-y divide-gray-100 text-sm">
          {given.map((d) => (
            <li key={d.id} className="py-2 flex items-center justify-between gap-2">
              <span className="text-gray-700">
                <span className="font-medium text-gray-900">{d.delegateName}</span> covers {fmt(d.startDate)} – {fmt(d.endDate)}
                {String(d.startDate).slice(0, 10) <= todayStr() && <span className="ml-2 text-xs text-green-700">active now</span>}
                {d.reason && <span className="text-gray-500"> · {d.reason}</span>}
              </span>
              <button type="button" disabled={cancel.isLoading} onClick={() => cancel.mutate(d.id)} className="text-xs text-red-700 hover:underline disabled:opacity-50">Cancel</button>
            </li>
          ))}
        </ul>
      )}
      {received.length > 0 && (
        <div className="text-xs text-indigo-800 bg-indigo-50 rounded-md px-2 py-1.5">
          You are covering for {received.map((d) => `${d.managerName} (${fmt(d.startDate)} – ${fmt(d.endDate)})`).join(', ')}. Their team's requests appear in your inbox during that time.
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="Set a delegate" size="sm">
        <form className="space-y-3" onSubmit={submit}>
          <label className="block text-sm font-medium text-gray-700">
            Who covers <span className="text-red-600">*</span>
            <select name="delegateId" required className={`${inputClass} mt-1`} defaultValue="">
              <option value="" disabled>Choose a manager, HR or Admin</option>
              {candidates.map((c) => <option key={c.id} value={c.id}>{c.name}{c.title ? ` – ${c.title}` : ''}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-medium text-gray-700">From <span className="text-red-600">*</span>
              <input type="date" name="startDate" required min={todayStr()} defaultValue={todayStr()} className={`${inputClass} mt-1`} />
            </label>
            <label className="block text-sm font-medium text-gray-700">To <span className="text-red-600">*</span>
              <input type="date" name="endDate" required min={todayStr()} className={`${inputClass} mt-1`} />
            </label>
          </div>
          <label className="block text-sm font-medium text-gray-700">Reason <span className="text-gray-400">(optional)</span>
            <input name="reason" maxLength={200} placeholder="e.g. Annual leave" className={`${inputClass} mt-1`} />
          </label>
          <p className="text-xs text-gray-500">Requests already waiting for you move to your delegate when the period starts, and come back if you cancel.</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Back</button>
            <button type="submit" disabled={create.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">{create.isLoading ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}

export default DelegationPanel
