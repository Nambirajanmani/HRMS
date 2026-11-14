import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { CheckCircleIcon, MinusCircleIcon, TrashIcon, PlusIcon } from '@heroicons/react/24/outline'
import { lifecycleAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const fmt = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—')
const todayStr = () => new Date().toISOString().slice(0, 10)
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const EXIT_TYPES = { RESIGNATION: 'Resignation', TERMINATION: 'Termination', RETIREMENT: 'Retirement', END_OF_CONTRACT: 'End of contract', OTHER: 'Other' }

const Progress = ({ percent, done, total }) => (
  <div className="flex items-center gap-3">
    <div className="flex-1 h-2 rounded bg-gray-100" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-2 rounded ${percent === 100 ? 'bg-emerald-500' : 'bg-indigo-500'}`} style={{ width: `${percent}%` }} />
    </div>
    <span className="text-xs text-gray-600 tabular-nums whitespace-nowrap">{done} of {total} done</span>
  </div>
)

// One checklist (onboarding or offboarding)
const Checklist = ({ title, type, list, employeeId, canEdit, onData }) => {
  const [naItem, setNaItem] = useState(null)
  const [adding, setAdding] = useState(false)
  const run = useMutation((fn) => fn(), {
    onSuccess: (res) => { onData(res); setNaItem(null); setAdding(false) },
    onError: (err) => toast.error(err?.message || 'Could not update the checklist')
  })
  const set = (item, body) => run.mutate(() => lifecycleAPI.updateItem(employeeId, item.id, body))

  return (
    <section className="bg-white rounded-lg border border-gray-200 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
        {list.complete && <span className="text-xs font-medium text-emerald-700">Complete</span>}
      </div>
      <Progress percent={list.percent} done={list.done} total={list.total} />
      <ul className="divide-y divide-gray-100">
        {list.items.map((item) => {
          const done = item.status === 'DONE'
          const na = item.status === 'NOT_APPLICABLE'
          return (
            <li key={item.id} className="py-3 flex items-start gap-3">
              {done ? <CheckCircleIcon className="h-5 w-5 text-emerald-600 shrink-0" aria-label="Done" />
                : na ? <MinusCircleIcon className="h-5 w-5 text-gray-400 shrink-0" aria-label="Not applicable" />
                  : <span className="h-5 w-5 rounded-full border-2 border-gray-300 shrink-0" aria-label="Pending" />}
              <div className="flex-1 min-w-0">
                <p className={`text-sm ${na ? 'text-gray-500 line-through' : 'text-gray-900'}`}>{item.label}</p>
                <p className="text-xs text-gray-500">
                  {item.auto && !done && 'Ticks itself when the record is updated'}
                  {done && `Done ${fmt(item.completedAt)}${item.completedByName ? ` by ${item.completedByName}` : ''}`}
                  {na && 'Not applicable'}
                  {item.assignedTo && ` · Responsible: ${item.assignedTo}`}
                  {item.dueDate && !done && ` · Due ${fmt(item.dueDate)}`}
                </p>
                {item.note && <p className="text-xs text-gray-600 mt-0.5">“{item.note}”</p>}
              </div>
              {canEdit && (
                <div className="flex items-center gap-2 shrink-0">
                  {!item.auto && !done && !na && (
                    <button type="button" disabled={run.isLoading} onClick={() => set(item, { status: 'DONE' })}
                      className="px-2.5 py-1 text-xs rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">Mark done</button>
                  )}
                  {(done || na) && !item.auto && (
                    <button type="button" disabled={run.isLoading} onClick={() => set(item, { status: 'PENDING' })} className="text-xs text-gray-500 hover:text-gray-800">Undo</button>
                  )}
                  {!done && !na && (
                    <button type="button" onClick={() => setNaItem(item)} className="text-xs text-gray-500 hover:text-gray-800">Not applicable</button>
                  )}
                  {item.custom && (
                    <button type="button" disabled={run.isLoading} onClick={() => run.mutate(() => lifecycleAPI.deleteItem(employeeId, item.id))}
                      className="p-1 text-gray-400 hover:text-red-600" aria-label={`Remove ${item.label}`}><TrashIcon className="h-4 w-4" /></button>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {canEdit && (adding ? (
        <form className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end" onSubmit={(e) => {
          e.preventDefault()
          const fd = Object.fromEntries(new FormData(e.target))
          run.mutate(() => lifecycleAPI.addItem(employeeId, type, fd))
        }}>
          <label className="sm:col-span-2 text-xs font-medium text-gray-600">Task<input name="label" required minLength={2} maxLength={150} className={inputClass} /></label>
          <label className="text-xs font-medium text-gray-600">Responsible<input name="assignedTo" maxLength={100} placeholder="e.g. IT team" className={inputClass} /></label>
          <label className="text-xs font-medium text-gray-600">Due<input name="dueDate" type="date" className={inputClass} /></label>
          <div className="sm:col-span-4 flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={run.isLoading} className="px-3 py-1.5 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">Add task</button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center text-sm text-indigo-600 hover:text-indigo-800">
          <PlusIcon className="h-4 w-4 mr-1" /> Add a task
        </button>
      ))}

      <Modal open={!!naItem} onClose={() => setNaItem(null)} title="Mark as not applicable" size="sm">
        {naItem && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); set(naItem, { status: 'NOT_APPLICABLE', note: new FormData(e.target).get('note') }) }}>
            <p className="text-sm text-gray-700">{naItem.label}</p>
            <label className="block text-sm font-medium text-gray-700">Why does it not apply? <span className="text-red-600">*</span>
              <textarea name="note" required minLength={3} maxLength={300} rows={3} className={`${inputClass} mt-1`} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNaItem(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={run.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">Save</button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  )
}

/**
 * Onboarding & exit tab on the employee profile.
 *   canEdit       tick checklist items, start onboarding, probation actions
 *   canLifecycle  start / withdraw offboarding (never on your own record)
 */
const EmployeeLifecycleTab = ({ employee, canEdit, canLifecycle, onChanged }) => {
  const queryClient = useQueryClient()
  const key = ['employee-lifecycle', employee.id]
  const { data, isLoading, error } = useQuery(key, () => lifecycleAPI.get(employee.id))
  const [modal, setModal] = useState(null) // 'offboard' | 'withdraw' | 'confirm' | 'extend'
  const onData = (res) => {
    if (res?.data) queryClient.setQueryData(key, res)
    if (res?.message) toast.success(res.message)
    onChanged?.()
  }
  const run = useMutation((fn) => fn(), {
    onSuccess: (res) => { onData(res); setModal(null); queryClient.invalidateQueries(key) },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })

  if (isLoading) return <div className="py-12 flex justify-center"><LoadingSpinner /></div>
  if (error) return <p className="text-sm text-red-700">{error.message || 'Could not load the checklists.'}</p>
  const c = data.data
  const e = c.employee
  const working = ['ACTIVE', 'PROBATION', 'ON_LEAVE'].includes(e.employmentStatus)
  const formSubmit = (fn) => (ev) => { ev.preventDefault(); run.mutate(() => fn(Object.fromEntries(new FormData(ev.target)))) }

  return (
    <div className="space-y-6">
      {e.employmentStatus === 'PROBATION' && (
        <section className="bg-amber-50 border border-amber-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-amber-900">On probation</h3>
            <p className="text-sm text-amber-800">
              {e.probationEndDate ? `Ends ${fmt(e.probationEndDate)}${e.probationEndDate.slice(0, 10) < todayStr() ? ' (overdue)' : ''}` : 'No end date set'}
            </p>
          </div>
          {canEdit && canLifecycle && (
            <div className="flex gap-2">
              <button type="button" onClick={() => setModal('extend')} className="px-3 py-2 text-sm rounded-md border border-amber-300 text-amber-900 hover:bg-amber-100">Extend</button>
              <button type="button" onClick={() => setModal('confirm')} className="px-3 py-2 text-sm rounded-md bg-emerald-600 text-white hover:bg-emerald-700">Confirm employee</button>
            </div>
          )}
        </section>
      )}
      {e.confirmedAt && <p className="text-sm text-gray-600">Probation confirmed on {fmt(e.confirmedAt)}.</p>}

      {c.onboarding ? (
        <Checklist title="Onboarding" type="onboarding" list={c.onboarding} employeeId={employee.id} canEdit={canEdit} onData={onData} />
      ) : working && (
        <section className="bg-white rounded-lg border border-dashed border-gray-300 p-5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-600">No onboarding checklist. Employees added before checklists existed don't have one.</p>
          {canEdit && <button type="button" disabled={run.isLoading} onClick={() => run.mutate(() => lifecycleAPI.startOnboarding(employee.id))}
            className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Start onboarding checklist</button>}
        </section>
      )}

      {c.offboarding ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-red-50 border border-red-200 rounded-lg p-4">
            <p className="text-sm text-red-900">
              <span className="font-semibold">{EXIT_TYPES[e.exitType] || 'Exit'}</span> recorded {fmt(e.resignationDate)} · last working day <span className="font-semibold">{fmt(e.plannedExitDate)}</span>
            </p>
            {canLifecycle && working && <button type="button" onClick={() => setModal('withdraw')} className="text-sm text-red-800 hover:text-red-950 underline">Withdraw</button>}
          </div>
          <Checklist title="Offboarding" type="offboarding" list={c.offboarding} employeeId={employee.id} canEdit={canEdit && working} onData={onData} />
          {working && <p className="text-xs text-gray-500">When every task is done or marked not applicable, use <strong>Record exit</strong> at the top of the page on or after the last working day.</p>}
        </div>
      ) : working && canLifecycle && (
        <section className="bg-white rounded-lg border border-gray-200 p-5 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-600">Resignation or exit coming up? Start offboarding to track the notice period, handover and clearance.</p>
          <button type="button" onClick={() => setModal('offboard')} className="px-3 py-2 text-sm rounded-md border border-red-300 text-red-700 hover:bg-red-50">Start offboarding</button>
        </section>
      )}

      <Modal open={modal === 'offboard'} onClose={() => setModal(null)} title="Start offboarding" size="sm">
        <OffboardForm noticeDays={c.noticePeriodDays} busy={run.isLoading} onCancel={() => setModal(null)}
          onSubmit={(body) => run.mutate(() => lifecycleAPI.startOffboarding(employee.id, body))} />
      </Modal>

      <Modal open={modal === 'withdraw'} onClose={() => setModal(null)} title="Withdraw offboarding" size="sm">
        <form className="space-y-3" onSubmit={formSubmit((b) => lifecycleAPI.cancelOffboarding(employee.id, b))}>
          <p className="text-sm text-gray-600">The exit plan and its checklist are removed. This is recorded.</p>
          <label className="block text-sm font-medium text-gray-700">Reason <span className="text-red-600">*</span>
            <textarea name="reason" required minLength={3} maxLength={300} rows={3} placeholder="e.g. Resignation withdrawn" className={`${inputClass} mt-1`} />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModal(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={run.isLoading} className="px-4 py-2 text-sm rounded-md bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">Withdraw</button>
          </div>
        </form>
      </Modal>

      <Modal open={modal === 'confirm'} onClose={() => setModal(null)} title="Confirm employee" size="sm">
        <form className="space-y-3" onSubmit={formSubmit((b) => lifecycleAPI.confirmProbation(employee.id, b))}>
          <p className="text-sm text-gray-600">Probation ends today and the status becomes Active.</p>
          <label className="block text-sm font-medium text-gray-700">Note (optional)
            <textarea name="note" maxLength={300} rows={2} className={`${inputClass} mt-1`} />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModal(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={run.isLoading} className="px-4 py-2 text-sm rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">Confirm</button>
          </div>
        </form>
      </Modal>

      <Modal open={modal === 'extend'} onClose={() => setModal(null)} title="Extend probation" size="sm">
        <form className="space-y-3" onSubmit={formSubmit((b) => lifecycleAPI.extendProbation(employee.id, b))}>
          <label className="block text-sm font-medium text-gray-700">New end date <span className="text-red-600">*</span>
            <input name="newEndDate" type="date" required min={e.probationEndDate ? addDays(e.probationEndDate.slice(0, 10), 1) : undefined} className={`${inputClass} mt-1`} />
          </label>
          <label className="block text-sm font-medium text-gray-700">Reason <span className="text-red-600">*</span>
            <textarea name="reason" required minLength={3} maxLength={300} rows={2} className={`${inputClass} mt-1`} />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModal(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={run.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">Extend</button>
          </div>
        </form>
      </Modal>
    </div>
  )
}

// Resignation date -> suggested last working day from the notice period (editable)
const OffboardForm = ({ noticeDays, busy, onCancel, onSubmit }) => {
  const [resigned, setResigned] = useState(todayStr())
  const [lastDay, setLastDay] = useState(addDays(todayStr(), noticeDays || 0))
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onSubmit(Object.fromEntries(new FormData(e.target))) }}>
      <label className="block text-sm font-medium text-gray-700">Resignation / notice given on <span className="text-red-600">*</span>
        <input name="resignationDate" type="date" required max={todayStr()} value={resigned}
          onChange={(e) => { setResigned(e.target.value); setLastDay(addDays(e.target.value, noticeDays || 0)) }} className={`${inputClass} mt-1`} />
      </label>
      <label className="block text-sm font-medium text-gray-700">Last working day <span className="text-red-600">*</span>
        <input name="lastWorkingDay" type="date" required min={resigned} value={lastDay} onChange={(e) => setLastDay(e.target.value)} className={`${inputClass} mt-1`} />
        <span className="block text-xs text-gray-500 mt-1">Suggested from the {noticeDays}-day notice period (Settings › Employment).</span>
      </label>
      <label className="block text-sm font-medium text-gray-700">Exit type
        <select name="exitType" className={`${inputClass} mt-1`}>
          {Object.entries(EXIT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label className="block text-sm font-medium text-gray-700">Reason <span className="text-red-600">*</span>
        <textarea name="reason" required minLength={3} maxLength={500} rows={3} className={`${inputClass} mt-1`} />
      </label>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
        <button type="submit" disabled={busy} className="px-4 py-2 text-sm rounded-md bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">Start offboarding</button>
      </div>
    </form>
  )
}

export default EmployeeLifecycleTab
