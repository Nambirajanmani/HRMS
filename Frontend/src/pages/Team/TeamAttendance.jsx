import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import { useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { ChevronLeftIcon, ChevronRightIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { teamAPI, attendanceRequestAPI, saveBlob } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'
import { StatusChip, TODAY } from './MyTeam'

const today = () => new Date().toISOString().slice(0, 10)
const shift = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const day = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const time = (iso, tz) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: tz }) : '—')
const TYPE = { MISSING_CHECKOUT: 'Missing check-out', MISSED_CHECKIN: 'Missed check-in', WRONG_TIME: 'Wrong time', WORK_FROM_HOME: 'Worked from home', OTHER: 'Other' }
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

const Daily = () => {
  const [date, setDate] = useState(today())
  const { data, isLoading } = useQuery(['team-att-daily', date], () => teamAPI.attendanceDaily({ date }), { keepPreviousData: true })
  const d = data?.data
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => setDate(shift(date, -1))} className="p-2 rounded-md hover:bg-gray-100" aria-label="Previous day"><ChevronLeftIcon className="h-5 w-5" /></button>
        <input type="date" value={date} max={today()} onChange={(e) => e.target.value && setDate(e.target.value)} className={inputClass} />
        <button type="button" disabled={date >= today()} onClick={() => setDate(shift(date, 1))} className="p-2 rounded-md hover:bg-gray-100 disabled:opacity-40" aria-label="Next day"><ChevronRightIcon className="h-5 w-5" /></button>
      </div>
      {isLoading || !d ? <div className="py-12 flex justify-center"><LoadingSpinner /></div> : (
        <>
          {d.dayType !== 'WORKING' && <p className="text-sm text-gray-600">{d.dayType === 'HOLIDAY' ? `Holiday${d.holiday?.name ? `: ${d.holiday.name}` : ''}` : 'Weekly off'}</p>}
          <div className="flex flex-wrap gap-2">
            {['PRESENT', 'LATE', 'HALF_DAY', 'WORK_FROM_HOME', 'ON_LEAVE', 'ABSENT', 'NOT_CHECKED_IN'].map((k) => (
              <span key={k} className="text-sm text-gray-700 bg-white border border-gray-200 rounded-md px-3 py-1.5">{TODAY[k][1]} <strong className="tabular-nums">{d.summary[k] || 0}</strong></span>
            ))}
          </div>
          <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
            {d.rows.length === 0 ? <p className="py-12 text-center text-sm text-gray-500">Nobody in your team.</p> : (
              <ul className="divide-y divide-gray-100">
                {d.rows.map((r) => (
                  <li key={r.employee.id} className="px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="flex-1 min-w-[10rem] text-sm font-medium text-gray-900">{r.employee.firstName} {r.employee.lastName}</span>
                    <StatusChip status={r.status} />
                    <span className="text-xs text-gray-600 tabular-nums">{time(r.checkIn, d.rules?.timeZone)} – {time(r.checkOut, d.rules?.timeZone)}</span>
                    {r.leave && <span className="text-xs text-violet-700">{r.leave}</span>}
                    {r.notes && <span className="text-xs text-amber-700">{r.notes}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  )
}

const MemberMonth = ({ id, month }) => {
  const { data, isLoading } = useQuery(['team-att-member', id, month], () => teamAPI.attendanceMember(id, { month }))
  const d = data?.data
  if (isLoading || !d) return <div className="py-10 flex justify-center"><LoadingSpinner /></div>
  return (
    <ul className="divide-y divide-gray-100 text-sm max-h-[60vh] overflow-y-auto">
      {d.days.map((x) => (
        <li key={x.date} className="py-1.5 flex items-center gap-3">
          <span className="w-28 text-gray-600">{day(x.date)}</span>
          <StatusChip status={x.status} />
          {x.checkIn && <span className="text-xs text-gray-500 tabular-nums">{time(x.checkIn)} – {time(x.checkOut)}</span>}
        </li>
      ))}
    </ul>
  )
}

const Monthly = () => {
  const [month, setMonth] = useState(today().slice(0, 7))
  const [open, setOpen] = useState(null)
  const { data, isLoading } = useQuery(['team-att-monthly', month], () => teamAPI.attendanceMonthly({ month }), { keepPreviousData: true })
  const rows = data?.data?.rows || []
  const exportCsv = async () => {
    try { saveBlob(await teamAPI.attendanceExport({ month }), `team-attendance-${month}.csv`) } catch (err) { toast.error(err?.message || 'Export failed') }
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <input type="month" value={month} max={today().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} className={inputClass} />
        <button type="button" onClick={exportCsv} className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"><ArrowDownTrayIcon className="h-4 w-4 mr-1" />Export CSV</button>
      </div>
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-x-auto">
        {isLoading ? <div className="py-12 flex justify-center"><LoadingSpinner /></div> : rows.length === 0 ? <p className="py-12 text-center text-sm text-gray-500">Nobody in your team.</p> : (
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50"><tr>
              {['Name', 'Working days', 'Present', 'Late', 'Half day', 'WFH', 'On leave', 'Absent', 'Attendance %'].map((h, i) => <th key={h} className={`px-3 py-2 font-medium text-gray-600 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => (
                <tr key={r.employee.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => setOpen(r.employee)}>
                  <td className="px-3 py-2 text-gray-900 whitespace-nowrap">{r.employee.firstName} {r.employee.lastName}</td>
                  {[r.workingDays, r.counts.PRESENT, r.counts.LATE, r.counts.HALF_DAY, r.counts.WORK_FROM_HOME, r.counts.ON_LEAVE, r.counts.ABSENT].map((v, i) => <td key={i} className="px-3 py-2 text-right tabular-nums">{v}</td>)}
                  <td className="px-3 py-2 text-right tabular-nums">{r.attendancePercent ?? '—'}{r.attendancePercent != null && '%'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open ? `${open.firstName} ${open.lastName}` : ''} size="md">
        {open && <MemberMonth id={open.id} month={month} />}
      </Modal>
    </div>
  )
}

// Correction requests waiting for the manager (their decision is final). Large buttons for phones.
export const TeamRequests = () => {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState('PENDING')
  const [rejecting, setRejecting] = useState(null)
  const { data, isLoading } = useQuery(['team-att-requests', status], () => teamAPI.attendanceRequests({ status }), { keepPreviousData: true })
  const rows = data?.data?.requests || []
  const decide = useMutation(({ id, body }) => attendanceRequestAPI.decide(id, body), {
    onSuccess: (res) => { toast.success(res?.message || 'Saved'); setRejecting(null); queryClient.invalidateQueries('team-att-requests'); queryClient.invalidateQueries('team-att-daily') },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {[['PENDING', 'Waiting for you'], ['APPROVED', 'Approved'], ['REJECTED', 'Rejected'], ['ALL', 'All']].map(([k, v]) => (
          <button key={k} type="button" onClick={() => setStatus(k)} className={`px-3 py-1.5 rounded-full text-sm border ${status === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700'}`}>{v}</button>
        ))}
      </div>
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-12 flex justify-center"><LoadingSpinner /></div> : rows.length === 0 ? <p className="py-12 text-center text-sm text-gray-500">{status === 'PENDING' ? 'Nothing waiting for you.' : 'No requests.'}</p> : (
          <ul className="divide-y divide-gray-100">
            {rows.map((r) => (
              <li key={r.id} className="p-4 space-y-2">
                <p className="text-sm"><span className="font-medium text-gray-900">{r.employeeName}</span> <span className="text-gray-500">· {day(r.date)}</span></p>
                <p className="text-sm text-gray-800">{TYPE[r.type] || r.type}: {r.checkIn}–{r.checkOut}{r.requestedStatus !== 'PRESENT' ? ` (${String(r.requestedStatus).replace(/_/g, ' ').toLowerCase()})` : ''}</p>
                <p className="text-xs text-gray-600">Recorded now: {r.current ? `${TODAY[r.current.status]?.[1] || r.current.status}${r.current.notes ? ` (${r.current.notes})` : ''}` : 'nothing'}</p>
                <p className="text-sm text-gray-700">“{r.reason}”</p>
                {r.status !== 'PENDING' && <p className="text-xs text-gray-500">{r.status.toLowerCase()}{r.decisionComment ? `: “${r.decisionComment}”` : ''}</p>}
                {r.status === 'PENDING' && (
                  <div className="flex gap-2 pt-1">
                    <button type="button" disabled={decide.isLoading} onClick={() => decide.mutate({ id: r.id, body: { action: 'APPROVE' } })} className="flex-1 sm:flex-none px-4 py-2.5 text-sm rounded-md bg-green-600 text-white hover:bg-green-700 disabled:opacity-50">Approve</button>
                    <button type="button" onClick={() => setRejecting(r)} className="flex-1 sm:flex-none px-4 py-2.5 text-sm rounded-md border border-red-300 text-red-700 hover:bg-red-50">Reject</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject request" size="sm">
        {rejecting && (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); decide.mutate({ id: rejecting.id, body: { action: 'REJECT', comment: new FormData(e.target).get('comment') } }) }}>
            <p className="text-sm text-gray-700">{rejecting.employeeName} · {day(rejecting.date)}</p>
            <label className="block text-sm font-medium text-gray-700">Reason (shown to them) <span className="text-red-600">*</span>
              <textarea name="comment" required minLength={3} maxLength={300} rows={3} className={`${inputClass} w-full mt-1`} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejecting(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700">Cancel</button>
              <button type="submit" disabled={decide.isLoading} className="px-4 py-2 text-sm rounded-md bg-red-600 text-white disabled:opacity-50">Reject</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}

const TeamAttendance = () => {
  const [params] = useSearchParams()
  const [tab, setTab] = useState(['daily', 'monthly', 'requests'].includes(params.get('tab')) ? params.get('tab') : 'daily')
  const { data } = useQuery(['team-att-requests', 'PENDING'], () => teamAPI.attendanceRequests({ status: 'PENDING' }))
  const pending = data?.data?.pending || 0
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Team attendance</h1>
        <p className="mt-1 text-sm text-gray-600">Your team's attendance. To fix a day, approve the person's correction request or ask HR.</p>
      </div>
      <div className="border-b border-gray-200">
        <nav className="flex gap-6" aria-label="Team attendance views">
          {[['daily', 'Daily'], ['monthly', 'Monthly'], ['requests', `Correction requests${pending ? ` (${pending})` : ''}`]].map(([k, v]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`py-2 text-sm border-b-2 -mb-px ${tab === k ? 'border-indigo-600 text-indigo-700 font-medium' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>{v}</button>
          ))}
        </nav>
      </div>
      {tab === 'daily' && <Daily />}
      {tab === 'monthly' && <Monthly />}
      {tab === 'requests' && <TeamRequests />}
    </div>
  )
}

export default TeamAttendance
