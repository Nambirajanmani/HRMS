import { PrinterIcon } from '@heroicons/react/24/outline'

const money = (n, currency) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'INR', minimumFractionDigits: 2 }).format(n || 0)
  } catch {
    return Number(n || 0).toFixed(2)
  }
}
const monthLabel = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const day = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '')

/**
 * Printable payslip. "Print / Save as PDF" prints only this element
 * (everything else is hidden by the print styles below).
 */
const Payslip = ({ payslip }) => {
  const b = payslip.breakdown || {}
  const cur = payslip.company?.currency
  const e = payslip.employee

  return (
    <div>
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #payslip-print, #payslip-print * { visibility: visible !important; }
          #payslip-print { position: absolute; left: 0; top: 0; width: 100%; padding: 24px; }
          .no-print { display: none !important; }
        }
      `}</style>
      <div className="no-print flex justify-end mb-3">
        <button type="button" onClick={() => window.print()}
          className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
          <PrinterIcon className="h-4 w-4 mr-1" /> Print / Save as PDF
        </button>
      </div>

      <div id="payslip-print" className="bg-white text-gray-900 text-sm space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-gray-300 pb-3">
          <div className="flex items-center gap-3">
            {payslip.company?.logoUrl && <img src={payslip.company.logoUrl} alt="" className="h-10 w-auto" />}
            <div>
              <div className="text-lg font-bold">{payslip.company?.name}</div>
              {payslip.company?.address && <div className="text-xs text-gray-600 whitespace-pre-line">{payslip.company.address}</div>}
            </div>
          </div>
          <div className="text-right">
            <div className="font-semibold">Payslip</div>
            <div className="text-gray-600">{monthLabel(payslip.payPeriodStart)}</div>
          </div>
        </div>

        <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-2">
          <div><dt className="text-xs text-gray-500">Employee</dt><dd className="font-medium">{e.firstName} {e.lastName}</dd></div>
          <div><dt className="text-xs text-gray-500">Employee ID</dt><dd>{e.employeeId}</dd></div>
          <div><dt className="text-xs text-gray-500">Designation</dt><dd>{e.position?.title || '—'}</dd></div>
          <div><dt className="text-xs text-gray-500">Department</dt><dd>{e.department?.name || '—'}</dd></div>
          <div><dt className="text-xs text-gray-500">Bank account</dt><dd>{e.bankAccountNumber ? `${e.bankName || ''} ${e.bankAccountNumber}` : '—'}</dd></div>
          <div><dt className="text-xs text-gray-500">PAN / Tax ID</dt><dd>{e.taxId || '—'}</dd></div>
          <div><dt className="text-xs text-gray-500">Days in month (basis)</dt><dd>{b.basisDays}</dd></div>
          <div><dt className="text-xs text-gray-500">Paid days</dt><dd>{b.paidDays}</dd></div>
          <div><dt className="text-xs text-gray-500">Loss of pay days</dt><dd>{b.lopDays || 0}</dd></div>
        </dl>
        {(b.joined || b.exited) && (
          <p className="text-xs text-gray-600">{b.joined && `Joined ${day(b.joined)}. `}{b.exited && `Last working day ${day(b.exited)}.`}</p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <table className="w-full">
            <thead><tr className="border-b border-gray-300"><th className="text-left py-1">Earnings</th><th className="text-right py-1">Amount</th></tr></thead>
            <tbody>
              {(b.earnings || []).map((x) => <tr key={x.key} className="border-b border-gray-100"><td className="py-1">{x.label}</td><td className="py-1 text-right tabular-nums">{money(x.amount, cur)}</td></tr>)}
              <tr className="font-semibold"><td className="py-1">Gross earnings</td><td className="py-1 text-right tabular-nums">{money(b.gross, cur)}</td></tr>
            </tbody>
          </table>
          <table className="w-full">
            <thead><tr className="border-b border-gray-300"><th className="text-left py-1">Deductions</th><th className="text-right py-1">Amount</th></tr></thead>
            <tbody>
              {(b.deductions || []).length === 0 && <tr><td className="py-1 text-gray-500" colSpan={2}>None</td></tr>}
              {(b.deductions || []).map((x) => <tr key={x.key} className="border-b border-gray-100"><td className="py-1">{x.label}</td><td className="py-1 text-right tabular-nums">{money(x.amount, cur)}</td></tr>)}
              <tr className="font-semibold"><td className="py-1">Total deductions</td><td className="py-1 text-right tabular-nums">{money(b.totalDeductions, cur)}</td></tr>
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between rounded-md bg-gray-100 px-4 py-3">
          <span className="font-semibold">Net pay</span>
          <span className="text-xl font-bold tabular-nums">{money(payslip.netPay, cur)}</span>
        </div>
        {payslip.adjustmentNote && <p className="text-xs text-gray-600">Note: {payslip.adjustmentNote}</p>}
        <p className="text-xs text-gray-500">This is a computer-generated payslip and does not need a signature.</p>
      </div>
    </div>
  )
}

export default Payslip
