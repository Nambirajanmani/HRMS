import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { attendanceRequestAPI } from '../../services/api'

const TYPES = {
  MISSING_CHECKOUT: 'I forgot to check out',
  MISSED_CHECKIN: 'I forgot to check in',
  WRONG_TIME: 'The recorded time is wrong',
  WORK_FROM_HOME: 'I worked from home',
  OTHER: 'Something else'
}
const STATUS_STYLE = { PENDING: 'bg-amber-100 text-amber-800', APPROVED: 'bg-green-100 text-green-800', REJECTED: 'bg-red-100 text-red-800', CANCELLED: 'bg-gray-100 text-gray-600' }
const today = () => new Date().toISOString().slice(0, 10)
const fmt = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500'

// Employee portal: ask HR to fix a day, and follow the requests
const MyCorrectionRequests = () => {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [type, setType] = useState('MISSING_CHECKOUT')
  const { data } = useQuery('my-attendance-requests', attendanceRequestAPI.my)
  const rows = data?.data?.requests || []

  const create = useMutation((body) => attendanceRequestAPI.create(body), {
    onSuccess: () => { toast.success('Request sent to HR'); setOpen(false); queryClient.invalidateQueries('my-attendance-requests') },
    onError: (err) => toast.error(err?.message || 'Could not send the request')
  })
  const cancel = useMutation((id) => attendanceRequestAPI.cancel(id), {
    onSuccess: () => { toast.success('Request cancelled'); queryClient.invalidateQueries('my-attendance-requests') },
    onError: (err) => toast.error(err?.message || 'Could not cancel')
  })

  return (
    <div className="bg-white rounded-2xl shadow-lg p-6 mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-xl font-bold text-gray-800">Attendance corrections</h2>
          <p className="text-sm text-gray-600">Forgot to check in or out, or a time is wrong? Ask HR to fix it.</p>
        </div>
        {!open && (
          <button type="button" onClick={() => setOpen(true)} className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">Request a correction</button>
        )}
      </div>

      {open && (
        <form className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6 p-4 rounded-xl border border-blue-200 bg-blue-50" onSubmit={(e) => {
          e.preventDefault()
          const fd = Object.fromEntries(new FormData(e.target))
          create.mutate({ ...fd, requestedStatus: type === 'WORK_FROM_HOME' ? 'WORK_FROM_HOME' : fd.requestedStatus })
        }}>
          <label className="text-sm font-medium text-gray-700">Day
            <input name="date" type="date" required max={today()} defaultValue={today()} className={`${inputClass} mt-1`} />
          </label>
          <label className="text-sm font-medium text-gray-700">What happened?
            <select name="type" value={type} onChange={(e) => setType(e.target.value)} className={`${inputClass} mt-1`}>
              {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium text-gray-700">Actual check-in
            <input name="checkIn" type="time" required className={`${inputClass} mt-1`} />
          </label>
          <label className="text-sm font-medium text-gray-700">Actual check-out
            <input name="checkOut" type="time" required className={`${inputClass} mt-1`} />
          </label>
          {type !== 'WORK_FROM_HOME' && (
            <label className="text-sm font-medium text-gray-700">The day should count as
              <select name="requestedStatus" defaultValue="PRESENT" className={`${inputClass} mt-1`}>
                <option value="PRESENT">Present</option>
                <option value="HALF_DAY">Half day</option>
              </select>
            </label>
          )}
          <label className="text-sm font-medium text-gray-700 md:col-span-2">Explain briefly
            <textarea name="reason" required minLength={5} maxLength={500} rows={2} placeholder="e.g. Left early for a client meeting and forgot to check out" className={`${inputClass} mt-1`} />
          </label>
          <div className="md:col-span-2 flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="px-4 py-2 rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-white">Cancel</button>
            <button type="submit" disabled={create.isLoading} className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50">{create.isLoading ? 'Sending…' : 'Send to HR'}</button>
          </div>
        </form>
      )}

      {rows.length === 0 ? <p className="text-sm text-gray-500">You haven't asked for any corrections.</p> : (
        <ul className="divide-y divide-gray-100">
          {rows.map((r) => (
            <li key={r.id} className="py-3 flex flex-wrap items-center gap-3">
              <div className="flex-1 min-w-[14rem]">
                <p className="text-sm text-gray-800"><span className="font-medium">{fmt(r.date)}</span> · {TYPES[r.type] || r.type} · {r.checkIn}–{r.checkOut}</p>
                {r.decisionComment && <p className="text-xs text-gray-600">HR: “{r.decisionComment}”</p>}
              </div>
              <span className={`px-3 py-1 rounded-full text-xs font-medium ${STATUS_STYLE[r.status] || ''}`}>{r.status.toLowerCase()}</span>
              {r.status === 'PENDING' && (
                <button type="button" disabled={cancel.isLoading} onClick={() => cancel.mutate(r.id)} className="text-xs text-gray-500 hover:text-gray-800">Cancel</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default MyCorrectionRequests
