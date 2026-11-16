import { useState } from 'react'
import { useQuery } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { teamAPI, saveBlob } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const today = () => new Date().toLocaleDateString('en-CA')
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const fmt = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const th = 'px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap'
const td = 'px-3 py-2 text-sm text-gray-700 whitespace-nowrap'
const num = `${td} text-right tabular-nums`

const REPORTS = [
  { id: 'attendance', name: 'Attendance', hint: 'Attendance, late arrivals and absences per person.', range: () => [`${today().slice(0, 8)}01`, today()] },
  { id: 'leave', name: 'Leave', hint: 'Approved leave taken in the range, and balances left this year.', range: () => [`${today().slice(0, 4)}-01-01`, today()] },
  { id: 'approvals', name: 'Approvals', hint: 'Requests your team raised: what you approved or rejected, and how quickly.', range: () => [addDays(today(), -30), today()] },
  { id: 'availability', name: 'Availability', hint: 'Who is available each working day, and upcoming absences (up to two months).', range: () => [today(), addDays(today(), 27)] }
]
const STATUS = { WAITING_FOR_ME: 'Waiting for you', WITH_HR: 'With HR', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled' }

const Attendance = ({ data }) => (
  <table className="min-w-full divide-y divide-gray-200">
    <thead className="bg-gray-50"><tr>{['Name', 'Working days', 'Present', 'Late', 'Half day', 'From home', 'Absent', 'On leave', 'Hours', 'Attendance %'].map((h, i) => <th key={h} className={`${th} ${i ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
    <tbody className="divide-y divide-gray-100">
      {data.rows.map((r) => (
        <tr key={r.employeeId}>
          <td className={td}><span className="text-gray-900">{r.name}</span><span className="block text-xs text-gray-500">{r.title || r.code}</span></td>
          <td className={num}>{r.workingDays}</td><td className={num}>{r.present}</td>
          <td className={`${num} ${r.late ? 'text-amber-700' : ''}`}>{r.late}</td><td className={num}>{r.halfDay}</td><td className={num}>{r.workFromHome}</td>
          <td className={`${num} ${r.absent ? 'text-red-700' : ''}`}>{r.absent}</td><td className={num}>{r.onLeave}</td><td className={num}>{r.hours}</td>
          <td className={num}>{r.attendancePercent ?? '—'}</td>
        </tr>
      ))}
    </tbody>
  </table>
)

const Leave = ({ data }) => (
  <table className="min-w-full divide-y divide-gray-200">
    <thead className="bg-gray-50">
      <tr>
        <th className={th}>Name</th><th className={`${th} text-right`}>Taken in range</th>
        {data.types.map((t) => <th key={t.id} className={`${th} text-right`}>{t.name}<span className="block normal-case font-normal">taken / left {data.year}</span></th>)}
      </tr>
    </thead>
    <tbody className="divide-y divide-gray-100">
      {data.rows.map((r) => (
        <tr key={r.employeeId}>
          <td className={td}><span className="text-gray-900">{r.name}</span><span className="block text-xs text-gray-500">{r.title || r.code}</span></td>
          <td className={num}>{r.totalTaken}</td>
          {r.byType.map((b) => <td key={b.policyId} className={num}>{b.taken} / {b.remaining ?? '—'}</td>)}
        </tr>
      ))}
    </tbody>
  </table>
)

const Approvals = ({ data }) => (
  <div>
    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-3 border-b border-gray-100 text-sm">
      {[['Requests', data.summary.total], ['You approved', data.summary.approvedByMe], ['You rejected', data.summary.rejectedByMe], ['Waiting for you', data.summary.waitingForMe],
        ['Average time to decide', data.summary.averageTurnaroundHours == null ? '—' : data.summary.averageTurnaroundHours < 48 ? `${data.summary.averageTurnaroundHours} h` : `${Math.round(data.summary.averageTurnaroundHours / 24 * 10) / 10} days`]].map(([k, v]) => (
        <div key={k}><p className="text-xs text-gray-500">{k}</p><p className="text-lg font-semibold text-gray-900 tabular-nums">{v}</p></div>
      ))}
    </div>
    <table className="min-w-full divide-y divide-gray-200">
      <thead className="bg-gray-50"><tr>{['Raised', 'Name', 'Request', 'Status', 'Your decision', 'Took'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-gray-100">
        {data.rows.map((r) => (
          <tr key={`${r.kind}${r.id}`}>
            <td className={td}>{fmt(r.raised)}</td><td className={td}>{r.name}</td>
            <td className={td}><span className="text-xs text-gray-500 mr-1">{r.kind === 'LEAVE' ? 'Leave' : 'Attendance'}</span>{r.detail}</td>
            <td className={td}>{STATUS[r.status] || r.status}{r.escalated && <span className="ml-1 text-xs text-amber-700">(sent to HR)</span>}</td>
            <td className={td}>{r.myDecision ? r.myDecision.toLowerCase() : '—'}</td>
            <td className={td}>{r.turnaroundHours == null ? '—' : r.turnaroundHours < 48 ? `${r.turnaroundHours} h` : `${Math.round(r.turnaroundHours / 24 * 10) / 10} d`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
)

const Availability = ({ data }) => (
  <div className="grid lg:grid-cols-2 gap-0 lg:divide-x divide-gray-100">
    <table className="min-w-full divide-y divide-gray-200">
      <thead className="bg-gray-50"><tr><th className={th}>Day</th><th className={`${th} text-right`}>Available</th><th className={th}>Away</th></tr></thead>
      <tbody className="divide-y divide-gray-100">
        {data.days.map((d) => (
          <tr key={d.date} className={d.off ? 'bg-gray-50' : ''}>
            <td className={td}>{new Date(`${d.date}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</td>
            <td className={num}>{d.off ? <span className="text-gray-400">{d.off}</span> : `${d.available} of ${data.teamSize}`}</td>
            <td className="px-3 py-2 text-sm text-gray-700">{d.off ? '' : d.away.map((a) => `${a.name}${a.status === 'PENDING' ? ' (pending)' : ''}`).join(', ')}</td>
          </tr>
        ))}
      </tbody>
    </table>
    <div className="p-3">
      <h3 className="text-sm font-semibold text-gray-900">Absences</h3>
      {data.absences.length === 0 ? <p className="mt-2 text-sm text-gray-500">None in this range.</p> : (
        <ul className="mt-2 divide-y divide-gray-100 text-sm">
          {data.absences.map((a, i) => (
            <li key={i} className="py-1.5 flex justify-between gap-2"><span className="text-gray-900">{a.name}</span><span className="text-gray-600 text-xs">{a.type} · {fmt(a.from)}{a.to !== a.from ? ` – ${fmt(a.to)}` : ''}{a.status === 'PENDING' ? ' · pending' : ''}</span></li>
          ))}
        </ul>
      )}
    </div>
  </div>
)

const VIEWS = { attendance: Attendance, leave: Leave, approvals: Approvals, availability: Availability }

const TeamReports = () => {
  const [type, setType] = useState('attendance')
  const [dates, setDates] = useState(() => Object.fromEntries(REPORTS.map((r) => [r.id, r.range()])))
  const [from, to] = dates[type]
  const setRange = (i) => (e) => e.target.value && setDates((d) => ({ ...d, [type]: i ? [d[type][0], e.target.value] : [e.target.value, d[type][1]] }))
  const { data, isLoading, error } = useQuery(['team-report', type, from, to], () => teamAPI.report(type, { from, to }), { retry: false })
  const report = REPORTS.find((r) => r.id === type)
  const View = VIEWS[type]
  const exportCsv = async () => {
    try { saveBlob(await teamAPI.reportExport(type, { from, to }), `team-${type}-${from}-to-${to}.csv`) } catch (err) { toast.error(err?.message || 'Export failed') }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Team reports</h1>
        <p className="mt-1 text-sm text-gray-600">Only people in your team. Every export is recorded.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {REPORTS.map((r) => (
          <button key={r.id} type="button" onClick={() => setType(r.id)}
            className={`px-3 py-1.5 rounded-full text-sm border ${type === r.id ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>{r.name}</button>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-gray-600">From<input type="date" value={from} onChange={setRange(0)} className={`${inputClass} block mt-1`} /></label>
        <label className="text-xs text-gray-600">To<input type="date" value={to} min={from} onChange={setRange(1)} className={`${inputClass} block mt-1`} /></label>
        <button type="button" onClick={exportCsv} className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"><ArrowDownTrayIcon className="h-4 w-4 mr-1" />Export CSV</button>
        <p className="text-xs text-gray-500 basis-full">{report.hint}</p>
      </div>
      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-x-auto">
        {error ? <p className="p-6 text-sm text-red-600">{error.message || 'Could not load the report'}</p>
          : isLoading || !data ? <div className="py-16 flex justify-center"><LoadingSpinner /></div>
            : (data.data.rows || data.data.days || []).length === 0 ? <p className="py-16 text-center text-sm text-gray-500">Nothing to show for this range.</p>
              : <View data={data.data} />}
      </div>
    </div>
  )
}

export default TeamReports
