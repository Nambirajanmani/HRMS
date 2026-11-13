import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { PlusIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import { leaveAPI } from '../../services/api'
import Modal from '../../components/UI/Modal'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const TYPES = {
  CASUAL: 'Casual',
  SICK: 'Sick',
  ANNUAL: 'Earned / Annual',
  UNPAID: 'Unpaid',
  MATERNITY: 'Maternity',
  PATERNITY: 'Paternity',
  EMERGENCY: 'Emergency',
  SABBATICAL: 'Sabbatical'
}

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// Leave types and yearly entitlement. Backed by /api/leave-policies.
const LeaveTypesTab = ({ canEdit }) => {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(null)       // null | {} | policy
  const [toggling, setToggling] = useState(null)     // policy to activate/deactivate
  const [carryForward, setCarryForward] = useState(false)

  const { data, isLoading } = useQuery(['leave-policies', 'settings'], () => leaveAPI.getPolicies({ limit: 100 }))
  const policies = data?.data?.policies || []
  const refresh = () => queryClient.invalidateQueries('leave-policies')

  const save = useMutation(
    ({ id, payload }) => (id ? leaveAPI.updatePolicy(id, payload) : leaveAPI.createPolicy(payload)),
    {
      onSuccess: () => { toast.success('Leave type saved'); setEditing(null); refresh() },
      onError: (err) => toast.error(err?.errors?.map((e) => e.message).join(', ') || err?.message || 'Could not save')
    }
  )

  // Deactivate uses the soft-delete endpoint (blocked while requests/balances exist); reactivate is an update
  const toggle = useMutation(
    (p) => (p.isActive ? leaveAPI.deletePolicy(p.id) : leaveAPI.updatePolicy(p.id, { isActive: true })),
    {
      onSuccess: () => { toast.success('Leave type updated'); setToggling(null); refresh() },
      onError: (err) => { toast.error(err?.message || 'Could not update'); setToggling(null) }
    }
  )

  const openEditor = (policy) => {
    setCarryForward(!!policy?.carryForward)
    setEditing(policy || {})
  }

  const onSubmit = (e) => {
    e.preventDefault()
    const fd = new FormData(e.target)
    const payload = {
      name: fd.get('name').trim(),
      leaveType: fd.get('leaveType'),
      daysAllowed: Number(fd.get('daysAllowed')),
      carryForward
    }
    if (carryForward && fd.get('maxCarryForward') !== '') payload.maxCarryForward = Number(fd.get('maxCarryForward'))
    save.mutate({ id: editing?.id, payload })
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-gray-600">Yearly entitlement per leave type. Balances are allocated from these values.</p>
        {canEdit && (
          <button type="button" onClick={() => openEditor(null)}
            className="inline-flex items-center px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">
            <PlusIcon className="h-4 w-4 mr-1" /> Add leave type
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="py-10 flex justify-center"><LoadingSpinner /></div>
      ) : policies.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-500">No leave types yet. Add Casual, Sick and Earned leave to get started.</p>
      ) : (
        <div className="overflow-x-auto border border-gray-200 rounded-md">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Name</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Type</th>
                <th className="px-4 py-2 text-right font-medium text-gray-600">Days / year</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Carry forward</th>
                <th className="px-4 py-2 text-left font-medium text-gray-600">Status</th>
                {canEdit && <th className="px-4 py-2" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {policies.map((p) => (
                <tr key={p.id} className={p.isActive ? '' : 'bg-gray-50 text-gray-400'}>
                  <td className="px-4 py-2 font-medium">{p.name}</td>
                  <td className="px-4 py-2">{TYPES[p.leaveType] || p.leaveType}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{p.daysAllowed}</td>
                  <td className="px-4 py-2">{p.carryForward ? `Yes${p.maxCarryForward != null ? ` (max ${p.maxCarryForward})` : ''}` : 'No'}</td>
                  <td className="px-4 py-2">{p.isActive ? 'Active' : 'Inactive'}</td>
                  {canEdit && (
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      <button type="button" onClick={() => openEditor(p)} className="p-1 text-gray-500 hover:text-indigo-600" title="Edit">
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

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit leave type' : 'Add leave type'} size="sm">
        {editing && (
          <form onSubmit={onSubmit} className="space-y-4">
            <div>
              <label htmlFor="lp-name" className="block text-sm font-medium text-gray-700 mb-1">Name</label>
              <input id="lp-name" name="name" required maxLength={100} defaultValue={editing.name || ''} placeholder="e.g. Casual Leave" className={inputClass} />
            </div>
            <div>
              <label htmlFor="lp-type" className="block text-sm font-medium text-gray-700 mb-1">Type</label>
              <select id="lp-type" name="leaveType" defaultValue={editing.leaveType || 'CASUAL'} className={inputClass}>
                {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="lp-days" className="block text-sm font-medium text-gray-700 mb-1">Days per year</label>
              <input id="lp-days" name="daysAllowed" type="number" min={0} max={365} required defaultValue={editing.daysAllowed ?? 12} className={inputClass} />
            </div>
            <label className="inline-flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={carryForward} onChange={(e) => setCarryForward(e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
              Unused days carry forward to next year
            </label>
            {carryForward && (
              <div>
                <label htmlFor="lp-max" className="block text-sm font-medium text-gray-700 mb-1">Maximum days carried forward</label>
                <input id="lp-max" name="maxCarryForward" type="number" min={0} max={365} defaultValue={editing.maxCarryForward ?? ''} placeholder="No limit" className={inputClass} />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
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
        title={toggling?.isActive ? `Deactivate ${toggling?.name}?` : `Activate ${toggling?.name}?`}
        message={toggling?.isActive
          ? 'Employees will no longer be able to request this leave type. This is blocked while it has pending or approved requests.'
          : 'Employees will be able to request this leave type again.'}
        confirmLabel={toggling?.isActive ? 'Deactivate' : 'Activate'}
        danger={toggling?.isActive}
        loading={toggle.isLoading}
      />
    </div>
  )
}

export default LeaveTypesTab
