import { useMemo, useState } from 'react'
import { useQuery } from 'react-query'
import { ChevronLeftIcon, ChevronRightIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { teamAPI, leaveAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const thisMonth = () => new Date().toLocaleDateString('en-CA').slice(0, 7)
const shift = (month, by) => {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + by, 1))
  return d.toISOString().slice(0, 7)
}
const monthLabel = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// Who in my team is away, day by day. Approved leave is solid, pending is outlined.
const TeamCalendar = () => {
  const [month, setMonth] = useState(thisMonth())
  const [policyId, setPolicyId] = useState('')
  const [employeeId, setEmployeeId] = useState('')
  const [selected, setSelected] = useState(null)

  const { data, isLoading } = useQuery(['team-calendar', month, policyId, employeeId],
    () => teamAPI.calendar({ month, policyId: policyId || undefined, employeeId: employeeId || undefined }), { keepPreviousData: true })
  const { data: teamRes } = useQuery(['team-members', '', ''], () => teamAPI.members({}), { staleTime: 5 * 60 * 1000 })
  const { data: policyRes } = useQuery('leave-policies-active', () => leaveAPI.getPolicies({ isActive: 'true', limit: 100 }), { staleTime: 10 * 60 * 1000 })
  const cal = data?.data
  const members = teamRes?.data?.members || []
  const policies = policyRes?.data?.policies || (Array.isArray(policyRes?.data) ? policyRes.data : [])

  // Monday-first grid with blanks before the 1st
  const cells = useMemo(() => {
    if (!cal) return []
    const keys = Object.keys(cal.days).sort()
    const lead = (new Date(`${keys[0]}T00:00:00Z`).getUTCDay() + 6) % 7
    return [...Array(lead).fill(null), ...keys]
  }, [cal])
  const clash = new Set(cal?.clashDays || [])
  const today = new Date().toLocaleDateString('en-CA')
  const sel = selected && cal?.days[selected]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Team calendar</h1>
        <p className="mt-1 text-sm text-gray-600">Approved and pending leave in your team. Days are marked when more than {cal?.threshold ?? 2} people are away — a warning only; nothing is blocked.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous month" onClick={() => setMonth(shift(month, -1))} className="p-2 rounded-md border border-gray-300 hover:bg-gray-50"><ChevronLeftIcon className="h-4 w-4" /></button>
          <span className="w-40 text-center text-sm font-medium text-gray-900">{monthLabel(month)}</span>
          <button type="button" aria-label="Next month" onClick={() => setMonth(shift(month, 1))} className="p-2 rounded-md border border-gray-300 hover:bg-gray-50"><ChevronRightIcon className="h-4 w-4" /></button>
        </div>
        <select aria-label="Team member" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className={inputClass}>
          <option value="">Everyone</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.firstName} {m.lastName}</option>)}
        </select>
        <select aria-label="Leave type" value={policyId} onChange={(e) => setPolicyId(e.target.value)} className={inputClass}>
          <option value="">All leave types</option>
          {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>

      {isLoading || !cal ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : (
        <div className="grid lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white rounded-lg border border-gray-200 shadow-sm p-3">
            <div className="grid grid-cols-7 gap-1 text-xs font-medium text-gray-500 mb-1">
              {WEEKDAYS.map((d) => <div key={d} className="text-center py-1">{d}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {cells.map((d, i) => {
                if (!d) return <div key={`b${i}`} />
                const day = cal.days[d]
                const off = day.holiday || day.weeklyOff
                return (
                  <button key={d} type="button" onClick={() => setSelected(d)}
                    className={`min-h-[4.5rem] rounded-md border p-1 text-left align-top transition ${selected === d ? 'ring-2 ring-indigo-500' : ''} ${clash.has(d) ? 'border-amber-400 bg-amber-50' : off ? 'border-gray-100 bg-gray-50' : 'border-gray-200 hover:bg-gray-50'}`}>
                    <div className="flex items-center justify-between">
                      <span className={`text-xs ${d === today ? 'font-bold text-indigo-700' : off ? 'text-gray-400' : 'text-gray-700'}`}>{Number(d.slice(8))}</span>
                      {clash.has(d) && <ExclamationTriangleIcon className="h-3.5 w-3.5 text-amber-600" aria-label="Many away" />}
                    </div>
                    {day.holiday && <div className="text-[10px] leading-tight text-gray-500 truncate">{day.holiday}</div>}
                    <div className="mt-0.5 space-y-0.5">
                      {day.away.slice(0, 2).map((a, k) => (
                        <div key={k} className={`text-[10px] leading-tight truncate rounded px-1 ${a.status === 'APPROVED' ? 'bg-indigo-100 text-indigo-800' : 'border border-dashed border-indigo-300 text-indigo-700'}`}>{a.name.split(' ')[0]}</div>
                      ))}
                      {day.away.length > 2 && <div className="text-[10px] text-gray-500">+{day.away.length - 2} more</div>}
                    </div>
                  </button>
                )
              })}
            </div>
            <div className="mt-3 flex flex-wrap gap-4 text-xs text-gray-600">
              <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded bg-indigo-100" /> Approved</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded border border-dashed border-indigo-300" /> Pending</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded bg-amber-50 border border-amber-400" /> Many away</span>
              <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded bg-gray-50 border border-gray-200" /> Holiday / weekly off</span>
            </div>
          </div>

          <div className="space-y-4">
            <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
              <h2 className="text-sm font-semibold text-gray-900">{selected ? new Date(`${selected}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : 'Choose a day'}</h2>
              {sel && (
                <div className="mt-2 text-sm">
                  {sel.holiday && <p className="text-gray-600">Holiday: {sel.holiday}</p>}
                  {sel.weeklyOff && !sel.holiday && <p className="text-gray-600">Weekly off</p>}
                  {sel.away.length === 0 ? <p className="text-gray-500">Nobody away.</p> : (
                    <ul className="mt-1 space-y-1">
                      {sel.away.map((a, k) => (
                        <li key={k} className="flex justify-between gap-2"><span className="text-gray-900">{a.name}</span><span className="text-gray-500 text-xs">{a.type}{a.status === 'PENDING' ? ' · pending' : ''}</span></li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2 text-xs text-gray-500">{sel.away.length} of {cal.teamSize} away</p>
                </div>
              )}
            </div>
            <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
              <h2 className="text-sm font-semibold text-gray-900">Leave this month</h2>
              {cal.leaves.length === 0 ? <p className="mt-2 text-sm text-gray-500">No leave this month.</p> : (
                <ul className="mt-2 divide-y divide-gray-100 text-sm">
                  {cal.leaves.map((l) => (
                    <li key={l.id} className="py-1.5">
                      <span className="text-gray-900">{l.name}</span>
                      <span className="block text-xs text-gray-500">{l.policy.name} · {String(l.startDate).slice(0, 10)} → {String(l.endDate).slice(0, 10)} · {l.days} day{l.days === 1 ? '' : 's'}{l.status === 'PENDING' ? ` · pending (${l.stage === 'HR' ? 'with HR' : 'with manager'})` : ''}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default TeamCalendar
