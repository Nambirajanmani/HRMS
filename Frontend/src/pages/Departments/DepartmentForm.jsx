import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { departmentAPI, employeeAPI } from '../../services/api'
import Modal from '../../components/UI/Modal'

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE']
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

/**
 * Create / edit a department.
 *   department: null for "new", or the department object to edit
 */
const DepartmentForm = ({ open, department, onClose, onSaved }) => {
  const queryClient = useQueryClient()
  const isEdit = !!department?.id

  const { data: employeesRes } = useQuery(
    ['employees', 'head-options'],
    () => employeeAPI.getAll({ limit: 100 }),
    { enabled: open, staleTime: 60 * 1000 }
  )
  const { data: departmentsRes } = useQuery(
    ['departments', 'parent-options'],
    () => departmentAPI.getAll({ limit: 100, isActive: true }),
    { enabled: open, staleTime: 60 * 1000 }
  )

  const heads = (employeesRes?.data?.employees || []).filter((e) => WORKING.includes(e.employmentStatus))
  const parents = (departmentsRes?.data?.departments || []).filter((d) => d.id !== department?.id)

  const save = useMutation(
    (payload) => (isEdit ? departmentAPI.update(department.id, payload) : departmentAPI.create(payload)),
    {
      onSuccess: (res) => {
        toast.success(isEdit ? 'Department updated' : 'Department created')
        queryClient.invalidateQueries('departments')
        queryClient.invalidateQueries(['department'])
        onSaved?.(res?.data?.department)
        onClose()
      },
      onError: (err) => toast.error(err?.message || 'Could not save department')
    }
  )

  const onSubmit = (e) => {
    e.preventDefault()
    const fd = new FormData(e.target)
    save.mutate({
      name: fd.get('name').trim(),
      description: fd.get('description').trim() || null,
      managerId: fd.get('managerId') || null,
      parentId: fd.get('parentId') || null
    })
  }

  return (
    <Modal open={open} onClose={onClose} title={isEdit ? 'Edit department' : 'Add department'}>
      {open && (
        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label htmlFor="d-name" className="block text-sm font-medium text-gray-700 mb-1">Name <span className="text-red-600">*</span></label>
            <input id="d-name" name="name" required maxLength={100} defaultValue={department?.name || ''} className={inputClass} />
          </div>
          <div>
            <label htmlFor="d-desc" className="block text-sm font-medium text-gray-700 mb-1">Description</label>
            <textarea id="d-desc" name="description" rows={2} maxLength={500} defaultValue={department?.description || ''} className={inputClass} />
          </div>
          <div>
            <label htmlFor="d-head" className="block text-sm font-medium text-gray-700 mb-1">Department head</label>
            <select id="d-head" name="managerId" defaultValue={department?.managerId || department?.manager?.id || ''} className={inputClass}>
              <option value="">No head assigned</option>
              {heads.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.firstName} {e.lastName} ({e.employeeId}){e.department?.name ? ` · ${e.department.name}` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="d-parent" className="block text-sm font-medium text-gray-700 mb-1">Parent department</label>
            <select id="d-parent" name="parentId" defaultValue={department?.parentId || department?.parent?.id || ''} className={inputClass}>
              <option value="">None (top level)</option>
              {parents.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={save.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {save.isLoading ? 'Saving…' : isEdit ? 'Save changes' : 'Create department'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

export default DepartmentForm
