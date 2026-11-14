import { useSearchParams } from 'react-router-dom'
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { ChevronLeftIcon, ChevronRightIcon, ArrowDownTrayIcon, MagnifyingGlassIcon, ArrowPathIcon } from '@heroicons/react/24/outline'
import { attendanceAPI, departmentAPI, saveBlob, attendanceRequestAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import { useDebounce } from '../../hooks/useDebounce'
import Badge from '../../components/UI/Badge'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import ConfirmDialog from '../../components/UI/ConfirmDialog'
import { STATUS_META, timeOf, CorrectionModal } from './attendanceUi'
import EmployeeMonthModal from './EmployeeMonthModal'
import AttendanceRequestsTab from './AttendanceRequestsTab'

const todayYmd = () => new Date().toLocaleDateString('en-CA')
const shiftDay = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const shiftMonth = (ym, n) => {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}
const longDate = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const monthName = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })

const SUMMARY = [
  ['PRESENT', 'Present'], ['LATE', 'Late'], ['HALF_DAY', 'Half day'], ['WORK_FROM_HOME', 'WFH'],
  ['ON_LEAVE', 'On leave'], ['ABSENT', 'Absent'], ['NOT_CHECKED_IN', 'Not in yet']
]
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

const Attendance = () => {
  const { can } = useAuth()
  const canCorrect = can('attendance.manage')
  const queryClient = useQueryClient()

  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState(() => (['daily', 'monthly', 'requests'].includes(searchParams.get('tab')) ? searchParams.get('tab') : 'daily'))
  const { data: pendingRes } = useQuery('attendance-requests-count', () => attendanceRequestAPI.list({ status: 'PENDING' }), { enabled: canCorrect, refetchInterval: 120000 })
  const pendingRequests = pendingRes?.data?.pending || 0
  const [date, setDate] = useState(todayYmd())
  const [month, setMonth] = useState(todayYmd().slice(0, 7))
  const [departmentId, setDepartmentId] = useState('')
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebounce(search, 300)

  const [correcting, setCorrecting] = useState(null)
  const [calendarFor, setCalendarFor] = useState(null)
  const [confirmResync, setConfirmResync] = useState(false)
  const [exporting, setExporting] = useState(null)

  const { data: deptRes } = useQuery(['departments', 'attendance-filter'], () => departmentAPI.getAll({ limit: 100 }), { staleTime: 5 * 60 * 1000 })
  const departments = deptRes?.data?.departments || []

  const common = { departmentId, search: debouncedSearch.trim() }
  const { data: dailyRes, isLoading: dailyLoading } = useQuery(['attendance', 'daily', date, common, status],
    () => attendanceAPI.getDaily({ date, ...common, status }), { enabled: tab === 'daily', keepPreviousData: true, refetchInterval: date === todayYmd() ? 60000 : false })
  const { data: monthlyRes, isLoading: monthlyLoading } = useQuery(['attendance', 'monthly', month, common],
    () => attendanceAPI.getMonthly({ month, ...common }), { enabled: tab === 'monthly', keepPreviousData: true })

  const daily = dailyRes?.data
  const monthly = monthlyRes?.data
  const timeZone = daily?.rules?.timeZone || monthly?.timeZone

  const resync = useMutation(() => attendanceAPI.resync(), {
    onSuccess: (res) => { toast.success(res?.message || 'Recalculated'); setConfirmResync(false); queryClient.invalidateQueries('attendance') },
    onError: (e) => toast.error(e?.message || 'Could not recalculate')
  })

  const doExport = async (type) => {
    setExporting(type)
    try {
      const blob = await attendanceAPI.exportCsv({ month, type, ...common })
      saveBlob(blob, `attendance-${month}${type === 'daily' ? '-daily' : ''}.csv`)
    } catch (e) {
      toast.error(e?.message || 'Export failed')
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Attendance</h1>
          <p className="mt-1 text-sm text-gray-600">
            Calculated from check-ins using the rules in Settings. Corrections need a reason and are recorded in the audit log.
          </p>
        </div>
        {canCorrect && (
          <button type="button" onClick={() => setConfirmResync(true)}
            className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
            <ArrowPathIcon className="h-4 w-4 mr-1" /> Recalculate
          </button>
        )}
      </div>

      <div className="border-b border-gray-200">
        <nav className="flex gap-6" aria-label="Attendance views">
          {[['daily', 'Daily'], ['monthly', 'Monthly report'], ...(canCorrect ? [['requests', `Correction requests${pendingRequests ? ` (${pendingRequests})` : ''}`]] : [])].map(([k, v]) => (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`py-2 text-sm border-b-2 -mb-px ${tab === k ? 'border-indigo-600 text-indigo-700 font-medium' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>
              {v}
            </button>
          ))}
        </nav>
      </div>

      {tab === 'requests' && <AttendanceRequestsTab departments={departments} timeZone={daily?.rules?.timeZone || monthly?.timeZone} />}

      {/* Filters */}
      <div className={`flex flex-col lg:flex-row gap-3 lg:items-center ${tab === 'requests' ? 'hidden' : ''}`}>
        {tab === 'daily' ? (
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setDate(shiftDay(date, -1))} className="p-2 rounded-md hover:bg-gray-100" aria-label="Previous day"><ChevronLeftIcon className="h-5 w-5" /></button>
            <input type="date" value={date} max={todayYmd()} onChange={(e) => e.target.value && setDate(e.target.value)} className={inputClass} aria-label="Date" />
            <button type="button" onClick={() => setDate(shiftDay(date, 1))} disabled={date >= todayYmd()} className="p-2 rounded-md hover:bg-gray-100 disabled:opacity-30" aria-label="Next day"><ChevronRightIcon className="h-5 w-5" /></button>
            {date !== todayYmd() && <button type="button" onClick={() => setDate(todayYmd())} className="ml-1 text-sm text-indigo-600 hover:text-indigo-800">Today</button>}
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setMonth(shiftMonth(month, -1))} className="p-2 rounded-md hover:bg-gray-100" aria-label="Previous month"><ChevronLeftIcon className="h-5 w-5" /></button>
            <input type="month" value={month} max={todayYmd().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} className={inputClass} aria-label="Month" />
            <button type="button" onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= todayYmd().slice(0, 7)} className="p-2 rounded-md hover:bg-gray-100 disabled:opacity-30" aria-label="Next month"><ChevronRightIcon className="h-5 w-5" /></button>
          </div>
        )}
        <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={inputClass} aria-label="Department">
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        {tab === 'daily' && (
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass} aria-label="Status">
            <option value="">All statuses</option>
            {[...SUMMARY.map(([k]) => k), 'HOLIDAY', 'WEEKLY_OFF'].map((k) => <option key={k} value={k}>{STATUS_META[k].label}</option>)}
          </select>
        )}
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search employee" aria-label="Search employee" className={`${inputClass} w-full pl-9`} />
        </div>
        {tab === 'monthly' && (
          <div className="flex gap-2">
            <button type="button" onClick={() => doExport('summary')} disabled={!!exporting} className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
              <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> {exporting === 'summary' ? 'Exporting…' : 'Summary CSV'}
            </button>
            <button type="button" onClick={() => doExport('daily')} disabled={!!exporting} className="inline-flex items-center px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">
              <ArrowDownTrayIcon className="h-4 w-4 mr-1" /> {exporting === 'daily' ? 'Exporting…' : 'Day-by-day CSV'}
            </button>
          </div>
        )}
      </div>

      {tab === 'daily' && (
        <>
          <div className="flex flex-wrap items-baseline gap-x-3 text-sm text-gray-600">
            <span className="font-medium text-gray-900">{longDate(date)}</span>
            {daily?.dayType === 'HOLIDAY' && <Badge variant="info">Holiday: {daily.holiday}</Badge>}
            {daily?.dayType === 'WEEKLY_OFF' && <Badge variant="default">Weekly off</Badge>}
            {daily?.rules && <span>Work hours {daily.rules.workStart}–{daily.rules.workEnd}</span>}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
            {SUMMARY.map(([k, label]) => (
              <button key={k} type="button" onClick={() => setStatus(status === k ? '' : k)}
                className={`rounded-lg border p-3 text-left transition ${status === k ? 'border-indigo-500 ring-1 ring-indigo-500' : 'border-gray-200 hover:border-gray-300'} bg-white`}>
                <div className="text-2xl font-semibold tabular-nums">{daily?.summary?.[k] ?? '–'}</div>
                <div className="text-xs text-gray-500">{label}</div>
              </button>
            ))}
          </div>

          <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
            {dailyLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div>
              : !daily?.rows?.length ? <p className="py-16 text-center text-sm text-gray-500">No employees match.</p>
                : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-4 py-3 text-left font-medium text-gray-600">Employee</th>
                          <th className="px-4 py-3 text-left font-medium text-gray-600">Department</th>
                          <th className="px-4 py-3 text-left font-medium text-gray-600">Status</th>
                          <th className="px-4 py-3 text-left font-medium text-gray-600">Check-in</th>
                          <th className="px-4 py-3 text-left font-medium text-gray-600">Check-out</th>
                          <th className="px-4 py-3 text-right font-medium text-gray-600">Hours</th>
                          <th className="px-4 py-3" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {daily.rows.map((r) => {
                          const meta = STATUS_META[r.status] || STATUS_META.ABSENT
                          return (
                            <tr key={r.employee.id} className="hover:bg-gray-50">
                              <td className="px-4 py-2.5">
                                <button type="button" onClick={() => setCalendarFor(r.employee)} className="font-medium text-gray-900 hover:text-indigo-700 text-left">
                                  {r.employee.firstName} {r.employee.lastName}
                                </button>
                                <div className="text-xs text-gray-500">{r.employee.employeeId}</div>
                              </td>
                              <td className="px-4 py-2.5 text-gray-700">{r.employee.department?.name || '—'}</td>
                              <td className="px-4 py-2.5">
                                <Badge variant={meta.badge} size="sm">{meta.label}</Badge>
                                {r.source === 'MANUAL' && <div className="text-xs text-gray-500 mt-0.5" title={r.correctionReason}>Corrected</div>}
                                {r.notes && <div className="text-xs text-amber-700 mt-0.5">{r.notes}</div>}
                                {(r.leave || r.holiday) && <div className="text-xs text-gray-500 mt-0.5">{r.leave || r.holiday}</div>}
                              </td>
                              <td className="px-4 py-2.5 tabular-nums">{timeOf(r.checkIn, timeZone) || '—'}</td>
                              <td className="px-4 py-2.5 tabular-nums">{timeOf(r.checkOut, timeZone) || (r.checkIn ? <span className="text-gray-400">—</span> : '—')}</td>
                              <td className="px-4 py-2.5 text-right tabular-nums">{r.hoursWorked ?? '—'}</td>
                              <td className="px-4 py-2.5 text-right">
                                {canCorrect && !['NOT_CHECKED_IN'].includes(r.status) && (
                                  <button type="button" onClick={() => setCorrecting(r)} className="text-xs text-indigo-600 hover:text-indigo-900">Correct</button>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
          </div>
        </>
      )}

      {tab === 'monthly' && (
        <>
          <p className="text-sm text-gray-600">
            <span className="font-medium text-gray-900">{monthName(month)}</span>
            {monthly && monthly.asOf < monthly.last && ` · up to ${longDate(monthly.asOf)}`}
            {' '}· Attendance % = (days attended + approved leave) ÷ working days. Half day counts as 0.5.
          </p>

          {monthly?.departments?.length > 1 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {monthly.departments.map((d) => (
                <div key={d.department} className="bg-white rounded-lg border border-gray-200 p-3">
                  <div className="text-sm font-medium text-gray-900">{d.department}</div>
                  <div className="text-2xl font-semibold tabular-nums">{d.attendancePercent ?? '–'}%</div>
                  <div className="text-xs text-gray-500">{d.employees} employee(s) · {d.absent} absent · {d.late} late</div>
                </div>
              ))}
            </div>
          )}

          <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
            {monthlyLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div>
              : !monthly?.rows?.length ? <p className="py-16 text-center text-sm text-gray-500">No employees match.</p>
                : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-4 py-3 text-left font-medium text-gray-600">Employee</th>
                          {['Working days', 'Present', 'Late', 'Half day', 'WFH', 'On leave', 'Absent', 'Hours', 'Attendance'].map((h) => (
                            <th key={h} className="px-3 py-3 text-right font-medium text-gray-600 whitespace-nowrap">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {monthly.rows.map((r) => (
                          <tr key={r.employee.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => setCalendarFor(r.employee)}>
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-gray-900">{r.employee.firstName} {r.employee.lastName}</div>
                              <div className="text-xs text-gray-500">
                                {r.employee.employeeId}{r.employee.department?.name && ` · ${r.employee.department.name}`}
                                {r.corrections > 0 && ` · ${r.corrections} correction(s)`}
                                {r.missingCheckOut > 0 && <span className="text-amber-700"> · {r.missingCheckOut} missing check-out(s)</span>}
                              </div>
                            </td>
                            {[r.workingDays, r.counts.PRESENT, r.counts.LATE, r.counts.HALF_DAY, r.counts.WORK_FROM_HOME, r.counts.ON_LEAVE].map((v, i) => (
                              <td key={i} className="px-3 py-2.5 text-right tabular-nums">{v}</td>
                            ))}
                            <td className={`px-3 py-2.5 text-right tabular-nums ${r.counts.ABSENT ? 'text-red-700 font-medium' : ''}`}>{r.counts.ABSENT}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums">{r.hoursWorked}</td>
                            <td className="px-3 py-2.5 text-right tabular-nums font-medium">{r.attendancePercent == null ? '—' : `${r.attendancePercent}%`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
          </div>
          <p className="text-xs text-gray-500">Click an employee to see their calendar{canCorrect && ' and correct a day'}.</p>
        </>
      )}

      {correcting && <CorrectionModal target={correcting} timeZone={timeZone} onClose={() => setCorrecting(null)} />}
      <EmployeeMonthModal
        employee={calendarFor}
        month={tab === 'daily' ? date.slice(0, 7) : month}
        timeZone={timeZone}
        canCorrect={canCorrect}
        onClose={() => setCalendarFor(null)}
      />
      <ConfirmDialog
        open={confirmResync}
        onClose={() => setConfirmResync(false)}
        onConfirm={() => resync.mutate()}
        title="Recalculate attendance?"
        message="Every day with check-ins is recalculated using the current Settings rules (for example after changing work hours). Admin corrections are kept."
        confirmLabel="Recalculate"
        loading={resync.isLoading}
      />
    </div>
  )
}

export default Attendance
