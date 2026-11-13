import { useState } from 'react'
import { useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { attendanceAPI } from '../../services/api'
import Modal from '../../components/UI/Modal'

// Shared labels / colours for attendance statuses
export const STATUS_META = {
  PRESENT: { label: 'Present', badge: 'success', cell: 'bg-green-100 text-green-800' },
  LATE: { label: 'Late', badge: 'warning', cell: 'bg-yellow-100 text-yellow-800' },
  HALF_DAY: { label: 'Half day', badge: 'warning', cell: 'bg-orange-100 text-orange-800' },
  WORK_FROM_HOME: { label: 'Work from home', badge: 'info', cell: 'bg-sky-100 text-sky-800' },
  ABSENT: { label: 'Absent', badge: 'error', cell: 'bg-red-100 text-red-800' },
  ON_LEAVE: { label: 'On leave', badge: 'info', cell: 'bg-indigo-100 text-indigo-800' },
  HOLIDAY: { label: 'Holiday', badge: 'default', cell: 'bg-gray-100 text-gray-600' },
  WEEKLY_OFF: { label: 'Weekly off', badge: 'default', cell: 'bg-gray-50 text-gray-400' },
  NOT_CHECKED_IN: { label: 'Not checked in yet', badge: 'default', cell: 'bg-white text-gray-500' },
  UPCOMING: { label: '', badge: 'default', cell: 'bg-white text-gray-300' },
  NOT_EMPLOYED: { label: 'Not employed', badge: 'default', cell: 'bg-white text-gray-300' }
}

export const timeOf = (iso, timeZone) => (iso
  ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone }).format(new Date(iso))
  : '')

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

/**
 * Correct one employee-day. A reason is mandatory and the change is audited.
 *   target: { employee, date, status, checkIn, checkOut, source, correctionReason }
 */
export const CorrectionModal = ({ target, timeZone, onClose }) => {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState(target?.status && ['PRESENT', 'LATE', 'HALF_DAY', 'WORK_FROM_HOME', 'ABSENT'].includes(target.status) ? target.status : 'PRESENT')
  const done = (res) => {
    toast.success(res?.message || 'Saved')
    queryClient.invalidateQueries('attendance')
    onClose()
  }
  const save = useMutation((payload) => attendanceAPI.correct(payload), { onSuccess: done, onError: (e) => toast.error(e?.message || 'Could not save') })
  const revert = useMutation((payload) => attendanceAPI.revert(payload), { onSuccess: done, onError: (e) => toast.error(e?.message || 'Could not revert') })

  if (!target) return null
  const needsTimes = !['ABSENT', 'WORK_FROM_HOME'].includes(status)

  const submit = (e) => {
    e.preventDefault()
    const fd = new FormData(e.target)
    save.mutate({
      employeeId: target.employee.id,
      date: target.date,
      status,
      checkIn: needsTimes ? fd.get('checkIn') : '',
      checkOut: needsTimes ? fd.get('checkOut') : '',
      reason: fd.get('reason')
    })
  }

  return (
    <Modal open={!!target} onClose={onClose} title="Correct attendance" size="sm">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-gray-600">
          {target.employee.firstName} {target.employee.lastName} · {new Date(`${target.date}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}
        </p>
        {target.source === 'MANUAL' && target.correctionReason && (
          <p className="text-xs text-gray-500 bg-gray-50 rounded-md p-2">Current correction: {target.correctionReason}</p>
        )}
        <div>
          <label htmlFor="c-status" className="block text-sm font-medium text-gray-700 mb-1">Status</label>
          <select id="c-status" value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass}>
            {['PRESENT', 'LATE', 'HALF_DAY', 'WORK_FROM_HOME', 'ABSENT'].map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
          </select>
        </div>
        {needsTimes && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="c-in" className="block text-sm font-medium text-gray-700 mb-1">Check-in</label>
              <input id="c-in" name="checkIn" type="time" defaultValue={timeOf(target.checkIn, timeZone)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="c-out" className="block text-sm font-medium text-gray-700 mb-1">Check-out</label>
              <input id="c-out" name="checkOut" type="time" defaultValue={timeOf(target.checkOut, timeZone)} className={inputClass} />
            </div>
          </div>
        )}
        <div>
          <label htmlFor="c-reason" className="block text-sm font-medium text-gray-700 mb-1">Reason <span className="text-red-600">*</span></label>
          <textarea id="c-reason" name="reason" rows={2} required minLength={3} maxLength={300}
            placeholder="e.g. Forgot to check out, confirmed by manager" className={inputClass} />
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          {target.source === 'MANUAL' ? (
            <button type="button" disabled={revert.isLoading}
              onClick={() => {
                const reason = document.getElementById('c-reason').value.trim()
                if (reason.length < 3) { toast.error('Enter a reason for removing the correction'); return }
                revert.mutate({ employeeId: target.employee.id, date: target.date, reason })
              }}
              className="px-3 py-2 text-sm rounded-md text-red-700 hover:bg-red-50 disabled:opacity-50">
              Remove correction
            </button>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={save.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {save.isLoading ? 'Saving…' : 'Save correction'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  )
}
