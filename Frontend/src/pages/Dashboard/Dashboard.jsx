import { useQuery } from 'react-query'
import { Link } from 'react-router-dom'
import {
  UsersIcon, ClockIcon, CalendarDaysIcon, InboxStackIcon, UserPlusIcon, BanknotesIcon,
  ArrowUpIcon, ArrowDownIcon, ChevronRightIcon, ArrowPathIcon
} from '@heroicons/react/24/outline'
import { dashboardAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import { useAuth } from '../../contexts/AuthContext'
import { timeAgo, formatMoney } from '../../utils/timeAgo'
import HrPanels from './HrPanels'

// % change badge. Direction is shown by arrow + sign, never colour alone.
const Change = ({ change, label }) => {
  if (change === null || change === undefined) {
    return <p className="mt-1 text-xs text-gray-500">{label ? `No change data ${label}` : 'Nothing to compare yet'}</p>
  }
  const up = change > 0
  const flat = change === 0
  const Icon = up ? ArrowUpIcon : ArrowDownIcon
  return (
    <p className="mt-1 text-xs text-gray-500 flex items-center gap-1">
      {!flat && <Icon className={`h-3 w-3 ${up ? 'text-emerald-600' : 'text-rose-600'}`} aria-hidden="true" />}
      <span className="font-medium text-gray-700 tabular-nums">{flat ? '0%' : `${up ? '+' : ''}${change}%`}</span>
      <span>{label}</span>
    </p>
  )
}

const Tile = ({ icon: Icon, label, value, sub, children, to }) => {
  const body = (
    <div className="h-full bg-white rounded-lg border border-gray-200 shadow-sm p-5 hover:border-indigo-300 transition-colors">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium text-gray-600">{label}</p>
        <Icon className="h-5 w-5 text-gray-400" aria-hidden="true" />
      </div>
      <p className="mt-2 text-3xl font-semibold text-gray-900 tabular-nums">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
      {children}
    </div>
  )
  return to ? <Link to={to} className="block focus:outline-none focus:ring-2 focus:ring-indigo-500 rounded-lg">{body}</Link> : body
}

// Single-series horizontal bars: one hue, value labelled directly, hover shows the exact figure
const DepartmentOverview = ({ departments }) => {
  const max = Math.max(1, ...departments.map((d) => d.employees))
  const total = departments.reduce((s, d) => s + d.employees, 0)
  if (departments.length === 0) return <p className="text-sm text-gray-500">No departments yet.</p>
  return (
    <ul className="space-y-3">
      {departments.map((d) => (
        <li key={d.id || 'none'} title={`${d.name}: ${d.employees} employee${d.employees === 1 ? '' : 's'}${total ? ` (${Math.round((d.employees / total) * 100)}%)` : ''}`}>
          <div className="flex items-baseline justify-between text-sm">
            {d.id
              ? <Link to={`/departments/${d.id}`} className="text-gray-700 hover:text-indigo-700 truncate">{d.name}</Link>
              : <span className="text-gray-500 italic">{d.name}</span>}
            <span className="ml-3 tabular-nums font-medium text-gray-900">{d.employees}</span>
          </div>
          <div className="mt-1 h-2 rounded bg-gray-100">
            <div className="h-2 rounded bg-indigo-500" style={{ width: `${(d.employees / max) * 100}%`, minWidth: d.employees ? 4 : 0 }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

const Panel = ({ title, action, children }) => (
  <section className="bg-white rounded-lg border border-gray-200 shadow-sm">
    <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
      <h2 className="text-base font-semibold text-gray-900">{title}</h2>
      {action}
    </div>
    <div className="p-5">{children}</div>
  </section>
)

const ACTION_DOT = {
  CREATE: 'bg-emerald-500', APPROVE: 'bg-emerald-500', UPDATE: 'bg-indigo-500', UNLOCK: 'bg-indigo-500',
  DELETE: 'bg-rose-500', REJECT: 'bg-rose-500', LOCK: 'bg-amber-500', PASSWORD_CHANGE: 'bg-gray-400'
}

const Dashboard = () => {
  const { user, can } = useAuth()
  const { data, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useQuery('dashboard', dashboardAPI.get, {
    refetchInterval: 5 * 60 * 1000
  })
  const d = data?.data

  if (isLoading) return <div className="flex justify-center py-24"><LoadingSpinner size="lg" /></div>
  if (isError || !d) {
    return (
      <div className="py-24 text-center">
        <p className="text-gray-700">The dashboard could not be loaded.</p>
        <button type="button" onClick={() => refetch()} className="mt-3 text-sm text-indigo-600 hover:text-indigo-800">Try again</button>
      </div>
    )
  }
  const k = d.kpis
  const greetingName = user?.employee?.firstName || user?.email?.split('@')[0]
  const dayNote = k.presentToday.dayType === 'HOLIDAY' ? 'Today is a holiday' : k.presentToday.dayType === 'WEEKLY_OFF' ? 'Today is a weekly off' : null

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
          <p className="mt-1 text-sm text-gray-600">
            Welcome back{greetingName ? `, ${greetingName}` : ''}. Figures as of{' '}
            {new Date(`${d.asOf}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })} ({d.timeZone}).
          </p>
        </div>
        <button type="button" onClick={() => refetch()} disabled={isFetching}
          className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-900 disabled:opacity-50"
          title={`Last updated ${new Date(dataUpdatedAt).toLocaleTimeString()}`}>
          <ArrowPathIcon className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <Tile icon={UsersIcon} label="Employees" value={k.employees.value} to="/employees">
          <Change change={k.employees.change} label={k.employees.compareLabel} />
        </Tile>
        <Tile icon={ClockIcon} label="Present today" value={k.presentToday.value}
          sub={dayNote || `of ${k.presentToday.expected} expected · ${k.presentToday.notCheckedIn} not checked in yet`}
          to={can('attendance.view') ? '/attendance' : undefined}>
          <Change change={k.presentToday.change} label={k.presentToday.compareLabel} />
        </Tile>
        <Tile icon={CalendarDaysIcon} label="On leave today" value={k.onLeaveToday.value} to={can('leave.view') ? '/leave' : undefined} />
        <Tile icon={InboxStackIcon} label="Leave requests pending" value={k.pendingLeave.value}
          sub={k.pendingLeave.value ? 'Waiting for a decision' : 'All caught up'} to={can('leave.view') ? '/leave' : undefined} />
        <Tile icon={UserPlusIcon} label="New hires this month" value={k.newHires.value} sub={`${k.newHires.exits} exit${k.newHires.exits === 1 ? '' : 's'} this month`}>
          <Change change={k.newHires.change} label={k.newHires.compareLabel} />
        </Tile>
        {can('payroll.view') && (
          k.payroll ? (
            <Tile icon={BanknotesIcon} label={`Net payroll · ${k.payroll.month}`} value={formatMoney(k.payroll.value, d.currency)}
              sub={`${k.payroll.employees} employees · ${k.payroll.status.toLowerCase()}`} to="/payroll">
              <Change change={k.payroll.change} label={k.payroll.compareLabel} />
            </Tile>
          ) : (
            <Tile icon={BanknotesIcon} label="Net payroll" value="—" sub="No approved payroll yet" to="/payroll" />
          )
        )}
      </div>

      <HrPanels insights={d.insights} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel title="Needs attention">
          {d.pending.length === 0 ? (
            <p className="text-sm text-gray-500">Nothing is waiting for you.</p>
          ) : (
            <ul className="-my-2 divide-y divide-gray-100">
              {d.pending.map((p) => (
                <li key={p.key}>
                  <Link to={p.link} className="flex items-center justify-between gap-3 py-2.5 text-sm group">
                    <span className="text-gray-700 group-hover:text-indigo-700">{p.label}</span>
                    <span className="flex items-center gap-1">
                      <span className="inline-flex min-w-[1.75rem] justify-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 tabular-nums">{p.count}</span>
                      <ChevronRightIcon className="h-4 w-4 text-gray-400" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Employees by department" action={<span className="text-xs text-gray-500">current headcount</span>}>
          <DepartmentOverview departments={d.departmentOverview} />
        </Panel>
      </div>

      <Panel title="Recent activity" action={can('audit.view') && <Link to="/audit-log" className="text-sm text-indigo-600 hover:text-indigo-800">View audit log</Link>}>
        {d.recentActivity.length === 0 ? (
          <p className="text-sm text-gray-500">No activity recorded yet.</p>
        ) : (
          <ul className="-my-2 divide-y divide-gray-100">
            {d.recentActivity.map((a) => (
              <li key={a.id} className="flex items-start gap-3 py-2.5">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${ACTION_DOT[a.action] || 'bg-gray-400'}`} aria-hidden="true" />
                <p className="flex-1 text-sm text-gray-700"><span className="font-medium text-gray-900">{a.actor}</span> {a.description}</p>
                <time className="shrink-0 text-xs text-gray-500" dateTime={a.timestamp} title={new Date(a.timestamp).toLocaleString()}>{timeAgo(a.timestamp)}</time>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}

export default Dashboard
