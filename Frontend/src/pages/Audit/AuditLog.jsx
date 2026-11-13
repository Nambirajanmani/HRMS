import { useState } from 'react'
import { useQuery } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon, ShieldCheckIcon } from '@heroicons/react/24/outline'
import { auditAPI, saveBlob } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Pagination from '../../components/UI/Pagination'
import Modal from '../../components/UI/Modal'

const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const ACTION_LABEL = {
  CREATE: 'Create', UPDATE: 'Update', DELETE: 'Delete', APPROVE: 'Approve', REJECT: 'Reject', LOCK: 'Lock',
  UNLOCK: 'Unlock', LOGIN: 'Sign in', LOGOUT: 'Sign out', PASSWORD_CHANGE: 'Password change', READ: 'View / export'
}
const ACTION_STYLE = {
  CREATE: 'bg-emerald-50 text-emerald-800', APPROVE: 'bg-emerald-50 text-emerald-800',
  DELETE: 'bg-rose-50 text-rose-800', REJECT: 'bg-rose-50 text-rose-800', LOCK: 'bg-amber-50 text-amber-800',
  UPDATE: 'bg-indigo-50 text-indigo-800', UNLOCK: 'bg-indigo-50 text-indigo-800'
}
const EMPTY = { userId: '', action: '', resource: '', from: '', to: '', search: '', includeReads: 'false' }

const show = (v) => (v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))

const EntryDetail = ({ id }) => {
  const { data, isLoading } = useQuery(['audit-entry', id], () => auditAPI.getById(id))
  const e = data?.data
  if (isLoading || !e) return <div className="py-10 flex justify-center"><LoadingSpinner /></div>
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2">
        <div><dt className="text-xs text-gray-500">When</dt><dd>{new Date(e.timestamp).toLocaleString()}</dd></div>
        <div><dt className="text-xs text-gray-500">Who</dt><dd>{e.actor}{e.actorRole ? ` (${e.actorRole.toLowerCase()})` : ''}</dd></div>
        <div><dt className="text-xs text-gray-500">What</dt><dd>{e.description}</dd></div>
        <div><dt className="text-xs text-gray-500">Record</dt><dd className="break-all">{e.resourceLabel}{e.resourceId ? ` · ${e.resourceId}` : ''}</dd></div>
        <div><dt className="text-xs text-gray-500">IP address</dt><dd>{e.ipAddress || '—'}</dd></div>
        <div><dt className="text-xs text-gray-500">Device</dt><dd className="truncate" title={e.userAgent}>{e.userAgent || '—'}</dd></div>
      </dl>
      {e.changes.length > 0 ? (
        <div className="overflow-x-auto border border-gray-200 rounded-md">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50"><tr>
              <th className="px-3 py-2 text-left font-medium text-gray-600">Field</th>
              <th className="px-3 py-2 text-left font-medium text-gray-600">Before</th>
              <th className="px-3 py-2 text-left font-medium text-gray-600">After</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-100">
              {e.changes.map((c) => (
                <tr key={c.field}>
                  <td className="px-3 py-2 font-medium text-gray-700 align-top">{c.field}</td>
                  <td className="px-3 py-2 text-gray-600 align-top break-all">{show(c.from)}</td>
                  <td className="px-3 py-2 text-gray-900 align-top break-all">{show(c.to)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-gray-500">No field changes were recorded for this entry.</p>
      )}
      <p className="text-xs text-gray-500">Audit entries can't be edited or deleted. Passwords and tokens are never stored here.</p>
    </div>
  )
}

const AuditLog = () => {
  const [filters, setFilters] = useState(EMPTY)
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState(null)
  const [exporting, setExporting] = useState(false)
  const limit = 25

  const params = Object.fromEntries(Object.entries({ ...filters, page, limit }).filter(([, v]) => v !== ''))
  const { data: metaRes } = useQuery('audit-meta', auditAPI.meta, { staleTime: 5 * 60 * 1000 })
  const meta = metaRes?.data || { actions: [], resources: [], users: [] }
  const { data, isLoading, isFetching, error } = useQuery(['audit-logs', params], () => auditAPI.list(params), { keepPreviousData: true, retry: false })
  const logs = data?.data?.logs || []
  const pagination = data?.data?.pagination

  const set = (name) => (e) => { setFilters((f) => ({ ...f, [name]: e.target.type === 'checkbox' ? String(e.target.checked) : e.target.value })); setPage(1) }
  const filtered = JSON.stringify(filters) !== JSON.stringify(EMPTY)

  const doExport = async () => {
    setExporting(true)
    try {
      const { page: _p, limit: _l, ...rest } = params
      saveBlob(await auditAPI.exportCsv(rest), `audit-log-${new Date().toISOString().slice(0, 10)}.csv`)
    } catch (err) {
      toast.error(err?.message || 'Export failed')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><ShieldCheckIcon className="h-6 w-6 text-gray-400" />Audit log</h1>
          <p className="mt-1 text-sm text-gray-600">Every change made in the system: who did it, when, and what changed. Entries are permanent.</p>
        </div>
        <button type="button" onClick={doExport} disabled={exporting}
          className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          <ArrowDownTrayIcon className="h-4 w-4 mr-1" />{exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">User
          <select className={`${inputClass} max-w-[16rem]`} value={filters.userId} onChange={set('userId')}>
            <option value="">Anyone</option>
            {meta.users.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Action
          <select className={inputClass} value={filters.action} onChange={set('action')}>
            <option value="">Any action</option>
            {meta.actions.map((a) => <option key={a} value={a}>{ACTION_LABEL[a] || a}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Record type
          <select className={inputClass} value={filters.resource} onChange={set('resource')}>
            <option value="">Any</option>
            {meta.resources.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">From
          <input type="date" className={inputClass} value={filters.from} onChange={set('from')} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">To
          <input type="date" className={inputClass} value={filters.to} onChange={set('to')} />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">Search
          <input type="search" placeholder="Email, record ID or IP" className={inputClass} value={filters.search} onChange={set('search')} />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm text-gray-700">
          <input type="checkbox" className="rounded border-gray-300 text-indigo-600" checked={filters.includeReads === 'true'} onChange={set('includeReads')} />
          Include views &amp; exports
        </label>
        {filtered && <button type="button" onClick={() => { setFilters(EMPTY); setPage(1) }} className="pb-2 text-sm text-indigo-600 hover:text-indigo-800">Clear</button>}
        {isFetching && !isLoading && <span className="pb-2 text-xs text-gray-500">Updating…</span>}
      </div>

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? (
          <div className="py-16 flex justify-center"><LoadingSpinner /></div>
        ) : error ? (
          <p className="py-16 text-center text-sm text-rose-700">{error.message || 'The audit log could not be loaded.'}</p>
        ) : logs.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">No entries match these filters.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-gray-600">When</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-gray-600">User</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-gray-600">Action</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-gray-600">Description</th>
                  <th scope="col" className="px-4 py-2 text-left font-medium text-gray-600">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {logs.map((l) => (
                  <tr key={l.id} onClick={() => setOpenId(l.id)} className="cursor-pointer hover:bg-gray-50">
                    <td className="px-4 py-2 whitespace-nowrap text-gray-600">{new Date(l.timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-gray-900">{l.actor}</td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      <span className={`inline-flex rounded px-2 py-0.5 text-xs font-medium ${ACTION_STYLE[l.action] || 'bg-gray-100 text-gray-700'}`}>{ACTION_LABEL[l.action] || l.action}</span>
                    </td>
                    <td className="px-4 py-2 text-gray-700">
                      <button type="button" className="text-left hover:text-indigo-700" onClick={(e) => { e.stopPropagation(); setOpenId(l.id) }}>{l.description}</button>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap text-gray-500">{l.ipAddress || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pagination && pagination.pages > 1 && (
          <div className="border-t border-gray-100 px-4 py-3">
            <Pagination currentPage={page} totalPages={pagination.pages} totalItems={pagination.total} itemsPerPage={limit} onPageChange={setPage} />
          </div>
        )}
      </div>

      <Modal open={!!openId} onClose={() => setOpenId(null)} title="Audit entry" size="lg">
        {openId && <EntryDetail id={openId} />}
      </Modal>
    </div>
  )
}

export default AuditLog
