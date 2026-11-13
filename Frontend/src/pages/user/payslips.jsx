import { useState } from 'react'
import { useQuery } from 'react-query'
import { payrollAPI } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'
import Payslip from '../../components/Payroll/Payslip'

const monthLabel = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })

// Employee portal: own payslips, visible once the month's payroll is approved
const EmployeePayslips = () => {
  const [open, setOpen] = useState(null)
  const { data, isLoading } = useQuery('my-payslips', payrollAPI.getMyPayslips)
  const payslips = data?.data?.payslips || []
  const money = (n, cur) => {
    try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur || 'INR' }).format(n) } catch { return Number(n).toFixed(2) }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">My payslips</h1>
        <p className="mt-1 text-sm text-gray-600">A payslip appears here once the month's payroll has been approved.</p>
      </div>
      <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : payslips.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">No payslips yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {payslips.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => setOpen(p)} className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-gray-50">
                  <div>
                    <div className="font-medium text-gray-900">{monthLabel(p.payPeriodStart)}</div>
                    <div className="text-xs text-gray-500">{p.paidDays} paid day(s){p.lopDays ? ` · ${p.lopDays} loss of pay` : ''}{p.status === 'PAID' ? ' · paid' : ''}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold tabular-nums">{money(p.netPay, p.company?.currency)}</div>
                    <div className="text-xs text-indigo-600">View</div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Modal open={!!open} onClose={() => setOpen(null)} title="Payslip" size="lg">
        {open && <Payslip payslip={open} />}
      </Modal>
    </div>
  )
}

export default EmployeePayslips
