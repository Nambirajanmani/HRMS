import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from 'react-query'
import {
  CheckCircleIcon, ClockIcon, CalendarDaysIcon, UserGroupIcon, CakeIcon, TrophyIcon, ExclamationTriangleIcon, ChartBarIcon
} from '@heroicons/react/24/outline'
import { teamAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const fmt = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })
const range = (a, b) => (a === b ? fmt(a) : `${fmt(a)} – ${fmt(b)}`)

const Tile = ({ label, value, sub, to }) => {
  const body = (
    <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4 h-full hover:border-indigo-300 transition">
      <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-gray-900 tabular-nums">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
    </div>
  )
  return to ? <Link to={to} className="block">{body}</Link> : body
}

// Daily team attendance % this month: one series, thin bars, hover for the day's numbers
const Trend = ({ trend }) => {
  const [hover, setHover] = useState(null)
  if (!trend.length) return <p className="text-sm text-gray-500 py-8 text-center">No working days yet this month.</p>
  const W = 600, H = 140, pad = 24
  const bw = Math.max(4, Math.min(24, (W - pad) / trend.length - 3))
  const step = (W - pad) / trend.length
  const y = (p) => H - 16 - ((p ?? 0) / 100) * (H - 28)
  const h = hover != null ? trend[hover] : null
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-40" role="img" aria-label="Team attendance percentage per working day this month">
        {[0, 50, 100].map((g) => (
          <g key={g}>
            <line x1={pad} x2={W} y1={y(g)} y2={y(g)} stroke="currentColor" className="text-gray-100" strokeWidth="1" />
            <text x={0} y={y(g) + 3} className="fill-gray-400" fontSize="9">{g}%</text>
          </g>
        ))}
        {trend.map((d, i) => {
          const x = pad + i * step + (step - bw) / 2
          return (
            <g key={d.date} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad + i * step} y={0} width={step} height={H} fill="transparent" />
              <rect x={x} y={y(d.percent)} width={bw} height={Math.max(0, H - 16 - y(d.percent))} rx="3"
                className={hover === i ? 'fill-indigo-700' : 'fill-indigo-500'} />
              {(i === 0 || i === trend.length - 1 || trend.length <= 10) && (
                <text x={x + bw / 2} y={H - 3} textAnchor="middle" fontSize="9" className="fill-gray-500">{Number(d.date.slice(8))}</text>
              )}
            </g>
          )
        })}
      </svg>
      {h && (
        <div className="absolute top-0 right-0 bg-white border border-gray-200 shadow rounded-md px-3 py-2 text-xs text-gray-700 pointer-events-none">
          <p className="font-medium text-gray-900">{fmt(h.date)} · {h.percent ?? '—'}%</p>
          <p>Attended {h.attended} · Late {h.late} · On leave {h.onLeave} · Absent {h.absent}</p>
        </div>
      )}
    </div>
  )
}

const EVENT = {
  BIRTHDAY: [CakeIcon, (e) => `${e.name}'s birthday`],
  ANNIVERSARY: [TrophyIcon, (e) => `${e.name}: ${e.years} year${e.years === 1 ? '' : 's'} with us`],
  PROBATION_END: [ExclamationTriangleIcon, (e) => `${e.name}'s probation ${e.overdue ? 'ended' : 'ends'} — share feedback with HR`]
}

const TeamDashboard = () => {
  const { data, isLoading, error } = useQuery('team-dashboard', teamAPI.dashboard, { refetchInterval: 5 * 60 * 1000 })
  const d = data?.data
  if (isLoading) return <div className="py-24 flex justify-center"><LoadingSpinner /></div>
  if (error || !d) return <p className="text-sm text-red-600">{error?.message || 'Could not load the dashboard'}</p>

  const working = d.dayType === 'WORKING'
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Team dashboard</h1>
          <p className="mt-1 text-sm text-gray-600">{new Date(`${d.date}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })} · {d.teamSize} {d.teamSize === 1 ? 'person' : 'people'} in your team{!working && ` · ${d.dayType === 'HOLIDAY' ? 'holiday' : 'weekly off'}`}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/team/leave" className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700"><CheckCircleIcon className="h-4 w-4" />Approve leave</Link>
          <Link to="/team/attendance" className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"><UserGroupIcon className="h-4 w-4" />Team attendance</Link>
          <Link to="/user/time" className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"><ClockIcon className="h-4 w-4" />Mark my attendance</Link>
          <Link to="/user/leave" className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"><CalendarDaysIcon className="h-4 w-4" />Apply leave</Link>
        </div>
      </div>

      {d.teamSize === 0 && (
        <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">Nobody reports to you yet. HR sets reporting lines on each employee's record.</div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Tile label="Present" value={working ? d.today.present : '—'} sub={working && d.today.workFromHome ? `${d.today.workFromHome} from home` : undefined} to="/team/attendance" />
        <Tile label="Late" value={working ? d.today.late : '—'} to="/team/attendance" />
        <Tile label="On leave" value={d.today.onLeave} to="/team/calendar" />
        <Tile label="Not in yet / absent" value={working ? d.today.notCheckedIn + d.today.absent : '—'} to="/team/attendance" />
        <Tile label="Waiting for you" value={d.pending.total} sub={`${d.pending.leave} leave · ${d.pending.attendance} attendance${d.pending.cancellations ? ` · ${d.pending.cancellations} cancel` : ''}`} to="/team/leave" />
      </div>

      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white rounded-lg border border-gray-200 shadow-sm p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-gray-900 flex items-center gap-1.5"><ChartBarIcon className="h-4 w-4 text-gray-400" />Attendance this month</h2>
            <p className="text-xs text-gray-500">{d.monthToDate.percent ?? '—'}% overall · {d.monthToDate.late} late · {d.monthToDate.absent} absent</p>
          </div>
          <Trend trend={d.trend} />
          <p className="mt-1 text-xs text-gray-500">Approved leave counts as attended. <Link to="/team/reports" className="text-indigo-600 hover:underline">Open team reports</Link></p>
        </div>

        <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
          <h2 className="text-sm font-semibold text-gray-900">Coming up (30 days)</h2>
          {d.events.length === 0 ? <p className="mt-2 text-sm text-gray-500">No birthdays, anniversaries or probation dates.</p> : (
            <ul className="mt-2 space-y-2">
              {d.events.map((e, i) => {
                const [Icon, text] = EVENT[e.type]
                return (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${e.type === 'PROBATION_END' ? 'text-amber-600' : 'text-gray-400'}`} aria-hidden="true" />
                    <span className="flex-1 text-gray-800">{text(e)}</span>
                    <span className="text-xs text-gray-500 shrink-0">{fmt(e.date)}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-900">Leave in the next 14 days</h2>
          <Link to="/team/calendar" className="text-xs text-indigo-600 hover:underline">Team calendar</Link>
        </div>
        {d.upcomingLeave.length === 0 ? <p className="mt-2 text-sm text-gray-500">Nobody is away.</p> : (
          <ul className="mt-2 divide-y divide-gray-100">
            {d.upcomingLeave.map((l) => (
              <li key={l.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-gray-900">{l.name}</span>
                <span className="text-gray-600">{l.policy} · {range(l.from, l.to)} · {l.days}d
                  {l.status === 'PENDING' && <span className="ml-2 text-xs px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">pending</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export default TeamDashboard
