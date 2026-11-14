import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { PlusIcon, MagnifyingGlassIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import { departmentAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import { useDebounce } from '../../hooks/useDebounce'
import Badge from '../../components/UI/Badge'
import Pagination from '../../components/UI/Pagination'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import DepartmentForm from './DepartmentForm'
import DesignationsTab from '../Settings/DesignationsTab'

const PAGE_SIZE = 10

const DepartmentList = () => {
  const { can } = useAuth()
  const canManage = can('departments.manage')
  const queryClient = useQueryClient()

  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('') // '' | 'true' | 'false'
  const [page, setPage] = useState(1)
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [statusTarget, setStatusTarget] = useState(null)
  const debouncedSearch = useDebounce(search, 300)

  const params = { page, limit: PAGE_SIZE, search: debouncedSearch.trim(), isActive: status }
  const { data, isLoading, error } = useQuery(['departments', 'list', params], () => departmentAPI.getAll(params), {
    keepPreviousData: true
  })
  const departments = data?.data?.departments || []
  const pagination = data?.data?.pagination

  const statusMutation = useMutation((d) => departmentAPI.setStatus(d.id, !d.isActive), {
    onSuccess: (res) => {
      toast.success(res?.message || 'Department updated')
      setStatusTarget(null)
      queryClient.invalidateQueries('departments')
    },
    onError: (err) => {
      toast.error(err?.message || 'Could not change status')
      setStatusTarget(null)
    }
  })

  const openForm = (dept = null) => { setEditing(dept); setFormOpen(true) }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Departments</h1>
          <p className="mt-1 text-sm text-gray-600">{pagination?.total ?? 0} department(s)</p>
        </div>
        {canManage && (
          <button type="button" onClick={() => openForm()}
            className="inline-flex items-center px-4 py-2 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700">
            <PlusIcon className="h-5 w-5 mr-1" /> Add department
          </button>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1) }}
            placeholder="Search departments"
            aria-label="Search departments"
            className="w-full pl-10 pr-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
          />
        </div>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }} aria-label="Filter by status"
          className="px-3 py-2 border border-gray-300 rounded-md text-sm">
          <option value="">All statuses</option>
          <option value="true">Active</option>
          <option value="false">Inactive</option>
        </select>
      </div>

      <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="py-16 flex justify-center"><LoadingSpinner /></div>
        ) : error ? (
          <p className="py-16 text-center text-sm text-red-600">{error.message || 'Could not load departments'}</p>
        ) : departments.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">
            {debouncedSearch || status ? 'No departments match your filters.' : 'No departments yet.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left font-medium text-gray-600">Department</th>
                  <th className="px-6 py-3 text-left font-medium text-gray-600">Head</th>
                  <th className="px-6 py-3 text-left font-medium text-gray-600">Parent</th>
                  <th className="px-6 py-3 text-right font-medium text-gray-600">Employees</th>
                  <th className="px-6 py-3 text-left font-medium text-gray-600">Status</th>
                  <th className="px-6 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {departments.map((d) => (
                  <tr key={d.id} className="hover:bg-gray-50">
                    <td className="px-6 py-3">
                      <Link to={`/departments/${d.id}`} className="font-medium text-indigo-700 hover:text-indigo-900">{d.name}</Link>
                      {d.description && <div className="text-xs text-gray-500 truncate max-w-xs">{d.description}</div>}
                    </td>
                    <td className="px-6 py-3 text-gray-700">
                      {d.manager ? `${d.manager.firstName} ${d.manager.lastName}` : <span className="text-gray-400">Not assigned</span>}
                    </td>
                    <td className="px-6 py-3 text-gray-700">{d.parent?.name || <span className="text-gray-400">—</span>}</td>
                    <td className="px-6 py-3 text-right tabular-nums">{d._count?.employees ?? 0}</td>
                    <td className="px-6 py-3">
                      <Badge variant={d.isActive ? 'success' : 'default'}>{d.isActive ? 'Active' : 'Inactive'}</Badge>
                    </td>
                    <td className="px-6 py-3 text-right whitespace-nowrap">
                      <Link to={`/departments/${d.id}`} className="text-indigo-600 hover:text-indigo-900 mr-3">View</Link>
                      {canManage && (
                        <>
                          <button type="button" onClick={() => openForm(d)} className="p-1 text-gray-500 hover:text-indigo-600 align-middle" title="Edit">
                            <PencilSquareIcon className="h-4 w-4" />
                          </button>
                          <button type="button" onClick={() => setStatusTarget(d)}
                            className={`ml-2 text-xs ${d.isActive ? 'text-red-600 hover:text-red-800' : 'text-green-700 hover:text-green-900'}`}>
                            {d.isActive ? 'Deactivate' : 'Activate'}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pagination && pagination.pages > 1 && (
          <div className="px-4 py-3 border-t border-gray-200">
            <Pagination currentPage={pagination.page} totalPages={pagination.pages} totalItems={pagination.total}
              itemsPerPage={pagination.limit} onPageChange={setPage} />
          </div>
        )}
      </div>

      <DepartmentForm open={formOpen} department={editing} onClose={() => setFormOpen(false)} />

      <ConfirmDialog
        open={!!statusTarget}
        onClose={() => setStatusTarget(null)}
        onConfirm={() => statusMutation.mutate(statusTarget)}
        title={statusTarget?.isActive ? `Deactivate ${statusTarget?.name}?` : `Activate ${statusTarget?.name}?`}
        message={statusTarget?.isActive
          ? (statusTarget?._count?.employees
            ? `This department still has ${statusTarget._count.employees} employee(s). Open it and move them to another department first.`
            : 'The department will be hidden from new assignments and its head will be cleared.')
          : 'The department will be available for assignments again.'}
        confirmLabel={statusTarget?.isActive ? 'Deactivate' : 'Activate'}
        danger={statusTarget?.isActive}
        loading={statusMutation.isLoading}
      />
    </div>
  )
}

// Departments and the designation list (HR manages designations here; Settings is Admin-only)
const Departments = () => {
  const { can } = useAuth()
  const [tab, setTab] = useState('departments')
  const tabs = [['departments', 'Departments'], ...(can('positions.view') ? [['designations', 'Designations']] : [])]
  return (
    <div className="space-y-6">
      {tabs.length > 1 && (
        <div className="border-b border-gray-200">
          <nav className="flex gap-6" aria-label="Departments sections">
            {tabs.map(([key, name]) => (
              <button key={key} type="button" onClick={() => setTab(key)} aria-current={tab === key ? 'page' : undefined}
                className={`py-3 text-sm font-medium border-b-2 -mb-px ${tab === key ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                {name}
              </button>
            ))}
          </nav>
        </div>
      )}
      {tab === 'designations' ? (
        <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-5"><DesignationsTab canEdit={can('positions.manage')} /></div>
      ) : <DepartmentList />}
    </div>
  )
}

export default Departments
