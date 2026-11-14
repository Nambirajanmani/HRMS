import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { employeeAPI, payrollAPI } from '../../services/api'
import SalaryHistory from './SalaryHistory'

const EARNINGS = [
  ['basic', 'Basic'],
  ['hra', 'House rent allowance (HRA)'],
  ['conveyance', 'Conveyance'],
  ['specialAllowance', 'Special allowance'],
  ['otherAllowances', 'Other allowances']
]
const DEDUCTIONS = [
  ['providentFund', 'Provident fund (PF)'],
  ['professionalTax', 'Professional tax'],
  ['incomeTax', 'Income tax (TDS)'],
  ['otherDeductions', 'Other deductions']
]

const fmt = (n) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm text-right tabular-nums focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// Bank account used for the salary bank file
const BankDetails = ({ employee, canEdit }) => {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState(false)
  const save = useMutation((data) => payrollAPI.saveBank(employee.id, data), {
    onSuccess: () => { toast.success('Bank details saved'); setEditing(false); queryClient.invalidateQueries(['employee', employee.id]) },
    onError: (err) => toast.error(err?.message || 'Could not save bank details')
  })
  const fields = [
    ['bankName', 'Bank name', 'e.g. State Bank of India'],
    ['bankAccountNumber', 'Account number', '6 to 18 digits'],
    ['bankBranch', 'IFSC / branch code', 'e.g. SBIN0001234'],
    ['taxId', 'PAN / tax ID', 'e.g. ABCDE1234F']
  ]
  return (
    <section className="border-t border-gray-200 pt-5">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold text-gray-900">Bank details</h3>
        {canEdit && !editing && <button type="button" onClick={() => setEditing(true)} className="text-sm text-indigo-600 hover:text-indigo-800">Edit</button>}
      </div>
      {editing ? (
        <form onSubmit={(e) => { e.preventDefault(); save.mutate(Object.fromEntries(new FormData(e.target))) }} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {fields.map(([k, label, ph]) => (
              <div key={k}>
                <label htmlFor={`bank-${k}`} className="block text-xs font-medium text-gray-600 mb-1">{label}</label>
                <input id={`bank-${k}`} name={k} defaultValue={employee[k] || ''} placeholder={ph}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500" />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={save.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">{save.isLoading ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      ) : (
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          {fields.map(([k, label]) => (
            <div key={k}><dt className="text-xs text-gray-500">{label}</dt><dd className="text-gray-900">{employee[k] || '—'}</dd></div>
          ))}
        </dl>
      )}
    </section>
  )
}

// Monthly salary structure. Visible with payroll.view, editable with payroll.manage.
const EmployeeSalaryTab = ({ employee, canEdit }) => {
  const queryClient = useQueryClient()
  const current = employee.salaryStructure
  const [editing, setEditing] = useState(!current && canEdit)
  const [form, setForm] = useState(() => ({
    ...Object.fromEntries([...EARNINGS, ...DEDUCTIONS].map(([k]) => [k, current?.[k] ?? ''])),
    effectiveFrom: current?.effectiveFrom?.slice(0, 10) || new Date().toISOString().slice(0, 10)
  }))

  const totals = useMemo(() => {
    const sum = (keys) => keys.reduce((t, [k]) => t + (Number(form[k]) || 0), 0)
    const gross = sum(EARNINGS)
    const deductions = sum(DEDUCTIONS)
    return { gross, deductions, net: gross - deductions }
  }, [form])

  const [reason, setReason] = useState('')
  const save = useMutation(() => employeeAPI.saveSalary(employee.id, { ...form, ...(reason.trim() && { reason: reason.trim() }) }), {
    onSuccess: (res) => {
      toast.success(res?.message || 'Salary structure saved')
      setReason('')
      queryClient.invalidateQueries(['salary-history', employee.id])
      setEditing(false)
      queryClient.invalidateQueries(['employee', employee.id])
    },
    onError: (err) => toast.error(err?.message || 'Could not save salary')
  })

  if (!current && !canEdit) {
    return (
      <div className="space-y-6">
        <p className="text-sm text-gray-500">No salary structure has been set.</p>
        <BankDetails employee={employee} canEdit={canEdit} />
      </div>
    )
  }

  const shown = editing ? totals : employee.salaryTotals || totals
  const row = ([key, label]) => (
    <div key={key} className="flex items-center justify-between gap-4 py-1.5">
      <label htmlFor={`sal-${key}`} className="text-sm text-gray-700">{label}{key === 'basic' && editing && <span className="text-red-600"> *</span>}</label>
      {editing ? (
        <input id={`sal-${key}`} type="number" min={0} step="0.01" className={`${inputClass} max-w-[10rem]`}
          value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
      ) : (
        <span className="text-sm tabular-nums text-gray-900">{fmt(current?.[key])}</span>
      )}
    </div>
  )

  return (
    <div className="space-y-6">
    <form onSubmit={(e) => { e.preventDefault(); save.mutate() }} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-gray-600">
          Monthly amounts.{' '}
          {editing ? (
            <label className="inline-flex items-center gap-2">Effective from
              <input type="date" required value={form.effectiveFrom} onChange={(e) => setForm((f) => ({ ...f, effectiveFrom: e.target.value }))}
                className="px-2 py-1 border border-gray-300 rounded-md text-sm" />
            </label>
          ) : current && <>Effective from {new Date(current.effectiveFrom).toLocaleDateString()}</>}
        </div>
        {canEdit && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
            Edit salary
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section>
          <h3 className="text-sm font-semibold text-gray-900 mb-2">Earnings</h3>
          <div className="divide-y divide-gray-100">{EARNINGS.map(row)}</div>
        </section>
        <section>
          <h3 className="text-sm font-semibold text-gray-900 mb-2">Deductions</h3>
          <div className="divide-y divide-gray-100">{DEDUCTIONS.map(row)}</div>
        </section>
      </div>

      <div className="grid grid-cols-3 gap-4 rounded-lg bg-gray-50 border border-gray-200 p-4 text-center">
        <div><div className="text-xs text-gray-500">Gross / month</div><div className="text-lg font-semibold tabular-nums">{fmt(shown.gross)}</div></div>
        <div><div className="text-xs text-gray-500">Deductions</div><div className="text-lg font-semibold tabular-nums">{fmt(shown.deductions)}</div></div>
        <div><div className="text-xs text-gray-500">Net / month</div>
          <div className={`text-lg font-semibold tabular-nums ${shown.net < 0 ? 'text-red-600' : 'text-gray-900'}`}>{fmt(shown.net)}</div>
        </div>
      </div>

      {employee.recentPayroll?.length > 0 && !editing && (
        <section>
          <h3 className="text-sm font-semibold text-gray-900 mb-2">Recent payroll</h3>
          <ul className="divide-y divide-gray-100 text-sm">
            {employee.recentPayroll.map((p) => (
              <li key={p.id} className="py-1.5 flex justify-between">
                <span>{new Date(p.payPeriodStart).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
                <span className="tabular-nums">{fmt(p.netPay)} · {p.status}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {editing && (
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300}
          placeholder="Reason for the change (optional), e.g. Annual raise" aria-label="Reason for the change"
          className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
      )}

      {editing && (
        <div className="flex justify-end gap-2">
          {current && (
            <button type="button" onClick={() => setEditing(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
          )}
          <button type="submit" disabled={save.isLoading || totals.net < 0 || !Number(form.basic)}
            className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
            {save.isLoading ? 'Saving…' : 'Save salary'}
          </button>
        </div>
      )}
    </form>
    <SalaryHistory employeeId={employee.id} />
    <BankDetails employee={employee} canEdit={canEdit} />
    </div>
  )
}

export default EmployeeSalaryTab
