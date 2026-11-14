import { Link } from 'react-router-dom'
import { UserPlusIcon, CalendarDaysIcon, ClockIcon, BanknotesIcon, CakeIcon, TrophyIcon, FlagIcon, SunIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../contexts/AuthContext'

const fmt = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const EVENT = {
  BIRTHDAY: { icon: CakeIcon, text: (e) => `${e.name}'s birthday` },
  ANNIVERSARY: { icon: TrophyIcon, text: (e) => `${e.name}: ${e.years} year${e.years === 1 ? '' : 's'} with us` },
  PROBATION_END: { icon: FlagIcon, text: (e) => `${e.name}'s probation ${e.overdue ? 'ended (confirm or extend)' : 'ends'}` },
  HOLIDAY: { icon: SunIcon, text: (e) => `Holiday: ${e.name}` }
}

const Box = ({ title, action, children }) => (
  <section className="bg-white rounded-lg border border-gray-200 shadow-sm">
    <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
      <h2 className="text-base font-semibold text-gray-900">{title}</h2>
      {action}
    </div>
    <div className="p-5">{children}</div>
  </section>
)

const Stat = ({ label, value, tone = 'text-gray-900' }) => (
  <div className="rounded-md bg-gray-50 px-3 py-2">
    <div className="text-xs text-gray-500">{label}</div>
    <div className={`text-xl font-semibold tabular-nums ${tone}`}>{value}</div>
  </div>
)

// HR work view: quick actions, headcount, attendance today, this month, upcoming events
const HrPanels = ({ insights }) => {
  const { can } = useAuth()
  if (!insights) return null
  const { headcount, attendanceToday: a, thisMonth, upcoming } = insights
  const actions = [
    ['employees.create', '/employees/create', 'Add employee', UserPlusIcon],
    ['leave.approve', '/leave', 'Approve leave', CalendarDaysIcon],
    ['attendance.manage', '/attendance', 'Correct attendance', ClockIcon],
    ['payroll.manage', '/payroll', 'Run payroll', BanknotesIcon]
  ].filter(([p]) => can(p))

  return (
    <div className="space-y-6">
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="Quick actions">
          {actions.map(([, to, label, Icon]) => (
            <Link key={to + label} to={to} className="inline-flex items-center gap-2 px-3 py-2 rounded-md border border-gray-300 bg-white text-sm text-gray-700 hover:bg-gray-50 hover:border-indigo-300">
              <Icon className="h-4 w-4 text-indigo-600" aria-hidden="true" /> {label}
            </Link>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Box title="Headcount">
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Current employees" value={headcount.total} />
            <Stat label="Active" value={headcount.active} />
            <Stat label="On probation" value={headcount.probation} />
            <Stat label="On leave today" value={headcount.onLeaveToday} />
          </div>
        </Box>
        <Box title="Attendance today" action={<Link to="/attendance" className="text-sm text-indigo-600 hover:text-indigo-800">Open</Link>}>
          {a.dayType !== 'WORKING' ? <p className="text-sm text-gray-500">{a.dayType === 'HOLIDAY' ? 'Today is a holiday.' : 'Today is a weekly off.'}</p> : (
            <div className="grid grid-cols-3 gap-3">
              <Stat label="Present" value={a.present} />
              <Stat label="Late" value={a.late} tone={a.late ? 'text-amber-700' : 'text-gray-900'} />
              <Stat label="Half day" value={a.halfDay} />
              <Stat label="Absent" value={a.absent} tone={a.absent ? 'text-red-700' : 'text-gray-900'} />
              <Stat label="On leave" value={a.onLeave} />
              <Stat label="Not in yet" value={a.notCheckedIn} />
            </div>
          )}
        </Box>
        <Box title="This month">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Joining ({thisMonth.joiners.length})</h3>
          {thisMonth.joiners.length === 0 ? <p className="text-sm text-gray-500 mb-3">Nobody yet.</p> : (
            <ul className="mb-3 text-sm space-y-1">{thisMonth.joiners.slice(0, 5).map((j) => <li key={j.id}><Link to={`/employees/${j.id}`} className="text-gray-800 hover:text-indigo-700">{j.name}</Link> <span className="text-gray-500">· {fmt(j.date)}</span></li>)}</ul>
          )}
          <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Leaving ({thisMonth.leaving.length})</h3>
          {thisMonth.leaving.length === 0 ? <p className="text-sm text-gray-500">Nobody.</p> : (
            <ul className="text-sm space-y-1">{thisMonth.leaving.slice(0, 5).map((l) => <li key={l.id}><Link to={`/employees/${l.id}`} className="text-gray-800 hover:text-indigo-700">{l.name}</Link> <span className="text-gray-500">· {fmt(l.date)} · {l.status}</span></li>)}</ul>
          )}
        </Box>
      </div>

      <Box title="Coming up (30 days)" action={<Link to="/onboarding" className="text-sm text-indigo-600 hover:text-indigo-800">Onboarding & exits</Link>}>
        {upcoming.length === 0 ? <p className="text-sm text-gray-500">No birthdays, anniversaries, probation ends or holidays in the next 30 days.</p> : (
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2">
            {upcoming.map((e, i) => {
              const meta = EVENT[e.type]
              const Icon = meta.icon
              const body = <span className="text-sm text-gray-800">{meta.text(e)}</span>
              return (
                <li key={`${e.type}-${e.id || e.name}-${i}`} className="flex items-center gap-3">
                  <Icon className={`h-4 w-4 shrink-0 ${e.overdue ? 'text-red-600' : 'text-gray-400'}`} aria-hidden="true" />
                  <span className="w-24 shrink-0 text-xs text-gray-500 tabular-nums">{fmt(e.date)}</span>
                  {e.id ? <Link to={`/employees/${e.id}`} className="hover:text-indigo-700">{body}</Link> : body}
                </li>
              )
            })}
          </ul>
        )}
      </Box>
    </div>
  )
}

export default HrPanels
