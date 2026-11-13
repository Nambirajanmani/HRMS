import { useState } from 'react'
import { useQuery } from 'react-query'
import { attendanceAPI } from '../../services/api'
import Modal from '../../components/UI/Modal'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import { STATUS_META, timeOf, CorrectionModal } from './attendanceUi'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Month calendar for one employee; click a day to correct it
const EmployeeMonthModal = ({ employee, month, timeZone, canCorrect, onClose }) => {
  const [correcting, setCorrecting] = useState(null)
  const { data, isLoading } = useQuery(['attendance', 'employee', employee?.id, month],
    () => attendanceAPI.getEmployeeMonth(employee.id, month), { enabled: !!employee })
  const days = data?.data?.days || []
  const lead = days.length ? new Date(`${days[0].date}T00:00:00Z`).getUTCDay() : 0
  const editable = (d) => canCorrect && !['UPCOMING', 'NOT_EMPLOYED', 'NOT_CHECKED_IN'].includes(d.status)

  return (
    <>
      <Modal open={!!employee && !correcting} onClose={onClose} title={employee ? `${employee.firstName} ${employee.lastName} · ${month}` : ''} size="xl">
        {isLoading ? <div className="py-10 flex justify-center"><LoadingSpinner /></div> : (
          <div className="space-y-3">
            <div className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-gray-500">
              {WEEKDAYS.map((d) => <div key={d}>{d}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: lead }).map((_, i) => <div key={`pad${i}`} />)}
              {days.map((d) => {
                const meta = STATUS_META[d.status] || STATUS_META.ABSENT
                const content = (
                  <>
                    <div className="flex justify-between">
                      <span className="font-semibold">{Number(d.date.slice(8))}</span>
                      {d.source === 'MANUAL' && <span title={`Corrected: ${d.correctionReason}`}>✎</span>}
                    </div>
                    <div className="truncate">{meta.label}</div>
                    {d.checkIn && <div className="tabular-nums">{timeOf(d.checkIn, timeZone)}–{timeOf(d.checkOut, timeZone) || '?'}</div>}
                    {(d.leave || d.holiday) && <div className="truncate">{d.leave || d.holiday}</div>}
                  </>
                )
                return editable(d) ? (
                  <button key={d.date} type="button" onClick={() => setCorrecting({ ...d, employee })}
                    className={`min-h-[4.5rem] rounded-md p-1.5 text-left text-xs ${meta.cell} hover:ring-2 hover:ring-indigo-400`}>
                    {content}
                  </button>
                ) : (
                  <div key={d.date} className={`min-h-[4.5rem] rounded-md p-1.5 text-xs ${meta.cell}`}>{content}</div>
                )
              })}
            </div>
            <p className="text-xs text-gray-500">✎ = corrected by an Admin. {canCorrect && 'Click a day to correct it.'}</p>
          </div>
        )}
      </Modal>
      {correcting && <CorrectionModal target={correcting} timeZone={timeZone} onClose={() => setCorrecting(null)} />}
    </>
  )
}

export default EmployeeMonthModal
