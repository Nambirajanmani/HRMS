import { useMemo, useState } from 'react'
import { useQuery } from 'react-query'
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline'
import { leaveAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const shiftMonth = (ym, n) => {
  const [y, m] = ym.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}
const monthName = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })

// Who is away: one row per employee, one column per day of the month
const LeaveCalendarTab = ({ departments }) => {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7))
  const [departmentId, setDepartmentId] = useState('')
  const [includePending, setIncludePending] = useState(true)

  const { data, isLoading } = useQuery(['leave', 'calendar', month, departmentId, includePending],
    () => leaveAPI.getCalendar({ month, departmentId, includePending }), { keepPreviousData: true })
  const cal = data?.data

  const { days, rows } = useMemo(() => {
    if (!cal) return { days: [], rows: [] }
    const list = []
    for (let t = Date.parse(`${cal.first}T00:00:00Z`); t <= Date.parse(`${cal.last}T00:00:00Z`); t += 86400000) {
      const d = new Date(t)
      const ymd = d.toISOString().slice(0, 10)
      const holiday = cal.holidays.find((h) => h.date === ymd && !h.isOptional)
      list.push({ ymd, n: d.getUTCDate(), dow: d.getUTCDay(), off: cal.weeklyOff.includes(d.getUTCDay()), holiday })
    }
    const byEmp = new Map()
    for (const l of cal.leaves) {
      const row = byEmp.get(l.employee.id) || { employee: l.employee, leaves: [] }
      row.leaves.push(l)
      byEmp.set(l.employee.id, row)
    }
    return { days: list, rows: [...byEmp.values()].sort((a, b) => a.employee.firstName.localeCompare(b.employee.firstName)) }
  }, [cal])

  const leaveOn = (row, ymd) => row.leaves.find((l) => l.startDate <= ymd && l.endDate >= ymd)
  const awayCount = (d) => (d.off || d.holiday ? 0 : rows.filter((r) => { const l = leaveOn(r, d.ymd); return l && l.status === 'APPROVED' }).length)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => setMonth(shiftMonth(month, -1))} className="p-2 rounded-md hover:bg-gray-100" aria-label="Previous month"><ChevronLeftIcon className="h-5 w-5" /></button>
          <span className="min-w-[9rem] text-center text-sm font-medium text-gray-900">{monthName(month)}</span>
          <button type="button" onClick={() => setMonth(shiftMonth(month, 1))} className="p-2 rounded-md hover:bg-gray-100" aria-label="Next month"><ChevronRightIcon className="h-5 w-5" /></button>
        </div>
        <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className="px-3 py-2 border border-gray-300 rounded-md text-sm" aria-label="Department">
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <label className="inline-flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={includePending} onChange={(e) => setIncludePending(e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
          Show pending requests
        </label>
        <div className="flex items-center gap-3 text-xs text-gray-600 ml-auto">
          <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-indigo-500" /> Approved</span>
          <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-amber-300" /> Pending</span>
          <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm bg-gray-200" /> Off / holiday</span>
        </div>
      </div>

      {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : rows.length === 0 ? (
        <p className="py-16 text-center text-sm text-gray-500 bg-white rounded-lg border border-gray-200">Nobody is on leave in {monthName(month)}.</p>
      ) : (
        <div className="bg-white rounded-lg border border-gray-200 overflow-x-auto">
          <table className="text-xs border-collapse">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-white px-3 py-2 text-left font-medium text-gray-600 min-w-[11rem] border-b border-gray-200">Employee</th>
                {days.map((d) => (
                  <th key={d.ymd} title={d.holiday?.name}
                    className={`w-7 px-0 py-1 text-center font-medium border-b border-gray-200 ${d.off || d.holiday ? 'bg-gray-100 text-gray-400' : 'text-gray-600'}`}>
                    <div>{'SMTWTFS'[d.dow]}</div><div>{d.n}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.employee.id} className="border-b border-gray-100">
                  <td className="sticky left-0 z-10 bg-white px-3 py-1.5">
                    <div className="font-medium text-gray-900">{r.employee.firstName} {r.employee.lastName}</div>
                    <div className="text-gray-500">{r.employee.department?.name || '—'}</div>
                  </td>
                  {days.map((d) => {
                    const l = leaveOn(r, d.ymd)
                    const off = d.off || d.holiday
                    const cls = l && !off ? (l.status === 'APPROVED' ? 'bg-indigo-500' : 'bg-amber-300') : off ? 'bg-gray-100' : ''
                    return <td key={d.ymd} className={`h-8 border-l border-white ${cls}`} title={l ? `${l.policy.name} (${l.status.toLowerCase()}) ${l.startDate} to ${l.endDate}` : d.holiday?.name || ''} />
                  })}
                </tr>
              ))}
              <tr className="bg-gray-50">
                <td className="sticky left-0 z-10 bg-gray-50 px-3 py-1.5 font-medium text-gray-600">Away (approved)</td>
                {days.map((d) => <td key={d.ymd} className="text-center text-gray-700 tabular-nums">{awayCount(d) || ''}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default LeaveCalendarTab
