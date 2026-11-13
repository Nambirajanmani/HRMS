import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowLeftIcon, PencilSquareIcon, ArrowsRightLeftIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { departmentAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import { useDebounce } from '../../hooks/useDebounce'
import Badge from '../../components/UI/Badge'
import Modal from '../../components/UI/Modal'
import Pagination from '../../components/UI/Pagination'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import DepartmentForm from './DepartmentForm'

const STATUS_VARIANT = { ACTIVE: 'success', PROBATION: 'warning', ON_LEAVE: 'info', INACTIVE: 'default', TERMINATED: 'error' }
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

const Stat = ({ label, value }) => (
  <div className="bg-white rounded-lg border border-gray-200 p-4">
    <div className="text-sm text-gray-500">{label}</div>
    <div className="mt-1 text-2xl font-semibold text-gray-900 tabular-nums">{value}</div>
  </div>
)

const DepartmentDetail = () => {
  const { id } = useParams()
  const { can } = useAuth()
  const canManage = can('departments.manage')
  const queryClient = useQueryClient()

  const [editOpen, setEditOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [selected, setSelected] = useState([])
  const [target, setTarget] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [includeFormer, setIncludeFormer] = useState(false)
  const debouncedSearch = useDebounce(search, 300)

  const { data, isLoading, error } = useQuery(['department', id], () => departmentAPI.getById(id))
  const department = data?.data?.department

  const memberParams = { page, limit: 20, search: debouncedSearch.trim(), includeFormer }
  const { data: membersRes, isLoading: membersLoading } = useQuery(
    ['department', id, 'employees', memberParams],
    () => departmentAPI.getEmployees(id, memberParams),
    { keepPreviousData: true }
  )
  const members = membersRes?.data?.employees || []
  const membersPage = membersRes?.data?.pagination

  const { data: targetsRes } = useQuery(
    ['departments', 'move-targets'],
    () => departmentAPI.getAll({ limit: 100, isActive: true }),
    { enabled: moveOpen }
  )
  const targets = (targetsRes?.data?.departments || []).filter((d) => d.id !== id)

  const move = useMutation(
    () => departmentAPI.moveEmployees(id, { targetDepartmentId: target, ...(selected.length ? { employeeIds: selected } : {}) }),
    {
      onSuccess: (res) => {
        toast.success(res?.message || 'Employees moved')
        setMoveOpen(false)
        setSelected([])
        setTarget('')
        queryClient.invalidateQueries('departments')
        queryClient.invalidateQueries(['department'])
        queryClient.invalidateQueries('employees')
      },
      onError: (err) => toast.error(err?.message || 'Could not move employees')
    }
  )

  if (isLoading) return <div className="py-24 flex justify-center"><LoadingSpinner size="lg" /></div>
  if (error || !department) {
    return (
      <div className="py-24 text-center">
        <p className="text-gray-700">{error?.message || 'Department not found'}</p>
        <Link to="/departments" className="mt-4 inline-block text-indigo-600 hover:text-indigo-800">Back to departments</Link>
      </div>
    )
  }

  const working = members.filter((m) => ['ACTIVE', 'PROBATION', 'ON_LEAVE'].includes(m.employmentStatus))
  const toggle = (empId) => setSelected((s) => (s.includes(empId) ? s.filter((x) => x !== empId) : [...s, empId]))
  const allSelected = working.length > 0 && working.every((m) => selected.includes(m.id))

  return (
    <div className="space-y-6">
      <Link to="/departments" className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900">
        <ArrowLeftIcon className="h-4 w-4 mr-1" /> Departments
      </Link>

      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-gray-900">{department.name}</h1>
            <Badge variant={department.isActive ? 'success' : 'default'}>{department.isActive ? 'Active' : 'Inactive'}</Badge>
          </div>
          {department.description && <p className="mt-1 text-sm text-gray-600 max-w-2xl">{department.description}</p>}
          {department.parent && (
            <p className="mt-1 text-sm text-gray-500">
              Part of <Link to={`/departments/${department.parent.id}`} className="text-indigo-600 hover:text-indigo-800">{department.parent.name}</Link>
            </p>
          )}
        </div>
        {canManage && (
          <div className="flex gap-2">
            <button type="button" onClick={() => setEditOpen(true)}
              className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
              <PencilSquareIcon className="h-4 w-4 mr-1" /> Edit
            </button>
            <button type="button" onClick={() => setMoveOpen(true)} disabled={!department._count.employees}
              className="inline-flex items-center px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              <ArrowsRightLeftIcon className="h-4 w-4 mr-1" />
              {selected.length ? `Move ${selected.length} selected` : 'Move employees'}
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat label="Current employees" value={department._count.employees} />
        <Stat label="Sub-departments" value={department._count.children} />
        <Stat label="Designations" value={department._count.positions} />
        <div className="bg-white rounded-lg border border-gray-200 p-4">
          <div className="text-sm text-gray-500">Department head</div>
          <div className="mt-1 font-medium text-gray-900">
            {department.manager
              ? <Link to={`/employees/${department.manager.id}`} className="hover:text-indigo-700">{department.manager.firstName} {department.manager.lastName}</Link>
              : <span className="text-gray-400">Not assigned</span>}
          </div>
          {department.manager?.position?.title && <div className="text-xs text-gray-500">{department.manager.position.title}</div>}
        </div>
      </div>

      {/* Members */}
      <section className="bg-white rounded-lg shadow-sm border border-gray-200">
        <div className="p-4 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="font-semibold text-gray-900">Employees</h2>
          <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
            <label className="inline-flex items-center gap-2 text-sm text-gray-600">
              <input type="checkbox" checked={includeFormer} onChange={(e) => { setIncludeFormer(e.target.checked); setPage(1) }}
                className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
              Include former employees
            </label>
            <div className="relative">
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <input type="search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }}
                placeholder="Search employees" aria-label="Search employees"
                className="pl-9 pr-3 py-1.5 border border-gray-300 rounded-md text-sm w-full sm:w-56" />
            </div>
          </div>
        </div>
        {membersLoading ? (
          <div className="py-12 flex justify-center"><LoadingSpinner /></div>
        ) : members.length === 0 ? (
          <p className="py-12 text-center text-sm text-gray-500">No employees in this department.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  {canManage && (
                    <th className="pl-4 py-2 w-8">
                      <input type="checkbox" aria-label="Select all" checked={allSelected}
                        onChange={() => setSelected(allSelected ? [] : working.map((m) => m.id))}
                        className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
                    </th>
                  )}
                  <th className="px-4 py-2 text-left font-medium text-gray-600">Employee</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">ID</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">Designation</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">Joined</th>
                  <th className="px-4 py-2 text-left font-medium text-gray-600">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {members.map((m) => {
                  const isWorking = ['ACTIVE', 'PROBATION', 'ON_LEAVE'].includes(m.employmentStatus)
                  return (
                    <tr key={m.id} className="hover:bg-gray-50">
                      {canManage && (
                        <td className="pl-4 py-2">
                          {isWorking && (
                            <input type="checkbox" aria-label={`Select ${m.firstName}`} checked={selected.includes(m.id)}
                              onChange={() => toggle(m.id)} className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
                          )}
                        </td>
                      )}
                      <td className="px-4 py-2">
                        <Link to={`/employees/${m.id}`} className="font-medium text-gray-900 hover:text-indigo-700">{m.firstName} {m.lastName}</Link>
                        <div className="text-xs text-gray-500">{m.email}</div>
                      </td>
                      <td className="px-4 py-2 text-gray-700">{m.employeeId}</td>
                      <td className="px-4 py-2 text-gray-700">{m.position?.title || '—'}</td>
                      <td className="px-4 py-2 text-gray-700 whitespace-nowrap">{fmtDate(m.hireDate)}</td>
                      <td className="px-4 py-2"><Badge variant={STATUS_VARIANT[m.employmentStatus] || 'default'}>{m.employmentStatus.replace('_', ' ')}</Badge></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {membersPage && membersPage.pages > 1 && (
          <div className="px-4 py-3 border-t border-gray-200">
            <Pagination currentPage={membersPage.page} totalPages={membersPage.pages} totalItems={membersPage.total}
              itemsPerPage={membersPage.limit} onPageChange={setPage} />
          </div>
        )}
      </section>

      {/* Sub-departments & designations */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
          <h2 className="font-semibold text-gray-900 mb-3">Sub-departments</h2>
          {department.children.length === 0 ? <p className="text-sm text-gray-500">None</p> : (
            <ul className="divide-y divide-gray-100">
              {department.children.map((c) => (
                <li key={c.id} className="py-2 flex items-center justify-between text-sm">
                  <Link to={`/departments/${c.id}`} className="text-indigo-700 hover:text-indigo-900">{c.name}</Link>
                  {!c.isActive && <Badge variant="default" size="sm">Inactive</Badge>}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="bg-white rounded-lg shadow-sm border border-gray-200 p-4">
          <h2 className="font-semibold text-gray-900 mb-3">Designations</h2>
          {department.positions.length === 0 ? <p className="text-sm text-gray-500">None</p> : (
            <ul className="divide-y divide-gray-100">
              {department.positions.map((p) => (
                <li key={p.id} className="py-2 flex items-center justify-between text-sm">
                  <span className={p.isActive ? 'text-gray-900' : 'text-gray-400'}>{p.title}{p.level ? ` · ${p.level}` : ''}</span>
                  <span className="text-gray-500 tabular-nums">{p._count.employees} employee(s)</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <DepartmentForm open={editOpen} department={department} onClose={() => setEditOpen(false)} />

      <Modal open={moveOpen} onClose={() => setMoveOpen(false)} title="Move employees" size="sm">
        <form onSubmit={(e) => { e.preventDefault(); move.mutate() }} className="space-y-4">
          <p className="text-sm text-gray-600">
            {selected.length
              ? `Move the ${selected.length} selected employee(s) out of ${department.name}.`
              : `Move all ${department._count.employees} current employee(s) out of ${department.name}. To move only some, close this and tick them in the list.`}
          </p>
          <div>
            <label htmlFor="move-target" className="block text-sm font-medium text-gray-700 mb-1">Move to</label>
            <select id="move-target" required value={target} onChange={(e) => setTarget(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
              <option value="">Choose a department</option>
              {targets.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setMoveOpen(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={!target || move.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {move.isLoading ? 'Moving…' : 'Move'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}

export default DepartmentDetail
