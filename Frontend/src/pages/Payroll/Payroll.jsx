import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon, ArrowLeftIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { payrollAPI, saveBlob } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import Badge from '../../components/UI/Badge'
import Modal from '../../components/UI/Modal'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Payslip from '../../components/Payroll/Payslip'

const STATUS = { DRAFT: ['warning', 'Draft'], SUBMITTED: ['info', 'Waiting for Admin approval'], APPROVED: ['success', 'Approved · locked'], PAID: ['info', 'Paid'] }
const money = (n) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const monthLabel = (y, m) => new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// Last fully completed month as YYYY-MM
const lastCompletedMonth = () => {
  const d = new Date()
  return new Date(Date.UTC(d.getFullYear(), d.getMonth() - 1, 1)).toISOString().slice(0, 7)
}

const RunDetail = ({ runId, onBack }) => {
  const { can } = useAuth()
  const canManage = can('payroll.manage')
  const canApprove = can('payroll.approve')
  const canSubmit = can('payroll.submit')
  const queryClient = useQueryClient()
  const [adjusting, setAdjusting] = useState(null)
  const [payslipFor, setPayslipFor] = useState(null)
  const [confirm, setConfirm] = useState(null) // 'approve' | 'reopen' | 'paid' | 'delete'
  const [exporting, setExporting] = useState(null)

  const { data, isLoading } = useQuery(['payroll', 'run', runId], () => payrollAPI.getRun(runId))
  const run = data?.data?.run
  const { data: slipRes, isLoading: slipLoading } = useQuery(['payroll', 'payslip', payslipFor], () => payrollAPI.getPayslip(payslipFor), { enabled: !!payslipFor })

  const refresh = () => queryClient.invalidateQueries('payroll')
  const onError = (e) => toast.error(e?.message || 'Action failed')
  const recalc = useMutation(() => payrollAPI.run(run.year, run.month), { onSuccess: (r) => { toast.success(r?.message || 'Recalculated'); refresh() }, onError })
  const act = useMutation(({ kind, reason }) => (
    kind === 'approve' ? payrollAPI.approve(runId)
      : kind === 'submit' ? payrollAPI.submit(runId)
      : kind === 'sendback' ? payrollAPI.sendBack(runId, reason)
      : kind === 'publish' ? payrollAPI.publish(runId)
      : kind === 'reopen' ? payrollAPI.reopen(runId, reason)
        : kind === 'paid' ? payrollAPI.markPaid(runId)
          : payrollAPI.deleteDraft(runId)
  ), {
    onSuccess: (r, { kind }) => { toast.success(r?.message || 'Done'); setConfirm(null); refresh(); if (kind === 'delete') onBack() },
    onError: (e) => { onError(e); setConfirm(null) }
  })
  const adjust = useMutation(({ id, payload }) => payrollAPI.adjustRecord(id, payload), {
    onSuccess: () => { toast.success('Adjustment saved'); setAdjusting(null); refresh() }, onError
  })

  const doExport = async (type) => {
    setExporting(type)
    try {
      saveBlob(await payrollAPI.exportCsv(runId, type), `payroll-${run.year}-${String(run.month).padStart(2, '0')}-${type}.csv`)
    } catch (e) { onError(e) } finally { setExporting(null) }
  }

  if (isLoading || !run) return <div className="py-24 flex justify-center"><LoadingSpinner size="lg" /></div>
  const [variant, label] = STATUS[run.status] || ['default', run.status]
  const draft = run.status === 'DRAFT'
  const blocking = run.warnings.filter((w) => w.type === 'NO_ATTENDANCE')
  const confirmCopy = {
    approve: [`Approve ${monthLabel(run.year, run.month)} payroll?`, `Net pay ${money(run.totalNet)} for ${run.employeeCount} employee(s). The month is locked: attendance and leave in it can no longer change. Payslips are visible to employees once they are published.`, 'Approve & lock', false, false],
    submit: ['Submit to an Admin?', 'The month is sent for approval and can no longer be changed unless the Admin sends it back.', 'Submit', false, false],
    sendback: ['Send back for changes?', 'The run goes back to draft. Your reason is shown to the person who prepared it.', 'Send back', true, true],
    publish: ['Publish payslips?', 'Every employee in this run can now see and print their payslip, and is notified.', 'Publish', false, false],
    reopen: ['Reopen payroll?', 'The run goes back to draft so it can be recalculated. Payslips are hidden until it is approved again.', 'Reopen', true, true],
    paid: ['Mark as paid?', 'Use this after the bank transfer is done. A paid payroll cannot be reopened.', 'Mark paid', false, false],
    delete: ['Delete draft payroll?', 'The draft and its adjustments are removed. You can run the month again.', 'Delete', true, false]
  }
  const cc = confirm && confirmCopy[confirm]

  return (
    <div className="space-y-6">
      <button type="button" onClick={onBack} className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900">
        <ArrowLeftIcon className="h-4 w-4 mr-1" /> All payroll runs
      </button>

      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-gray-900">{monthLabel(run.year, run.month)}</h1>
            <Badge variant={variant}>{label}</Badge>
          </div>
          {run.approvedAt && <p className="text-sm text-gray-600 mt-1">Approved {new Date(run.approvedAt).toLocaleString()}{run.approvedBy?.email && ` by ${run.approvedBy.email}`}{run.publishedAt ? ` · payslips published ${new Date(run.publishedAt).toLocaleDateString()}` : ' · payslips not published yet'}</p>}
          {run.status === 'SUBMITTED' && <p className="text-sm text-gray-600 mt-1">Submitted {new Date(run.submittedAt).toLocaleString()}{!canApprove && ' · an Admin will approve it or send it back'}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => doExport('summary')} disabled={!!exporting} className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> Summary CSV
          </button>
          {!draft && (
            <button type="button" onClick={() => doExport('bank')} disabled={!!exporting} className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
              <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> Bank file
            </button>
          )}
          {draft && canManage && (
            <>
              <button type="button" onClick={() => recalc.mutate()} disabled={recalc.isLoading} className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                {recalc.isLoading ? 'Recalculating…' : 'Recalculate'}
              </button>
              <button type="button" onClick={() => setConfirm('delete')} className="px-3 py-2 text-sm rounded-md text-red-700 hover:bg-red-50">Delete draft</button>
            </>
          )}
          {draft && canSubmit && !canApprove && <button type="button" onClick={() => setConfirm('submit')} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">Submit to Admin</button>}
          {run.status === 'SUBMITTED' && canApprove && <button type="button" onClick={() => setConfirm('sendback')} className="px-3 py-2 text-sm rounded-md border border-amber-300 text-amber-800 hover:bg-amber-50">Send back</button>}
          {(draft || run.status === 'SUBMITTED') && canApprove && <button type="button" onClick={() => setConfirm('approve')} className="px-4 py-2 text-sm rounded-md bg-green-600 text-white hover:bg-green-700">Approve &amp; lock</button>}
          {['APPROVED', 'PAID'].includes(run.status) && !run.publishedAt && canSubmit && <button type="button" onClick={() => setConfirm('publish')} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">Publish payslips</button>}
          {run.status === 'APPROVED' && canApprove && (
            <>
              <button type="button" onClick={() => setConfirm('reopen')} className="px-3 py-2 text-sm rounded-md border border-amber-300 text-amber-800 hover:bg-amber-50">Reopen</button>
              <button type="button" onClick={() => setConfirm('paid')} className="px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">Mark paid</button>
            </>
          )}
        </div>
      </div>

      {draft && run.reviewComment && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <strong>Sent back by an Admin:</strong> {run.reviewComment}
        </div>
      )}
      {run.hiddenRecords > 0 && (
        <p className="text-xs text-gray-500">{run.hiddenRecords} record(s) belonging to Admin users are not shown; totals here exclude them.</p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[['Employees', run.employeeCount], ['Gross pay', money(run.totalGross)], ['Deductions', money(run.totalDeductions)], ['Net pay', money(run.totalNet)]].map(([k, v]) => (
          <div key={k} className="bg-white rounded-lg border border-gray-200 p-4">
            <div className="text-sm text-gray-500">{k}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{v}</div>
          </div>
        ))}
      </div>

      {(run.warnings.length > 0 || run.missingBankDetails > 0) && (
        <div className={`rounded-lg border p-4 ${blocking.length ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'}`}>
          <div className="flex items-center gap-2 font-medium text-gray-900 mb-2">
            <ExclamationTriangleIcon className="h-5 w-5 text-amber-600" /> Check before approving
          </div>
          <ul className="text-sm text-gray-800 space-y-1 list-disc pl-5 max-h-48 overflow-y-auto">
            {run.missingBankDetails > 0 && <li>{run.missingBankDetails} employee(s) have no bank account; add it on their profile's Salary tab before exporting the bank file.</li>}
            {run.warnings.map((w, i) => <li key={i}>{w.message}</li>)}
          </ul>
        </div>
      )}

      <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-3 text-left font-medium text-gray-600">Employee</th>
                {['Paid / basis days', 'LOP', 'Gross', 'Deductions', 'Net pay'].map((h) => <th key={h} className="px-4 py-3 text-right font-medium text-gray-600 whitespace-nowrap">{h}</th>)}
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {run.records.map((r) => (
                <tr key={r.id} className="hover:bg-gray-50 align-top">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-gray-900">{r.employee.firstName} {r.employee.lastName}</div>
                    <div className="text-xs text-gray-500">
                      {r.employee.employeeId}{r.employee.department?.name && ` · ${r.employee.department.name}`}
                      {r.breakdown?.joined && ` · joined ${r.breakdown.joined}`}
                      {r.breakdown?.exited && ` · left ${r.breakdown.exited}`}
                    </div>
                    {r.adjustmentNote && <div className="text-xs text-indigo-700 mt-0.5">{r.adjustmentNote}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{r.paidDays} / {r.workingDays}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums" title={`Unpaid leave ${r.breakdown?.lopFromLeave || 0}, absences ${r.breakdown?.lopFromAttendance || 0}`}>{r.lopDays || 0}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{money(r.grossPay)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{money(r.grossPay - r.netPay)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{money(r.netPay)}</td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <button type="button" onClick={() => setPayslipFor(r.id)} className="text-xs text-indigo-600 hover:text-indigo-900">Payslip</button>
                    {draft && canManage && <button type="button" onClick={() => setAdjusting(r)} className="ml-3 text-xs text-gray-600 hover:text-gray-900">Bonus / deduction</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white rounded-lg border border-gray-200 p-4">
          <h2 className="font-semibold text-gray-900 mb-3">Cost by department</h2>
          <table className="min-w-full text-sm">
            <thead><tr className="text-gray-500"><th className="text-left py-1 font-medium">Department</th><th className="text-right py-1 font-medium">People</th><th className="text-right py-1 font-medium">Gross</th><th className="text-right py-1 font-medium">Net</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {run.departments.map((d) => <tr key={d.department}><td className="py-1.5">{d.department}</td><td className="py-1.5 text-right tabular-nums">{d.employees}</td><td className="py-1.5 text-right tabular-nums">{money(d.gross)}</td><td className="py-1.5 text-right tabular-nums">{money(d.net)}</td></tr>)}
            </tbody>
          </table>
        </section>
        <section className="bg-white rounded-lg border border-gray-200 p-4">
          <h2 className="font-semibold text-gray-900 mb-3">Deductions summary</h2>
          {Object.keys(run.deductionTotals).length === 0 ? <p className="text-sm text-gray-500">No deductions.</p> : (
            <ul className="divide-y divide-gray-100 text-sm">
              {Object.entries(run.deductionTotals).map(([k, v]) => <li key={k} className="py-1.5 flex justify-between"><span>{k}</span><span className="tabular-nums">{money(v)}</span></li>)}
            </ul>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={(reason) => act.mutate({ kind: confirm, reason })}
        title={cc?.[0]}
        message={cc?.[1]}
        confirmLabel={cc?.[2]}
        danger={cc?.[3]}
        requireReason={cc?.[4]}
        loading={act.isLoading}
      />

      <Modal open={!!adjusting} onClose={() => setAdjusting(null)} title="One-off bonus or deduction" size="sm">
        {adjusting && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const fd = new FormData(e.target)
              adjust.mutate({ id: adjusting.id, payload: { bonus: fd.get('bonus'), extraDeduction: fd.get('extraDeduction'), note: fd.get('note') } })
            }}
            className="space-y-4"
          >
            <p className="text-sm text-gray-600">{adjusting.employee.firstName} {adjusting.employee.lastName} · {monthLabel(run.year, run.month)} only. Kept when the run is recalculated.</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="adj-bonus" className="block text-sm font-medium text-gray-700 mb-1">Bonus</label>
                <input id="adj-bonus" name="bonus" type="number" min={0} step="0.01" defaultValue={adjusting.breakdown?.bonus || ''} className={`${inputClass} w-full`} />
              </div>
              <div>
                <label htmlFor="adj-ded" className="block text-sm font-medium text-gray-700 mb-1">Extra deduction</label>
                <input id="adj-ded" name="extraDeduction" type="number" min={0} step="0.01" defaultValue={adjusting.breakdown?.extraDeduction || ''} className={`${inputClass} w-full`} />
              </div>
            </div>
            <div>
              <label htmlFor="adj-note" className="block text-sm font-medium text-gray-700 mb-1">Note (shown on the payslip)</label>
              <input id="adj-note" name="note" maxLength={300} defaultValue={adjusting.adjustmentNote || ''} placeholder="e.g. Festival bonus, salary advance recovery" className={`${inputClass} w-full`} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAdjusting(null)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={adjust.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">{adjust.isLoading ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={!!payslipFor} onClose={() => setPayslipFor(null)} title="Payslip" size="lg">
        {slipLoading || !slipRes ? <div className="py-10 flex justify-center"><LoadingSpinner /></div> : <Payslip payslip={slipRes.data.payslip} />}
      </Modal>
    </div>
  )
}

const Payroll = () => {
  const { can } = useAuth()
  const queryClient = useQueryClient()
  const [year, setYear] = useState(new Date().getFullYear())
  const [openRun, setOpenRun] = useState(null)
  const [month, setMonth] = useState(lastCompletedMonth())

  const { data, isLoading } = useQuery(['payroll', 'runs', year], () => payrollAPI.getRuns(year))
  const runs = data?.data?.runs || []
  const { data: reportRes } = useQuery(['payroll', 'yearly', year], () => payrollAPI.getYearlyReport(year))
  const totals = reportRes?.data?.totals

  const start = useMutation(() => payrollAPI.run(...month.split('-').map(Number)), {
    onSuccess: (res) => { toast.success(res?.message || 'Calculated'); queryClient.invalidateQueries('payroll'); setOpenRun(res.data.run.id) },
    onError: (e) => toast.error(e?.message || 'Could not run payroll')
  })

  if (openRun) return <RunDetail runId={openRun} onBack={() => setOpenRun(null)} />

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Payroll</h1>
          <p className="mt-1 text-sm text-gray-600">Pay is calculated from salary structures, attendance and unpaid leave. Approving a month locks it.</p>
        </div>
        {can('payroll.manage') && (
          <div className="flex items-end gap-2">
            <label className="text-sm text-gray-700">Month
              <input type="month" value={month} max={lastCompletedMonth()} onChange={(e) => setMonth(e.target.value)} className={`${inputClass} block mt-1`} />
            </label>
            <button type="button" onClick={() => start.mutate()} disabled={start.isLoading || !month}
              className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
              {start.isLoading ? 'Calculating…' : 'Run payroll'}
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        <select value={year} onChange={(e) => setYear(Number(e.target.value))} className={inputClass} aria-label="Year">
          {[0, 1, 2].map((i) => new Date().getFullYear() - i).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        {totals && <span className="text-sm text-gray-600">Year to date: gross {money(totals.gross)} · deductions {money(totals.deductions)} · net {money(totals.net)}</span>}
      </div>

      <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : runs.length === 0 ? (
          <div className="py-16 text-center text-sm text-gray-500 space-y-1">
            <p>No payroll for {year} yet.</p>
            <p>Set salary structures on each employee's Salary tab, then choose a month and Run payroll.</p>
          </div>
        ) : (
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-3 text-left font-medium text-gray-600">Month</th>
                <th className="px-4 py-3 text-left font-medium text-gray-600">Status</th>
                <th className="px-4 py-3 text-right font-medium text-gray-600">Employees</th>
                <th className="px-4 py-3 text-right font-medium text-gray-600">Gross</th>
                <th className="px-4 py-3 text-right font-medium text-gray-600">Net pay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {runs.map((r) => {
                const [variant, label] = STATUS[r.status] || ['default', r.status]
                return (
                  <tr key={r.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => setOpenRun(r.id)}>
                    <td className="px-4 py-3 font-medium text-indigo-700">{monthLabel(r.year, r.month)}</td>
                    <td className="px-4 py-3"><Badge variant={variant} size="sm">{label}</Badge></td>
                    <td className="px-4 py-3 text-right tabular-nums">{r.employeeCount}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{money(r.totalGross)}</td>
                    <td className="px-4 py-3 text-right tabular-nums font-semibold">{money(r.totalNet)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

export default Payroll
