import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { PlusIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import { positionAPI, departmentAPI } from '../../services/api'
import Modal from '../../components/UI/Modal'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// Designations (job titles), optionally tied to a department. Backed by /api/positions.
const DesignationsTab = ({ canEdit }) => {
  const queryClient = useQueryClient()
  const [deptFilter, setDeptFilter] = useState('')
  const [editing, setEditing] = useState(null)
  const [toggling, setToggling] = useState(null)

  const { data, isLoading } = useQuery(['positions', 'settings', deptFilter],
    () => positionAPI.getAll({ limit: 200, ...(deptFilter && { departmentId: deptFilter }) }))
  const { data: deptRes } = useQuery(['departments', 'designation-options'], () => departmentAPI.getAll({ limit: 100, isActive: true }))
  const positions = data?.data?.positions || []
  const departments = deptRes?.data?.departments || []
  const refresh = () => queryClient.invalidateQueries('positions')

  const save = useMutation(({ id, payload }) => (id ? positionAPI.update(id, payload) : positionAPI.create(payload)), {
    onSuccess: () => { toast.success('Designation saved'); setEditing(null); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })
  const toggle = useMutation((p) => positionAPI.setStatus(p.id, !p.isActive), {
    onSuccess: (res) => { toast.success(res?.message || 'Updated'); setToggling(null); refresh() },
    onError: (err) => { toast.error(err?.message || 'Could not update'); setToggling(null) }
  })

  const onSubmit = (e) => {
    e.preventDefault()
    const fd = new FormData(e.target)
    save.mutate({
      id: editing?.id,
      payload: {
        title: fd.get('title'),
        departmentId: fd.get('departmentId'),
        level: fd.get('level'),
        minSalary: fd.get('minSalary'),
        maxSalary: fd.get('maxSalary'),
        description: fd.get('description')
      }
    })
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="Filter by department"
          className="px-3 py-2 border border-gray-300 rounded-md text-sm">
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        {canEdit && (
          <button type="button" onClick={() => setEditing({ departmentId: deptFilter })}
            className="inline-flex items-center px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">
            <PlusIcon className="h-4 w-4 mr-1" /> Add designation
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="py-10 flex justify-center"><LoadingSpinner /></div>
      ) : positions.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-500">No designations yet. Add titles such as Software Engineer or HR Executive.</p>
      ) : (
        <div className="overflow-x-auto border border-gray-200 rounded-md">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Designation</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Department</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Level</th>
                <th className="px-4 py-2 text-right font-medium text-gray-600">Employees</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Status</th>
                {canEdit && <th className="px-4 py-2" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {positions.map((p) => (
                <tr key={p.id} className={p.isActive ? '' : 'bg-gray-50 text-gray-400'}>
                  <td className="px-4 py-2 font-medium">{p.title}</td>
                  <td className="px-4 py-2">{p.department?.name || 'Any'}</td>
                  <td className="px-4 py-2">{p.level || '—'}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{p._count?.employees ?? 0}</td>
                  <td className="px-4 py-2">{p.isActive ? 'Active' : 'Inactive'}</td>
                  {canEdit && (
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      <button type="button" onClick={() => setEditing(p)} className="p-1 text-gray-500 hover:text-indigo-600" title="Edit">
                        <PencilSquareIcon className="h-4 w-4" />
                      </button>
                      <button type="button" onClick={() => setToggling(p)}
                        className={`ml-2 text-xs ${p.isActive ? 'text-red-600 hover:text-red-800' : 'text-green-700 hover:text-green-900'}`}>
                        {p.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit designation' : 'Add designation'} size="sm">
        {editing && (
          <form onSubmit={onSubmit} className="space-y-4">
            <div>
              <label htmlFor="pos-title" className="block text-sm font-medium text-gray-700 mb-1">Title <span className="text-red-600">*</span></label>
              <input id="pos-title" name="title" required maxLength={100} defaultValue={editing.title || ''} className={inputClass} />
            </div>
            <div>
              <label htmlFor="pos-dept" className="block text-sm font-medium text-gray-700 mb-1">Department</label>
              <select id="pos-dept" name="departmentId" defaultValue={editing.departmentId || editing.department?.id || ''} className={inputClass}>
                <option value="">Any department</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="pos-level" className="block text-sm font-medium text-gray-700 mb-1">Level</label>
              <input id="pos-level" name="level" maxLength={50} placeholder="e.g. Junior, Senior, L2" defaultValue={editing.level || ''} className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="pos-min" className="block text-sm font-medium text-gray-700 mb-1">Min salary (yearly)</label>
                <input id="pos-min" name="minSalary" type="number" min={0} defaultValue={editing.minSalary ?? ''} className={inputClass} />
              </div>
              <div>
                <label htmlFor="pos-max" className="block text-sm font-medium text-gray-700 mb-1">Max salary (yearly)</label>
                <input id="pos-max" name="maxSalary" type="number" min={0} defaultValue={editing.maxSalary ?? ''} className={inputClass} />
              </div>
            </div>
            <div>
              <label htmlFor="pos-desc" className="block text-sm font-medium text-gray-700 mb-1">Description</label>
              <textarea id="pos-desc" name="description" rows={2} maxLength={500} defaultValue={editing.description || ''} className={inputClass} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={save.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                {save.isLoading ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={!!toggling}
        onClose={() => setToggling(null)}
        onConfirm={() => toggle.mutate(toggling)}
        title={toggling?.isActive ? `Deactivate ${toggling?.title}?` : `Activate ${toggling?.title}?`}
        message={toggling?.isActive ? 'It will no longer be offered when adding or editing employees.' : 'It will be available for employees again.'}
        confirmLabel={toggling?.isActive ? 'Deactivate' : 'Activate'}
        danger={toggling?.isActive}
        loading={toggle.isLoading}
      />
    </div>
  )
}

export default DesignationsTab
