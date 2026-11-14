import { useEffect, useMemo, useState } from 'react'
import { useQuery } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon, DocumentChartBarIcon } from '@heroicons/react/24/outline'
import { reportsAPI, departmentAPI, leaveAPI, saveBlob } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import { formatMoney } from '../../utils/timeAgo'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const STATUS_OPTIONS = [
  ['WORKING', 'Current employees'], ['ALL', 'Everyone'], ['ACTIVE', 'Active'], ['PROBATION', 'Probation'],
  ['ON_LEAVE', 'On leave'], ['INACTIVE', 'Inactive'], ['TERMINATED', 'Exited']
]
const TYPE_OPTIONS = [['FULL_TIME', 'Full time'], ['PART_TIME', 'Part time'], ['CONTRACT', 'Contract'], ['INTERN', 'Intern'], ['CONSULTANT', 'Consultant']]
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const PAGE = 100

const formatCell = (value, type, currency) => {
  if (value === null || value === undefined || value === '') return '—'
  if (type === 'money') return formatMoney(value, currency)
  if (type === 'percent') return `${value}%`
  if (type === 'date') return new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  if (type === 'number') return Number(value).toLocaleString()
  return value
}

const Filter = ({ name, value, onChange, departments, policies }) => {
  const set = (v) => onChange(name, v)
  const label = (text, control) => (
    <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">{text}{control}</label>
  )
  const thisYear = new Date().getFullYear()
  switch (name) {
    case 'departmentId':
      return label('Department', (
        <select className={inputClass} value={value || ''} onChange={(e) => set(e.target.value)}>
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      ))
    case 'policyId':
      return label('Leave type', (
        <select className={inputClass} value={value || ''} onChange={(e) => set(e.target.value)}>
          <option value="">All leave types</option>
          {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      ))
    case 'employmentStatus':
      return label('Status', (
        <select className={inputClass} value={value || 'WORKING'} onChange={(e) => set(e.target.value)}>
          {STATUS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      ))
    case 'employmentType':
      return label('Employment type', (
        <select className={inputClass} value={value || ''} onChange={(e) => set(e.target.value)}>
          <option value="">All types</option>
          {TYPE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      ))
    case 'month':
      return label('Month', <input type="month" className={inputClass} value={value || ''} onChange={(e) => set(e.target.value)} />)
    case 'year':
      return label('Year', (
        <select className={inputClass} value={value || thisYear} onChange={(e) => set(e.target.value)}>
          {Array.from({ length: 6 }, (_, i) => thisYear + 1 - i).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      ))
    case 'days':
      return label('Within the next', (
        <select className={inputClass} value={value || 30} onChange={(e) => set(e.target.value)}>
          {[7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>{n} days</option>)}
        </select>
      ))
    case 'from':
      return label('From', <input type="date" className={inputClass} value={value || ''} onChange={(e) => set(e.target.value)} />)
    case 'to':
      return label('To', <input type="date" className={inputClass} value={value || ''} onChange={(e) => set(e.target.value)} />)
    default:
      return null
  }
}

// Payroll register filters by year + optional month number
const PayrollMonthFilter = ({ value, onChange }) => (
  <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Month
    <select className={inputClass} value={value || ''} onChange={(e) => onChange('month', e.target.value)}>
      <option value="">Whole year</option>
      {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
    </select>
  </label>
)

const Reports = () => {
  const [key, setKey] = useState(null)
  const [filters, setFilters] = useState({})
  const [shown, setShown] = useState(PAGE)
  const [exporting, setExporting] = useState(false)

  const { data: listRes, isLoading: listLoading } = useQuery('reports-list', reportsAPI.list, { staleTime: 5 * 60 * 1000 })
  const reports = listRes?.data?.reports || []
  const current = reports.find((r) => r.key === key)

  const { data: deptRes } = useQuery(['departments', 'report-filter'], () => departmentAPI.getAll({ limit: 100 }), { staleTime: 5 * 60 * 1000 })
  const { data: polRes } = useQuery(['leave-policies', 'report-filter'], () => leaveAPI.getPolicies({ limit: 100 }), { staleTime: 5 * 60 * 1000, enabled: key === 'leave' })
  const departments = deptRes?.data?.departments || []
  const policies = polRes?.data?.policies || []

  useEffect(() => { if (!key && reports.length) setKey(reports[0].key) }, [reports, key])
  useEffect(() => { if (current) { setFilters(current.defaults || {}); setShown(PAGE) } }, [current])

  const params = useMemo(() => Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v !== undefined && v !== null)), [filters])
  const { data: runRes, isLoading, isFetching, error } = useQuery(['report', key, params], () => reportsAPI.run(key, params), {
    enabled: !!current, keepPreviousData: true, retry: false
  })
  const result = runRes?.data?.key === key ? runRes.data : null

  const onFilter = (name, value) => { setFilters((f) => ({ ...f, [name]: value })); setShown(PAGE) }

  const doExport = async () => {
    setExporting(true)
    try {
      const blob = await reportsAPI.exportCsv(key, params)
      saveBlob(blob, `${key}-${new Date().toISOString().slice(0, 10)}.csv`)
    } catch (err) {
      toast.error(err?.message || 'Export failed')
    } finally {
      setExporting(false)
    }
  }

  if (listLoading) return <div className="flex justify-center py-24"><LoadingSpinner size="lg" /></div>

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Reports</h1>
        <p className="mt-1 text-sm text-gray-600">Pick a report, adjust the filters, and export exactly what you see to CSV.</p>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist">
        {reports.map((r) => (
          <button key={r.key} type="button" role="tab" aria-selected={r.key === key} onClick={() => setKey(r.key)}
            className={`px-3 py-2 rounded-md text-sm border ${r.key === key ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
            {r.title}
          </button>
        ))}
      </div>

      {current && (
        <section className="bg-white rounded-lg border border-gray-200 shadow-sm">
          <div className="p-5 border-b border-gray-100 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2"><DocumentChartBarIcon className="h-5 w-5 text-gray-400" />{current.title}</h2>
                <p className="text-sm text-gray-600">{current.description}</p>
              </div>
              <button type="button" onClick={doExport} disabled={exporting || !result}
                className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                <ArrowDownTrayIcon className="h-4 w-4 mr-1" />{exporting ? 'Exporting…' : 'Export CSV'}
              </button>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              {current.filters.map((f) => (
                f === 'month' && key === 'payroll'
                  ? <PayrollMonthFilter key={f} value={filters.month} onChange={onFilter} />
                  : <Filter key={f} name={f} value={filters[f]} onChange={onFilter} departments={departments} policies={policies} />
              ))}
              {isFetching && <span className="pb-2 text-xs text-gray-500">Updating…</span>}
            </div>
          </div>

          {error ? (
            <p className="p-8 text-center text-sm text-rose-700">{error.message || 'The report could not be generated.'}</p>
          ) : isLoading || !result ? (
            <div className="py-16 flex justify-center"><LoadingSpinner /></div>
          ) : (
            <>
              <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-px bg-gray-100 border-b border-gray-100">
                {result.summary.map((s) => (
                  <div key={s.label} className="bg-white px-5 py-3" title={s.hint}>
                    <dt className="text-xs text-gray-500">{s.label}</dt>
                    <dd className="text-lg font-semibold text-gray-900 tabular-nums">{s.type === 'money' ? formatMoney(s.value, result.currency) : s.value}</dd>
                  </div>
                ))}
              </dl>
              {result.note && <p className="px-5 py-2 text-xs text-gray-600 bg-gray-50 border-b border-gray-100">{result.note}</p>}
              {result.rows.length === 0 ? (
                <p className="py-16 text-center text-sm text-gray-500">No rows match these filters.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        {result.columns.map((c) => (
                          <th key={c.key} scope="col" className={`px-4 py-2 font-medium text-gray-600 whitespace-nowrap ${['number', 'money', 'percent'].includes(c.type) ? 'text-right' : 'text-left'}`}>{c.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {result.rows.slice(0, shown).map((r, i) => (
                        // eslint-disable-next-line react/no-array-index-key
                        <tr key={i} className="hover:bg-gray-50">
                          {result.columns.map((c) => (
                            <td key={c.key} className={`px-4 py-2 whitespace-nowrap ${['number', 'money', 'percent'].includes(c.type) ? 'text-right tabular-nums' : 'text-gray-800'}`}>
                              {formatCell(r[c.key], c.type, result.currency)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="px-5 py-3 text-xs text-gray-500 flex items-center justify-between border-t border-gray-100">
                    <span>Showing {Math.min(shown, result.rows.length)} of {result.rows.length} rows. The export always includes every row.</span>
                    {shown < result.rows.length && (
                      <button type="button" onClick={() => setShown((s) => s + PAGE)} className="text-indigo-600 hover:text-indigo-800">Show more</button>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  )
}

export default Reports
