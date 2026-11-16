import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { attendanceRequestAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'
import { useAuth } from '../../contexts/AuthContext'

export const TYPE_LABEL = {
  MISSING_CHECKOUT: 'Missing check-out', MISSED_CHECKIN: 'Missed check-in', WRONG_TIME: 'Wrong time',
  WORK_FROM_HOME: 'Worked from home', OTHER: 'Other'
}
const STATUS_LABEL = { PRESENT: 'Present', HALF_DAY: 'Half day', WORK_FROM_HOME: 'Work from home', LATE: 'Late', ABSENT: 'Absent' }
const fmtDay = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const time = (iso, tz) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: tz }) : '—')
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// HR / Admin queue of employee correction requests
const AttendanceRequestsTab = ({ departments = [], timeZone }) => {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState('PENDING')
  const [departmentId, setDepartmentId] = useState('')
  const [stage, setStage] = useState('HR') // employees' requests to their managers are decided by the manager
  const [rejecting, setRejecting] = useState(null)
  const params = { status, ...(stage && { stage }), ...(departmentId && { departmentId }) }
  const { data, isLoading } = useQuery(['attendance-requests', params], () => attendanceRequestAPI.list(params), { keepPreviousData: true })
  const rows = data?.data?.requests || []

  const decide = useMutation(({ id, body }) => attendanceRequestAPI.decide(id, body), {
    onSuccess: (res) => {
      toast.success(res?.message || 'Saved')
      setRejecting(null)
      queryClient.invalidateQueries('attendance-requests')
      queryClient.invalidateQueries('attendance-requests-count')
      queryClient.invalidateQueries('attendance')
    },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-xs font-medium text-gray-600 flex flex-col gap-1">Status
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass}>
            {['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'ALL'].map((s) => <option key={s} value={s}>{s === 'ALL' ? 'All' : s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
          </select>
        </label>
        <label className="text-xs font-medium text-gray-600 flex flex-col gap-1">Decided by
          <select value={stage} onChange={(e) => setStage(e.target.value)} className={inputClass}>
            <option value="HR">HR</option>
            <option value="MANAGER">Their manager</option>
            <option value="">Anyone</option>
          </select>
        </label>
        <label className="text-xs font-medium text-gray-600 flex flex-col gap-1">Department
          <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={inputClass}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : rows.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">{status === 'PENDING' ? 'No requests waiting.' : 'No requests.'}</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {rows.map((r) => {
              const own = r.employeeId === user?.employee?.id
              return (
                <li key={r.id} className="p-4 flex flex-col lg:flex-row lg:items-start gap-3">
                  <div className="flex-1 min-w-0 space-y-1">
                    <p className="text-sm">
                      <Link to={`/employees/${r.employeeId}`} className="font-medium text-gray-900 hover:text-indigo-700">{r.employeeName}</Link>
                      <span className="text-gray-500"> · {r.employee?.department?.name || 'No department'} · {fmtDay(r.date)}</span>
                    </p>
                    <p className="text-sm text-gray-800">
                      <span className="font-medium">{TYPE_LABEL[r.type] || r.type}:</span> asks for {STATUS_LABEL[r.requestedStatus] || r.requestedStatus}, {r.checkIn}–{r.checkOut}
                    </p>
                    <p className="text-xs text-gray-600">
                      Currently: {r.current ? `${STATUS_LABEL[r.current.status] || r.current.status}, ${time(r.current.checkIn, timeZone)}–${time(r.current.checkOut, timeZone)}${r.current.notes ? ` (${r.current.notes})` : ''}` : 'nothing recorded'}
                    </p>
                    <p className="text-sm text-gray-700">“{r.reason}”</p>
                    {r.status !== 'PENDING' && (
                      <p className="text-xs text-gray-500">{r.status.toLowerCase()}{r.decidedByName ? ` by ${r.decidedByName}` : ''}{r.decisionComment ? `: “${r.decisionComment}”` : ''}</p>
                    )}
                  </div>
                  {r.status === 'PENDING' && (
                    own ? <p className="text-xs text-gray-500 lg:w-48">Your own request: an Admin decides it.</p> : (
                      <div className="flex gap-2 shrink-0">
                        <button type="button" disabled={decide.isLoading} onClick={() => decide.mutate({ id: r.id, body: { action: 'APPROVE' } })}
                          className="px-3 py-1.5 text-sm rounded-md bg-green-600 text-white hover:bg-green-700 disabled:opacity-50">Approve</button>
                        <button type="button" onClick={() => setRejecting(r)} className="px-3 py-1.5 text-sm rounded-md border border-red-300 text-red-700 hover:bg-red-50">Reject</button>
                      </div>
                    )
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject request" size="sm">
        {rejecting && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); decide.mutate({ id: rejecting.id, body: { action: 'REJECT', comment: new FormData(e.target).get('comment') } }) }}>
            <p className="text-sm text-gray-700">{rejecting.employeeName}, {fmtDay(rejecting.date)}</p>
            <label className="block text-sm font-medium text-gray-700">Reason (shown to the employee) <span className="text-red-600">*</span>
              <textarea name="comment" required minLength={3} maxLength={300} rows={3} className={`${inputClass} w-full mt-1`} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejecting(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={decide.isLoading} className="px-4 py-2 text-sm rounded-md bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">Reject</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}

export default AttendanceRequestsTab
