import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { ChevronRightIcon, ChevronDownIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { orgAPI, departmentAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// One person and (when expanded) their team
const Node = ({ node, childrenOf, depth, expanded, toggle, canEdit, onReassign }) => {
  const kids = childrenOf.get(node.id) || []
  const open = expanded.has(node.id)
  return (
    <li>
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-3 rounded-md hover:bg-gray-50 ${node.outside ? 'opacity-60' : ''}`} style={{ paddingLeft: `${depth * 1.25 + 0.5}rem` }}>
        {kids.length ? (
          <button type="button" onClick={() => toggle(node.id)} className="p-0.5 text-gray-500 hover:text-gray-900" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${node.name}'s team`}>
            {open ? <ChevronDownIcon className="h-4 w-4" /> : <ChevronRightIcon className="h-4 w-4" />}
          </button>
        ) : <span className="w-5" aria-hidden="true" />}
        <Link to={`/employees/${node.id}`} className="text-sm font-medium text-gray-900 hover:text-indigo-700">{node.name}</Link>
        <span className="text-xs text-gray-500">
          {[node.title, node.department?.name, node.heads.length ? `Head of ${node.heads.join(', ')}` : null].filter(Boolean).join(' · ')}
        </span>
        {node.directReports > 0 && <span className="text-xs text-gray-500">{node.directReports} direct report{node.directReports === 1 ? '' : 's'}</span>}
        {canEdit && kids.length > 0 && (
          <button type="button" onClick={() => onReassign(node, kids)} className="ml-auto text-xs text-indigo-600 hover:text-indigo-800">Reassign team</button>
        )}
      </div>
      {open && kids.length > 0 && (
        <ul>{kids.map((k) => <Node key={k.id} node={k} childrenOf={childrenOf} depth={depth + 1} expanded={expanded} toggle={toggle} canEdit={canEdit} onReassign={onReassign} />)}</ul>
      )}
    </li>
  )
}

const OrgChart = () => {
  const { can } = useAuth()
  const queryClient = useQueryClient()
  const canEdit = can('employees.update')
  const [departmentId, setDepartmentId] = useState('')
  const [expanded, setExpanded] = useState(null) // null = not initialised yet
  const [reassign, setReassign] = useState(null) // { manager, team }

  const { data: deptRes } = useQuery(['departments', 'org-filter'], () => departmentAPI.getAll({ limit: 100 }), { staleTime: 300000 })
  const departments = deptRes?.data?.departments || []
  const { data, isLoading, error } = useQuery(['org-chart', departmentId], () => orgAPI.chart(departmentId ? { departmentId } : {}), { keepPreviousData: true })
  const chart = data?.data

  const { childrenOf, roots, byId } = useMemo(() => {
    const map = new Map()
    const ids = new Map((chart?.nodes || []).map((n) => [n.id, n]))
    for (const n of chart?.nodes || []) {
      if (n.managerId && ids.has(n.managerId)) {
        if (!map.has(n.managerId)) map.set(n.managerId, [])
        map.get(n.managerId).push(n)
      }
    }
    return { childrenOf: map, roots: (chart?.roots || []).map((id) => ids.get(id)).filter(Boolean), byId: ids }
  }, [chart])

  // Expand the top two levels by default
  const open = expanded || new Set([...roots.map((r) => r.id), ...roots.flatMap((r) => (childrenOf.get(r.id) || []).map((c) => c.id))])
  const toggle = (id) => { const next = new Set(open); if (next.has(id)) next.delete(id); else next.add(id); setExpanded(next) }

  const move = useMutation((body) => orgAPI.reassign(body), {
    onSuccess: (res) => { toast.success(res?.message || 'Team reassigned'); setReassign(null); queryClient.invalidateQueries('org-chart') },
    onError: (err) => toast.error(err?.message || 'Could not reassign')
  })

  // People who could take over a team: anyone outside the manager's own subtree
  const candidates = useMemo(() => {
    if (!reassign) return []
    const blocked = new Set([reassign.manager.id])
    const walk = (id) => (childrenOf.get(id) || []).forEach((c) => { blocked.add(c.id); walk(c.id) })
    walk(reassign.manager.id)
    return [...byId.values()].filter((n) => !blocked.has(n.id)).sort((a, b) => a.name.localeCompare(b.name))
  }, [reassign, childrenOf, byId])

  if (isLoading) return <div className="flex justify-center py-24"><LoadingSpinner size="lg" /></div>
  if (error) return <p className="py-16 text-center text-sm text-red-700">{error.message || 'Could not load the organisation chart.'}</p>
  const { noManager, inactiveManager } = chart.issues

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Organisation chart</h1>
          <p className="mt-1 text-sm text-gray-600">Who reports to whom ({chart.total} current employees). Change someone's manager on their profile, or reassign a whole team here.</p>
        </div>
        <label className="text-xs font-medium text-gray-600">Department
          <select value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setExpanded(null) }} className={`${inputClass} mt-1 min-w-[12rem]`}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
      </div>

      {(noManager.length > 0 || inactiveManager.length > 0) && (
        <section className="rounded-lg border border-amber-200 bg-amber-50 p-5 space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-900"><ExclamationTriangleIcon className="h-5 w-5" /> Reporting lines to fix</h2>
          {noManager.length > 0 && (
            <p className="text-sm text-amber-900">
              <strong>No manager ({noManager.length}):</strong>{' '}
              {noManager.map((n, i) => <span key={n.id}>{i > 0 && ', '}<Link to={`/employees/${n.id}/edit?step=3`} className="underline hover:text-amber-950">{n.name}</Link></span>)}
              <span className="block text-xs text-amber-800 mt-1">Everyone needs a manager except the head of a top-level department.</span>
            </p>
          )}
          {inactiveManager.length > 0 && (
            <p className="text-sm text-amber-900">
              <strong>Manager no longer working ({inactiveManager.length}):</strong>{' '}
              {inactiveManager.map((n, i) => <span key={n.id}>{i > 0 && ', '}<Link to={`/employees/${n.id}`} className="underline hover:text-amber-950">{n.name}</Link> (reports to {n.manager})</span>)}
            </p>
          )}
        </section>
      )}

      <section className="bg-white rounded-lg border border-gray-200 shadow-sm p-3">
        {roots.length === 0 ? <p className="py-12 text-center text-sm text-gray-500">Nobody to show.</p> : (
          <ul>{roots.map((r) => <Node key={r.id} node={r} childrenOf={childrenOf} depth={0} expanded={open} toggle={toggle} canEdit={canEdit} onReassign={(manager, team) => setReassign({ manager, team })} />)}</ul>
        )}
        {departmentId && <p className="px-3 pt-2 text-xs text-gray-500">Faded names are from other departments, shown so the reporting line stays complete.</p>}
      </section>

      <Modal open={!!reassign} onClose={() => setReassign(null)} title={reassign ? `Reassign ${reassign.manager.name}'s team` : ''} size="md">
        {reassign && (
          <form className="space-y-4" onSubmit={(e) => {
            e.preventDefault()
            const fd = new FormData(e.target)
            move.mutate({ employeeIds: fd.getAll('employeeIds'), toManagerId: fd.get('toManagerId'), effectiveDate: fd.get('effectiveDate'), reason: fd.get('reason') })
          }}>
            <fieldset>
              <legend className="text-sm font-medium text-gray-700 mb-1">Move these people</legend>
              <div className="max-h-48 overflow-y-auto rounded-md border border-gray-200 divide-y divide-gray-100">
                {reassign.team.map((m) => (
                  <label key={m.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <input type="checkbox" name="employeeIds" value={m.id} defaultChecked className="rounded border-gray-300 text-indigo-600" /> {m.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="block text-sm font-medium text-gray-700">New manager <span className="text-red-600">*</span>
              <select name="toManagerId" required className={`${inputClass} mt-1`} defaultValue="">
                <option value="" disabled>Choose…</option>
                {candidates.map((c) => <option key={c.id} value={c.id}>{c.name}{c.title ? ` — ${c.title}` : ''}</option>)}
              </select>
              <span className="block text-xs text-gray-500 mt-1">People in {reassign.manager.name.split(' ')[0]}'s own team are not offered: nobody can report to their own team member.</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-sm font-medium text-gray-700">Effective from
                <input type="date" name="effectiveDate" defaultValue={new Date().toISOString().slice(0, 10)} className={`${inputClass} mt-1`} />
              </label>
              <label className="block text-sm font-medium text-gray-700">Reason <span className="text-red-600">*</span>
                <input name="reason" required minLength={3} maxLength={300} placeholder="e.g. Manager leaving" className={`${inputClass} mt-1`} />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReassign(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={move.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">{move.isLoading ? 'Moving…' : 'Reassign'}</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}

export default OrgChart
