import { useQuery } from 'react-query'
import { Link } from 'react-router-dom'
import { orgAPI } from '../../services/api'

const fmt = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const person = (p) => (p ? <Link to={`/employees/${p.id}`} className="text-indigo-700 hover:underline">{p.name}</Link> : <span className="text-gray-500">no manager</span>)

// Reporting-line history on the employee profile
const ManagerHistory = ({ employeeId }) => {
  const { data, isLoading } = useQuery(['manager-history', employeeId], () => orgAPI.history(employeeId))
  const rows = data?.data?.history || []
  return (
    <section className="bg-white rounded-lg border border-gray-200 p-5">
      <h3 className="text-sm font-semibold text-gray-900 mb-3">Reporting history</h3>
      {isLoading ? <p className="text-sm text-gray-500">Loading…</p> : rows.length === 0 ? (
        <p className="text-sm text-gray-500">No manager changes recorded yet.</p>
      ) : (
        <ol className="space-y-2 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap gap-x-2">
              <span className="text-gray-500 tabular-nums w-28 shrink-0">{fmt(r.effectiveDate)}</span>
              <span>{r.from ? <>{person(r.from)} → </> : null}{person(r.to)}</span>
              <span className="text-xs text-gray-500 self-center">{r.reason ? `“${r.reason}” · ` : ''}by {r.changedBy}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

export default ManagerHistory
