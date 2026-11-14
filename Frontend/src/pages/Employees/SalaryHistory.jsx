import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { payrollAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'

const fmt = (n) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })
const day = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const STATUS = { APPLIED: 'text-gray-600', PENDING_APPROVAL: 'text-amber-700 font-medium', REJECTED: 'text-red-700' }
const LABEL = { APPLIED: 'applied', PENDING_APPROVAL: 'waiting for Admin approval', REJECTED: 'rejected' }

// Salary changes with effective dates; Admins approve or reject pending changes for HR staff
const SalaryHistory = ({ employeeId }) => {
  const { can } = useAuth()
  const queryClient = useQueryClient()
  const [rejecting, setRejecting] = useState(false)
  const { data } = useQuery(['salary-history', employeeId], () => payrollAPI.salaryHistory(employeeId))
  const rows = data?.data?.history || []
  const pending = rows.find((r) => r.status === 'PENDING_APPROVAL')

  const decide = useMutation((body) => payrollAPI.decideSalary(employeeId, pending.id, body), {
    onSuccess: (res) => {
      toast.success(res?.message || 'Saved')
      setRejecting(false)
      queryClient.invalidateQueries(['salary-history', employeeId])
      queryClient.invalidateQueries(['employee', employeeId])
    },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })

  if (!rows.length) return null
  return (
    <section className="border-t border-gray-200 pt-5 space-y-3">
      {pending && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 space-y-2">
          <p><strong>Salary change waiting for Admin approval:</strong> gross {fmt(pending.gross)} / net {fmt(pending.net)} a month from {day(pending.effectiveFrom)}{pending.reason ? ` — “${pending.reason}”` : ''}</p>
          {can('payroll.approve') && (rejecting ? (
            <form className="flex flex-wrap gap-2 items-end" onSubmit={(e) => { e.preventDefault(); decide.mutate({ action: 'REJECT', comment: new FormData(e.target).get('comment') }) }}>
              <input name="comment" required minLength={3} maxLength={300} placeholder="Reason for rejecting" className="flex-1 min-w-[12rem] px-3 py-2 border border-gray-300 rounded-md text-sm" />
              <button type="button" onClick={() => setRejecting(false)} className="px-3 py-2 text-sm rounded-md border border-gray-300 bg-white">Cancel</button>
              <button type="submit" disabled={decide.isLoading} className="px-3 py-2 text-sm rounded-md bg-red-600 text-white disabled:opacity-50">Reject</button>
            </form>
          ) : (
            <div className="flex gap-2">
              <button type="button" disabled={decide.isLoading} onClick={() => decide.mutate({ action: 'APPROVE' })} className="px-3 py-1.5 text-sm rounded-md bg-green-600 text-white hover:bg-green-700 disabled:opacity-50">Approve</button>
              <button type="button" onClick={() => setRejecting(true)} className="px-3 py-1.5 text-sm rounded-md border border-red-300 text-red-700 bg-white hover:bg-red-50">Reject</button>
            </div>
          ))}
        </div>
      )}
      <h3 className="text-sm font-semibold text-gray-900">Salary history</h3>
      <ul className="divide-y divide-gray-100 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="py-2 flex flex-wrap gap-x-4 gap-y-1">
            <span className="tabular-nums w-28 text-gray-700">{day(r.effectiveFrom)}</span>
            <span className="tabular-nums">gross {fmt(r.gross)} · net {fmt(r.net)}</span>
            <span className={STATUS[r.status] || ''}>{LABEL[r.status] || r.status}</span>
            {(r.reason || r.decisionComment) && <span className="w-full text-xs text-gray-500">{r.reason ? `“${r.reason}”` : ''}{r.decisionComment ? ` · Admin: “${r.decisionComment}”` : ''}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

export default SalaryHistory
