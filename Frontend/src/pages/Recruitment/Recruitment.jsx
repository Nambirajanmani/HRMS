import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import toast from 'react-hot-toast'
import { ArrowLeftIcon, PlusIcon } from '@heroicons/react/24/outline'
import { recruitmentAPI, departmentAPI } from '../../services/api'
import { useAuth } from '../../contexts/AuthContext'
import LoadingSpinner from '../../components/UI/LoadingSpinner'
import Modal from '../../components/UI/Modal'
import CandidatePanel, { STAGE_LABEL } from './CandidatePanel'

const STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED']
const JOB_STATUS = { OPEN: ['bg-green-100 text-green-800', 'Open'], ON_HOLD: ['bg-amber-100 text-amber-800', 'On hold'], CLOSED: ['bg-gray-100 text-gray-700', 'Closed'], CANCELLED: ['bg-red-100 text-red-800', 'Cancelled'] }
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

const StatusPill = ({ status }) => {
  const [cls, label] = JOB_STATUS[status] || ['bg-gray-100 text-gray-700', status]
  return <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${cls}`}>{label}</span>
}

const JobForm = ({ departments, onSubmit, busy, onCancel }) => (
  <form className="grid grid-cols-1 sm:grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); onSubmit(Object.fromEntries(new FormData(e.target))) }}>
    <label className="sm:col-span-2 text-sm font-medium text-gray-700">Job title <span className="text-red-600">*</span><input name="title" required minLength={2} maxLength={150} className={`${inputClass} mt-1`} /></label>
    <label className="text-sm font-medium text-gray-700">Department
      <select name="departmentId" className={`${inputClass} mt-1`} defaultValue=""><option value="">—</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
    </label>
    <label className="text-sm font-medium text-gray-700">Vacancies<input name="vacancies" type="number" min={1} max={500} defaultValue={1} className={`${inputClass} mt-1`} /></label>
    <label className="text-sm font-medium text-gray-700">Employment type
      <select name="employmentType" className={`${inputClass} mt-1`} defaultValue="FULL_TIME">
        <option value="FULL_TIME">Full time</option><option value="PART_TIME">Part time</option><option value="CONTRACT">Contract</option><option value="INTERN">Intern</option><option value="CONSULTANT">Consultant</option>
      </select>
    </label>
    <label className="text-sm font-medium text-gray-700">Location<input name="location" maxLength={150} className={`${inputClass} mt-1`} /></label>
    <label className="text-sm font-medium text-gray-700">Salary from<input name="salaryMin" type="number" min={0} className={`${inputClass} mt-1`} /></label>
    <label className="text-sm font-medium text-gray-700">Salary to<input name="salaryMax" type="number" min={0} className={`${inputClass} mt-1`} /></label>
    <label className="sm:col-span-2 text-sm font-medium text-gray-700">Description <span className="text-red-600">*</span><textarea name="description" required minLength={5} maxLength={5000} rows={4} className={`${inputClass} mt-1`} /></label>
    <div className="sm:col-span-2 flex justify-end gap-2">
      <button type="button" onClick={onCancel} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
      <button type="submit" disabled={busy} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">Create opening</button>
    </div>
  </form>
)

// One opening: candidates by stage
const JobDetail = ({ jobId, canManage, onBack }) => {
  const queryClient = useQueryClient()
  const [stage, setStage] = useState('ACTIVE')
  const [adding, setAdding] = useState(false)
  const [openCandidate, setOpenCandidate] = useState(null)
  const { data: jobRes } = useQuery(['rec-job', jobId], () => recruitmentAPI.job(jobId))
  const job = jobRes?.data?.job
  const { data, isLoading } = useQuery(['rec-candidates', jobId], () => recruitmentAPI.candidates(jobId))
  const all = data?.data?.candidates || []
  const shown = stage === 'ACTIVE' ? all.filter((c) => !['HIRED', 'REJECTED'].includes(c.status)) : all.filter((c) => c.status === stage)
  const refresh = () => { queryClient.invalidateQueries(['rec-job', jobId]); queryClient.invalidateQueries(['rec-candidates', jobId]); queryClient.invalidateQueries('rec-jobs') }

  const run = useMutation((fn) => fn(), {
    onSuccess: (res) => { toast.success(res?.message || 'Saved'); setAdding(false); refresh() },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })

  if (!job) return <div className="flex justify-center py-24"><LoadingSpinner size="lg" /></div>
  return (
    <div className="space-y-6">
      <button type="button" onClick={onBack} className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900"><ArrowLeftIcon className="h-4 w-4 mr-1" /> All openings</button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-3"><h1 className="text-2xl font-bold text-gray-900">{job.title}</h1><StatusPill status={job.status} /></div>
          <p className="text-sm text-gray-600 mt-1">{job.department?.name || 'No department'} · {job.filled} of {job.vacancies} filled{job.location ? ` · ${job.location}` : ''}</p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            {job.status === 'OPEN' && <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center px-3 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700"><PlusIcon className="h-4 w-4 mr-1" />Add candidate</button>}
            {job.status === 'OPEN' && <button type="button" onClick={() => run.mutate(() => recruitmentAPI.setJobStatus(job.id, { status: 'ON_HOLD' }))} className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Put on hold</button>}
            {job.status !== 'OPEN' && <button type="button" onClick={() => run.mutate(() => recruitmentAPI.setJobStatus(job.id, { status: 'OPEN' }))} className="px-3 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Reopen</button>}
            {['OPEN', 'ON_HOLD'].includes(job.status) && <button type="button" onClick={() => run.mutate(() => recruitmentAPI.setJobStatus(job.id, { status: 'CLOSED' }))} className="px-3 py-2 text-sm rounded-md text-red-700 hover:bg-red-50">Close</button>}
          </div>
        )}
      </div>
      <p className="text-sm text-gray-700 whitespace-pre-line">{job.description}</p>

      <div className="flex flex-wrap gap-2">
        {[['ACTIVE', 'In progress'], ...STAGES.map((s) => [s, STAGE_LABEL[s]])].map(([k, v]) => {
          const n = k === 'ACTIVE' ? all.filter((c) => !['HIRED', 'REJECTED'].includes(c.status)).length : job.counts[k]
          return (
            <button key={k} type="button" onClick={() => setStage(k)}
              className={`px-3 py-1.5 rounded-full text-sm border ${stage === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>{v} ({n})</button>
          )
        })}
      </div>

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : shown.length === 0 ? <p className="py-12 text-center text-sm text-gray-500">No candidates here.</p> : (
          <ul className="divide-y divide-gray-100">
            {shown.map((c) => {
              const next = c.interviews.find((i) => i.status === 'SCHEDULED')
              return (
                <li key={c.id}>
                  <button type="button" onClick={() => setOpenCandidate(c.id)} className="w-full px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-left hover:bg-gray-50">
                    <span className="flex-1 min-w-[12rem]"><span className="block text-sm font-medium text-gray-900">{c.firstName} {c.lastName}</span><span className="block text-xs text-gray-500">{c.email}{c.source ? ` · ${c.source}` : ''}</span></span>
                    <span className="text-xs text-gray-600">{STAGE_LABEL[c.status]}</span>
                    {next && <span className="text-xs text-indigo-700">Interview {when(next.scheduledAt)}</span>}
                    {!c.resumeFileName && <span className="text-xs text-gray-400">no resume</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <Modal open={adding} onClose={() => setAdding(false)} title="Add candidate" size="md">
        <form className="grid grid-cols-1 sm:grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.target); if (!fd.get('resume')?.size) fd.delete('resume'); run.mutate(() => recruitmentAPI.addCandidate(job.id, fd)) }}>
          <label className="text-sm font-medium text-gray-700">First name <span className="text-red-600">*</span><input name="firstName" required maxLength={50} className={`${inputClass} mt-1`} /></label>
          <label className="text-sm font-medium text-gray-700">Last name <span className="text-red-600">*</span><input name="lastName" required maxLength={50} className={`${inputClass} mt-1`} /></label>
          <label className="text-sm font-medium text-gray-700">Email <span className="text-red-600">*</span><input name="email" type="email" required className={`${inputClass} mt-1`} /></label>
          <label className="text-sm font-medium text-gray-700">Phone<input name="phone" className={`${inputClass} mt-1`} /></label>
          <label className="text-sm font-medium text-gray-700">Source<input name="source" maxLength={100} placeholder="Referral, job portal…" className={`${inputClass} mt-1`} /></label>
          <label className="text-sm font-medium text-gray-700">Resume (PDF or Word, max 10 MB)<input name="resume" type="file" accept=".pdf,.doc,.docx" className="mt-1 block w-full text-sm" /></label>
          <label className="sm:col-span-2 text-sm font-medium text-gray-700">Notes<textarea name="notes" rows={2} maxLength={2000} className={`${inputClass} mt-1`} /></label>
          <div className="sm:col-span-2 flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="px-4 py-2 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={run.isLoading} className="px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">Add</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!openCandidate} onClose={() => setOpenCandidate(null)} title="Candidate" size="lg">
        {openCandidate && <CandidatePanel candidateId={openCandidate} canManage={canManage} onChanged={refresh} />}
      </Modal>
    </div>
  )
}

const Recruitment = () => {
  const { can } = useAuth()
  const canManage = can('recruitment.manage')
  const queryClient = useQueryClient()
  const [status, setStatus] = useState('OPEN')
  const [creating, setCreating] = useState(false)
  const [jobId, setJobId] = useState(null)
  const { data: deptRes } = useQuery(['departments', 'rec'], () => departmentAPI.getAll({ limit: 100 }), { staleTime: 300000 })
  const departments = deptRes?.data?.departments || []
  const { data, isLoading } = useQuery(['rec-jobs', status], () => recruitmentAPI.jobs({ status }), { keepPreviousData: true })
  const jobs = data?.data?.jobs || []
  const { data: ovRes } = useQuery('rec-overview', recruitmentAPI.overview)
  const ov = ovRes?.data

  const create = useMutation((body) => recruitmentAPI.createJob(body), {
    onSuccess: (res) => { toast.success('Opening created'); setCreating(false); queryClient.invalidateQueries('rec-jobs'); setJobId(res.data.job.id) },
    onError: (err) => toast.error(err?.message || 'Could not create')
  })

  if (jobId) return <JobDetail jobId={jobId} canManage={canManage} onBack={() => { setJobId(null); queryClient.invalidateQueries('rec-jobs') }} />

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Recruitment</h1>
          <p className="mt-1 text-sm text-gray-600">{ov ? `${ov.openJobs} open job${ov.openJobs === 1 ? '' : 's'} · ${ov.activeCandidates} candidate${ov.activeCandidates === 1 ? '' : 's'} in progress` : 'Job openings and candidates'}</p>
        </div>
        {canManage && <button type="button" onClick={() => setCreating(true)} className="inline-flex items-center px-4 py-2 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700"><PlusIcon className="h-4 w-4 mr-1" />New opening</button>}
      </div>

      {ov?.upcomingInterviews?.length > 0 && (
        <section className="bg-white rounded-lg border border-gray-200 shadow-sm p-5">
          <h2 className="text-sm font-semibold text-gray-900 mb-2">Interviews this week</h2>
          <ul className="text-sm space-y-1">
            {ov.upcomingInterviews.map((i) => (
              <li key={i.id}><button type="button" onClick={() => setJobId(i.application.jobPostingId)} className="hover:text-indigo-700">{when(i.scheduledAt)} · {i.application.firstName} {i.application.lastName} · {i.application.jobPosting.title}</button></li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex flex-wrap gap-2">
        {[['OPEN', 'Open'], ['ON_HOLD', 'On hold'], ['CLOSED', 'Closed'], ['ALL', 'All']].map(([k, v]) => (
          <button key={k} type="button" onClick={() => setStatus(k)} className={`px-3 py-1.5 rounded-full text-sm border ${status === k ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>{v}</button>
        ))}
      </div>

      <div className="bg-white rounded-lg border border-gray-200 shadow-sm overflow-hidden">
        {isLoading ? <div className="py-16 flex justify-center"><LoadingSpinner /></div> : jobs.length === 0 ? <p className="py-16 text-center text-sm text-gray-500">No openings.</p> : (
          <ul className="divide-y divide-gray-100">
            {jobs.map((j) => (
              <li key={j.id}>
                <button type="button" onClick={() => setJobId(j.id)} className="w-full px-5 py-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-left hover:bg-gray-50">
                  <span className="flex-1 min-w-[14rem]">
                    <span className="flex items-center gap-2"><span className="text-sm font-medium text-gray-900">{j.title}</span><StatusPill status={j.status} /></span>
                    <span className="block text-xs text-gray-500">{j.department?.name || 'No department'} · {j.filled} of {j.vacancies} filled</span>
                  </span>
                  <span className="flex flex-wrap gap-3 text-xs text-gray-600">
                    {['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER'].map((s) => <span key={s}>{STAGE_LABEL[s]} <strong className="tabular-nums">{j.counts[s]}</strong></span>)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal open={creating} onClose={() => setCreating(false)} title="New job opening" size="lg">
        <JobForm departments={departments} busy={create.isLoading} onCancel={() => setCreating(false)} onSubmit={(b) => create.mutate(b)} />
      </Modal>
    </div>
  )
}

export default Recruitment
