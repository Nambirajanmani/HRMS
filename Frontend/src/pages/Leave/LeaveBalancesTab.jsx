import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { leaveAPI } from '../../services/api'
import { useDebounce } from '../../hooks/useDebounce'
import Modal from '../../components/UI/Modal'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import Pagination from '../../components/UI/Pagination'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

const LeaveBalancesTab = ({ departments, canManage }) => {
  const queryClient = useQueryClient()
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(thisYear)
  const [departmentId, setDepartmentId] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [adjusting, setAdjusting] = useState(null)
  const [confirmAllocate, setConfirmAllocate] = useState(false)
  const debouncedSearch = useDebounce(search, 300)

  const params = { year, departmentId, search: debouncedSearch.trim(), page, limit: 50 }
  const { data, isLoading } = useQuery(['leave', 'balances', params], () => leaveAPI.getBalances(params), { keepPreviousData: true })
  const balances = data?.data?.balances || []
  const pagination = data?.data?.pagination

  const allocate = useMutation(() => leaveAPI.allocateBalances(year), {
    onSuccess: (res) => { toast.success(res?.message || 'Allocated'); setConfirmAllocate(false); queryClient.invalidateQueries('leave') },
    onError: (e) => toast.error(e?.message || 'Could not allocate')
  })
  const adjust = useMutation(({ id, delta, reason }) => leaveAPI.adjustBalance(id, delta, reason), {
    onSuccess: () => { toast.success('Balance adjusted'); setAdjusting(null); queryClient.invalidateQueries('leave') },
    onError: (e) => toast.error(e?.message || 'Could not adjust')
  })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 items-center">
        <select value={year} onChange={(e) => { setYear(Number(e.target.value)); setPage(1) }} className={inputClass} aria-label="Year">
          {[thisYear - 1, thisYear, thisYear + 1].map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <select value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setPage(1) }} className={inputClass} aria-label="Department">
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <input type="search" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} placeholder="Search employee" aria-label="Search employee" className={`${inputClass} flex-1 min-w-[12rem]`} />
        {canManage && (
          <button type="button" onClick={() => setConfirmAllocate(true)} className="px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">
            Allocate {year} balances
          </button>
        )}
      </div>

      <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : balances.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">
            No balances for {year} yet.{canManage && ' Use "Allocate" to create them from the leave types in Settings.'} Balances are also created automatically the first time an employee applies.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 text-left font-medium text-gray-600">Employee</th>
                  <th className="px-4 py-3 text-left font-medium text-gray-600">Leave type</th>
                  <th className="px-4 py-3 text-right font-medium text-gray-600">Allocated</th>
                  <th className="px-4 py-3 text-right font-medium text-gray-600">Carried forward</th>
                  <th className="px-4 py-3 text-right font-medium text-gray-600">Used</th>
                  <th className="px-4 py-3 text-right font-medium text-gray-600">Remaining</th>
                  {canManage && <th className="px-4 py-3" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {balances.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-gray-900">{b.employee.firstName} {b.employee.lastName}</div>
                      <div className="text-xs text-gray-500">{b.employee.employeeId}{b.employee.department?.name && ` · ${b.employee.department.name}`}</div>
                    </td>
                    <td className="px-4 py-2.5">{b.policy.name}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{b.allocated}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{b.carryForward}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{b.used}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{b.remaining}</td>
                    {canManage && (
                      <td className="px-4 py-2.5 text-right">
                        <button type="button" onClick={() => setAdjusting(b)} className="text-xs text-indigo-600 hover:text-indigo-900">Adjust</button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pagination && pagination.pages > 1 && (
          <div className="px-4 py-3 border-t border-gray-200">
            <Pagination currentPage={pagination.page} totalPages={pagination.pages} totalItems={pagination.total} itemsPerPage={pagination.limit} onPageChange={setPage} />
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmAllocate}
        onClose={() => setConfirmAllocate(false)}
        onConfirm={() => allocate.mutate()}
        title={`Allocate ${year} leave balances?`}
        message={`Creates ${year} balances for every current employee and active leave type, pro-rated for people who joined during ${year}, with carry-forward where the leave type allows it. Existing balances are not changed.`}
        confirmLabel="Allocate"
        loading={allocate.isLoading}
      />

      <Modal open={!!adjusting} onClose={() => setAdjusting(null)} title="Adjust leave balance" size="sm">
        {adjusting && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const fd = new FormData(e.target)
              adjust.mutate({ id: adjusting.id, delta: Number(fd.get('delta')), reason: fd.get('reason') })
            }}
            className="space-y-4"
          >
            <p className="text-sm text-gray-600">
              {adjusting.employee.firstName} {adjusting.employee.lastName} · {adjusting.policy.name} {year}: {adjusting.remaining} day(s) remaining.
            </p>
            <div>
              <label htmlFor="adj-delta" className="block text-sm font-medium text-gray-700 mb-1">Days to add (use a minus sign to remove)</label>
              <input id="adj-delta" name="delta" type="number" step="1" required placeholder="e.g. 2 or -1" className={`${inputClass} w-full`} />
            </div>
            <div>
              <label htmlFor="adj-reason" className="block text-sm font-medium text-gray-700 mb-1">Reason <span className="text-red-600">*</span></label>
              <textarea id="adj-reason" name="reason" rows={2} required minLength={3} maxLength={300} placeholder="e.g. Comp-off for working on Sunday" className={`${inputClass} w-full`} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAdjusting(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={adjust.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                {adjust.isLoading ? 'Saving…' : 'Save adjustment'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}

export default LeaveBalancesTab
