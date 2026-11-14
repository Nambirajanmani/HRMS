import { useQuery } from 'react-query'
import { Link } from 'react-router-dom'
import { lifecycleAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const fmt = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—')
const EXIT = { RESIGNATION: 'Resignation', TERMINATION: 'Termination', RETIREMENT: 'Retirement', END_OF_CONTRACT: 'End of contract', OTHER: 'Other' }

const Section = ({ title, count, empty, children }) => (
  <section className="bg-white rounded-lg border border-gray-200 shadow-sm">
    <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
      <h2 className="text-base font-semibold text-gray-900">{title}</h2>
      <span className="text-sm text-gray-500 tabular-nums">{count}</span>
    </div>
    {count === 0 ? <p className="px-5 py-8 text-sm text-gray-500 text-center">{empty}</p> : <ul className="divide-y divide-gray-100">{children}</ul>}
  </section>
)

const Bar = ({ percent }) => (
  <div className="w-28 h-2 rounded bg-gray-100" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
    <div className="h-2 rounded bg-indigo-500" style={{ width: `${percent}%` }} />
  </div>
)

const Person = ({ p, children }) => (
  <li className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1">
    <Link to={`/employees/${p.id}`} className="min-w-[12rem] flex-1">
      <span className="block text-sm font-medium text-gray-900 hover:text-indigo-700">{p.name}</span>
      <span className="block text-xs text-gray-500">{p.employeeId}{p.department?.name ? ` · ${p.department.name}` : ''}</span>
    </Link>
    {children}
  </li>
)

// HR overview: onboarding not finished, people leaving, probation ending, documents expiring
const Lifecycle = () => {
  const { data, isLoading, error } = useQuery('lifecycle-overview', lifecycleAPI.overview)
  if (isLoading) return <div className="flex justify-center py-24"><LoadingSpinner size="lg" /></div>
  if (error) return <p className="py-16 text-center text-sm text-red-700">{error.message || 'Could not load.'}</p>
  const d = data.data

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Onboarding & exits</h1>
        <p className="mt-1 text-sm text-gray-600">New joiners still being set up, people leaving, probations ending and documents expiring in the next 30 days. Open a person to work through their checklist.</p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Section title="Onboarding in progress" count={d.onboarding.length} empty="Everyone who joined is fully set up.">
          {d.onboarding.map((p) => (
            <Person key={p.id} p={p}>
              <span className="text-xs text-gray-500">joined {fmt(p.hireDate)}</span>
              <Bar percent={p.percent} />
              <span className="w-full text-xs text-gray-600">Waiting: {p.pendingItems.join(' · ')}</span>
            </Person>
          ))}
        </Section>

        <Section title="Leaving" count={d.offboarding.length} empty="Nobody is serving notice.">
          {d.offboarding.map((p) => (
            <Person key={p.id} p={p}>
              <span className="text-xs text-gray-600">{EXIT[p.exitType] || 'Exit'} · last day <strong>{fmt(p.plannedExitDate)}</strong></span>
              <Bar percent={p.percent} />
              {p.pendingItems.length > 0 && <span className="w-full text-xs text-gray-600">Waiting: {p.pendingItems.join(' · ')}</span>}
            </Person>
          ))}
        </Section>

        <Section title="Probation ending (30 days)" count={d.probation.length} empty="No probation ends in the next 30 days.">
          {d.probation.map((p) => (
            <Person key={p.id} p={p}>
              <span className={`text-xs ${p.overdue ? 'text-red-700 font-medium' : 'text-gray-600'}`}>{p.overdue ? 'overdue since' : 'ends'} {fmt(p.probationEndDate)}</span>
            </Person>
          ))}
        </Section>

        <Section title="Documents expiring (30 days)" count={d.documents.length} empty="No documents expire in the next 30 days.">
          {d.documents.map((doc) => (
            <li key={doc.id} className="px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1">
              <Link to={`/employees/${doc.employee.id}`} className="min-w-[12rem] flex-1">
                <span className="block text-sm font-medium text-gray-900 hover:text-indigo-700">{doc.title}</span>
                <span className="block text-xs text-gray-500">{doc.employee.firstName} {doc.employee.lastName} · {doc.employee.employeeId}</span>
              </Link>
              <span className={`text-xs ${doc.expired ? 'text-red-700 font-medium' : 'text-amber-700'}`}>{doc.expired ? 'expired' : 'expires'} {fmt(doc.expiresAt)}</span>
            </li>
          ))}
        </Section>
      </div>
    </div>
  )
}

export default Lifecycle
