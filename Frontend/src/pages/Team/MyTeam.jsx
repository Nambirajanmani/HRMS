import { useState } from 'react'
import { useQuery } from 'react-query'
import { MagnifyingGlassIcon, ChevronRightIcon } from '@heroicons/react/24/outline'
import { teamAPI } from '../../services/api'
import { useDebounce } from '../../hooks/useDebounce'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'

export const TODAY = {
  PRESENT: ['bg-green-100 text-green-800', 'Present'], LATE: ['bg-amber-100 text-amber-800', 'Late'], HALF_DAY: ['bg-amber-100 text-amber-800', 'Half day'],
  WORK_FROM_HOME: ['bg-sky-100 text-sky-800', 'Working from home'], ABSENT: ['bg-red-100 text-red-800', 'Absent'], ON_LEAVE: ['bg-violet-100 text-violet-800', 'On leave'],
  NOT_CHECKED_IN: ['bg-gray-100 text-gray-700', 'Not in yet'], HOLIDAY: ['bg-gray-100 text-gray-700', 'Holiday'], WEEKLY_OFF: ['bg-gray-100 text-gray-700', 'Weekly off'], UPCOMING: ['bg-gray-100 text-gray-700', '—']
}
export const StatusChip = ({ status }) => {
  const [cls, label] = TODAY[status] || ['bg-gray-100 text-gray-700', status || '—']
  return <span className={`px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${cls}`}>{label}</span>
}
const fmt = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—')
const inputClass = 'px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'

// Limited profile: what a manager may know about a team member
export const MemberProfile = ({ id }) => {
  const { data, isLoading } = useQuery(['team-member', id], () => teamAPI.member(id))
  const m = data?.data?.member
  if (isLoading || !m) return <div className="py-12 flex justify-center"><LoadingSpinner /></div>
  const att = m.attendanceThisMonth || {}
  return (
    <div className="space-y-5 text-sm">
      <div className="flex items-center gap-4">
        <div className="h-14 w-14 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-lg font-semibold">
          {m.profilePicture ? <img src={m.profilePicture} alt="" className="h-14 w-14 rounded-full object-cover" /> : `${m.firstName[0]}${m.lastName[0]}`}
        </div>
        <div>
          <p className="text-lg font-semibold text-gray-900">{m.name}</p>
          <p className="text-gray-600">{m.position?.title || 'No designation'} · {m.department?.name || 'No department'}</p>
        </div>
      </div>
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div><dt className="text-xs text-gray-500">Employee ID</dt><dd>{m.employeeId}</dd></div>
        <div><dt className="text-xs text-gray-500">Joined</dt><dd>{fmt(m.hireDate)}</dd></div>
        <div><dt className="text-xs text-gray-500">Email</dt><dd className="break-all"><a href={`mailto:${m.email}`} className="text-indigo-700 hover:underline">{m.email}</a></dd></div>
        <div><dt className="text-xs text-gray-500">Phone</dt><dd>{m.phone ? <a href={`tel:${m.phone}`} className="text-indigo-700 hover:underline">{m.phone}</a> : '—'}</dd></div>
        <div><dt className="text-xs text-gray-500">Status</dt><dd>{m.employmentStatus.replace('_', ' ').toLowerCase()}{m.plannedExitDate ? ` · leaving ${fmt(m.plannedExitDate)}` : ''}</dd></div>
        {m.probation && <div><dt className="text-xs text-gray-500">Probation</dt><dd className={m.probation.overdue ? 'text-red-700' : ''}>{m.probation.overdue ? 'ended' : 'ends'} {fmt(m.probation.endDate)}</dd></div>}
      </dl>
      <section>
        <h3 className="font-semibold text-gray-900 mb-1">Attendance this month</h3>
        <p className="text-gray-700">{['PRESENT', 'LATE', 'HALF_DAY', 'WORK_FROM_HOME', 'ABSENT'].map((k) => `${TODAY[k][1]} ${att[k] || 0}`).join(' · ')}</p>
      </section>
      <section>
        <h3 className="font-semibold text-gray-900 mb-1">Leave balance</h3>
        {m.leaveBalances.length === 0 ? <p className="text-gray-500">No balances for this year.</p> : (
          <p className="text-gray-700">{m.leaveBalances.map((b) => `${b.type}: ${b.remaining} left of ${b.allocated}`).join(' · ')}</p>
        )}
      </section>
      <section>
        <h3 className="font-semibold text-gray-900 mb-1">Upcoming leave</h3>
        {m.upcomingLeave.length === 0 ? <p className="text-gray-500">None.</p> : (
          <ul className="space-y-1">{m.upcomingLeave.map((l) => <li key={l.id}>{l.policy.name}: {fmt(l.startDate)}{l.endDate.slice(0, 10) !== l.startDate.slice(0, 10) ? ` – ${fmt(l.endDate)}` : ''} ({l.days} day{l.days === 1 ? '' : 's'}) · {l.status === 'PENDING' ? `waiting for ${l.stage === 'MANAGER' ? 'you' : 'HR'}` : 'approved'}</li>)}</ul>
        )}
      </section>
      <p className="text-xs text-gray-400">Salary, bank details, documents and other HR records are only visible to HR.</p>
    </div>
  )
}

const MyTeam = () => {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [open, setOpen] = useState(null)
  const q = useDebounce(search, 300)
  const { data, isLoading } = useQuery(['team-members', q, status], () => teamAPI.members({ search: q.trim() || undefined, status: status || undefined }), { keepPreviousData: true })
  const members = data?.data?.members || []
  const { data: lineRes } = useQuery('team-line', teamAPI.reportingLine, { staleTime: 300000 })
  const line = lineRes?.data

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">My team</h1>
        <p className="mt-1 text-sm text-gray-600">People who report to you, with today's attendance and leave balance.</p>
      </div>

      {line?.me && (
        <section className="bg-white rounded-lg border border-gray-200 shadow-sm p-4 text-sm">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">Reporting line</h2>
          <div className="flex flex-wrap items-center gap-2 text-gray-700">
            {[...line.above].reverse().map((p) => <span key={p.id} className="inline-flex items-center gap-2"><span>{p.name}{p.title ? ` (${p.title})` : ''}</span><ChevronRightIcon className="h-4 w-4 text-gray-400" /></span>)}
            <span className="font-semibold text-gray-900">You</span>
            <ChevronRightIcon className="h-4 w-4 text-gray-400" />
            <span>{line.team.length} direct report{line.team.length === 1 ? '' : 's'}</span>
          </div>
        </section>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search your team" aria-label="Search your team" className={`${inputClass} w-full pl-9`} />
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass} aria-label="Today's status">
          <option value="">Any status today</option>
          {['PRESENT', 'LATE', 'HALF_DAY', 'WORK_FROM_HOME', 'ON_LEAVE', 'ABSENT', 'NOT_CHECKED_IN'].map((k) => <option key={k} value={k}>{TODAY[k][1]}</option>)}
        </select>
      </div>

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : members.length === 0 ? (
          <p className="py-16 text-center text-sm text-gray-500">{q || status ? 'Nobody matches.' : 'Nobody reports to you yet. Ask HR to set you as their manager.'}</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {members.map((m) => (
              <li key={m.id}>
                <button type="button" onClick={() => setOpen(m.id)} className="w-full px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-left hover:bg-gray-50">
                  <span className="flex-1 min-w-[12rem]">
                    <span className="block text-sm font-medium text-gray-900">{m.name}</span>
                    <span className="block text-xs text-gray-500">{m.position?.title || 'No designation'} · {m.employmentStatus === 'PROBATION' ? 'on probation' : m.employmentStatus.toLowerCase().replace('_', ' ')}</span>
                  </span>
                  <StatusChip status={m.today?.status} />
                  <span className="text-xs text-gray-600 min-w-[8rem]">{m.leaveBalances.length ? m.leaveBalances.map((b) => `${b.type} ${b.remaining}`).join(' · ') : 'No leave balance'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal open={!!open} onClose={() => setOpen(null)} title="Team member" size="md">
        {open && <MemberProfile id={open} />}
      </Modal>
    </div>
  )
}

export default MyTeam
