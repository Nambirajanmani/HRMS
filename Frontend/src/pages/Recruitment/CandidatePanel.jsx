import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from 'react-query'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { recruitmentAPI, employeeAPI, saveBlob } from '../../services/api'
import LoadingSpinner from '../../components/UI/LoadingSpinner'

export const STAGE_LABEL = { APPLIED: 'Applied', SCREENING: 'Screening', INTERVIEW: 'Interview', OFFER: 'Offer', HIRED: 'Hired', REJECTED: 'Rejected' }
const NEXT = { APPLIED: ['SCREENING'], SCREENING: ['INTERVIEW'], INTERVIEW: ['OFFER'], OFFER: [], REJECTED: ['APPLIED'] }
const REC = { HIRE: 'Hire', NO_HIRE: 'Do not hire', MAYBE: 'Maybe' }
const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500'
const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const today = () => new Date().toISOString().slice(0, 10)

// Inline forms open one at a time: 'reject' | 'offer' | 'hire' | 'interview' | <interviewId>
const CandidatePanel = ({ candidateId, canManage, onChanged }) => {
  const queryClient = useQueryClient()
  const [form, setForm] = useState(null)
  const key = ['candidate', candidateId]
  const { data, isLoading } = useQuery(key, () => recruitmentAPI.candidate(candidateId))
  const c = data?.data?.candidate
  const { data: mgrRes } = useQuery(['employees', 'hire-managers'], () => employeeAPI.getAll({ limit: 200, employmentStatus: 'WORKING' }), { enabled: form === 'hire', staleTime: 300000 })
  const managers = mgrRes?.data?.employees || []

  const run = useMutation((fn) => fn(), {
    onSuccess: (res) => {
      toast.success(res?.message || 'Saved')
      setForm(null)
      queryClient.invalidateQueries(key)
      onChanged?.()
    },
    onError: (err) => toast.error(err?.message || 'Could not save')
  })
  const submit = (fn) => (e) => { e.preventDefault(); run.mutate(() => fn(Object.fromEntries(new FormData(e.target)))) }

  if (isLoading || !c) return <div className="py-12 flex justify-center"><LoadingSpinner /></div>
  const active = !['HIRED', 'REJECTED'].includes(c.status)
  const download = async () => {
    try { saveBlob(await recruitmentAPI.downloadResume(c.id), c.resumeFileName || 'resume') } catch (err) { toast.error(err?.message || 'Download failed') }
  }
  const Btns = ({ children }) => <div className="flex justify-end gap-2 pt-1">{children}<button type="button" onClick={() => setForm(null)} className="px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Cancel</button></div>

  return (
    <div className="space-y-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-lg font-semibold text-gray-900">{c.firstName} {c.lastName}</p>
          <p className="text-gray-600">{c.email}{c.phone ? ` · ${c.phone}` : ''}{c.source ? ` · via ${c.source}` : ''}</p>
          <p className="text-xs text-gray-500">Applied {new Date(c.appliedAt).toLocaleDateString()} · {STAGE_LABEL[c.status]}</p>
        </div>
        {c.resumeFileName && (
          <button type="button" onClick={download} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">
            <ArrowDownTrayIcon className="h-4 w-4" /> Resume
          </button>
        )}
      </div>
      {c.status === 'REJECTED' && <p className="rounded-md bg-red-50 border border-red-200 p-3 text-red-800">Rejected: {c.rejectionReason}</p>}
      {c.status === 'HIRED' && c.employeeId && <p className="rounded-md bg-green-50 border border-green-200 p-3 text-green-800">Hired. <Link to={`/employees/${c.employeeId}`} className="underline">Open the employee record</Link> to continue onboarding.</p>}
      {c.status === 'OFFER' && (c.offeredSalary || c.offerJoinDate) && <p className="text-gray-700">Offer: {c.offeredSalary ? `${Number(c.offeredSalary).toLocaleString()} a year` : ''}{c.offerJoinDate ? ` · joining ${c.offerJoinDate.slice(0, 10)}` : ''}</p>}
      {c.coverLetter && <p className="text-gray-700 whitespace-pre-line">{c.coverLetter}</p>}

      {canManage && active && !form && (
        <div className="flex flex-wrap gap-2">
          {(NEXT[c.status] || []).map((s) => (
            <button key={s} type="button" disabled={run.isLoading} onClick={() => run.mutate(() => recruitmentAPI.moveStage(c.id, { stage: s }))}
              className="px-3 py-1.5 rounded-md border border-indigo-300 text-indigo-700 hover:bg-indigo-50">Move to {STAGE_LABEL[s]}</button>
          ))}
          {['SCREENING', 'INTERVIEW'].includes(c.status) && <button type="button" onClick={() => setForm('offer')} className="px-3 py-1.5 rounded-md border border-indigo-300 text-indigo-700 hover:bg-indigo-50">Make offer</button>}
          {c.status === 'OFFER' && <button type="button" onClick={() => setForm('hire')} className="px-3 py-1.5 rounded-md bg-green-600 text-white hover:bg-green-700">Hire as employee</button>}
          <button type="button" onClick={() => setForm('interview')} className="px-3 py-1.5 rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Schedule interview</button>
          <button type="button" onClick={() => setForm('reject')} className="px-3 py-1.5 rounded-md border border-red-300 text-red-700 hover:bg-red-50">Reject</button>
        </div>
      )}
      {canManage && c.status === 'REJECTED' && !form && (
        <button type="button" onClick={() => run.mutate(() => recruitmentAPI.moveStage(c.id, { stage: 'APPLIED' }))} className="text-indigo-600 hover:text-indigo-800">Reconsider (move back to Applied)</button>
      )}

      {form === 'reject' && (
        <form className="space-y-2 rounded-md border border-gray-200 p-3" onSubmit={submit((b) => recruitmentAPI.moveStage(c.id, { stage: 'REJECTED', reason: b.reason }))}>
          <label className="block font-medium text-gray-700">Reason <span className="text-red-600">*</span><textarea name="reason" required minLength={3} maxLength={500} rows={2} className={`${inputClass} mt-1`} /></label>
          <Btns><button type="submit" disabled={run.isLoading} className="px-3 py-1.5 text-sm rounded-md bg-red-600 text-white disabled:opacity-50">Reject</button></Btns>
        </form>
      )}
      {form === 'offer' && (
        <form className="grid grid-cols-2 gap-2 rounded-md border border-gray-200 p-3" onSubmit={submit((b) => recruitmentAPI.moveStage(c.id, { stage: 'OFFER', ...b }))}>
          <label className="font-medium text-gray-700">Annual salary offered<input name="offeredSalary" type="number" min={0} className={`${inputClass} mt-1`} /></label>
          <label className="font-medium text-gray-700">Expected joining date<input name="offerJoinDate" type="date" min={today()} className={`${inputClass} mt-1`} /></label>
          <div className="col-span-2"><Btns><button type="submit" disabled={run.isLoading} className="px-3 py-1.5 text-sm rounded-md bg-indigo-600 text-white disabled:opacity-50">Record offer</button></Btns></div>
        </form>
      )}
      {form === 'hire' && (
        <form className="grid grid-cols-2 gap-2 rounded-md border border-green-200 bg-green-50 p-3" onSubmit={submit((b) => recruitmentAPI.hire(c.id, b))}>
          <p className="col-span-2 text-green-900">Creates the employee record (with an automatic ID and an onboarding checklist) and copies the resume to their documents. Their login is approved separately.</p>
          <label className="font-medium text-gray-700">Joining date <span className="text-red-600">*</span><input name="hireDate" type="date" required defaultValue={c.offerJoinDate?.slice(0, 10) || today()} className={`${inputClass} mt-1`} /></label>
          <label className="font-medium text-gray-700">Status<select name="employmentStatus" defaultValue="PROBATION" className={`${inputClass} mt-1`}><option value="PROBATION">On probation</option><option value="ACTIVE">Active</option></select></label>
          <label className="col-span-2 font-medium text-gray-700">Reports to
            <select name="managerId" defaultValue="" className={`${inputClass} mt-1`}>
              <option value="">Choose later</option>
              {managers.map((m) => <option key={m.id} value={m.id}>{m.firstName} {m.lastName} ({m.employeeId})</option>)}
            </select>
          </label>
          <div className="col-span-2"><Btns><button type="submit" disabled={run.isLoading} className="px-3 py-1.5 text-sm rounded-md bg-green-600 text-white disabled:opacity-50">{run.isLoading ? 'Creating…' : 'Hire'}</button></Btns></div>
        </form>
      )}
      {form === 'interview' && (
        <form className="grid grid-cols-2 gap-2 rounded-md border border-gray-200 p-3" onSubmit={submit((b) => recruitmentAPI.scheduleInterview(c.id, { ...b, scheduledAt: new Date(b.scheduledAt).toISOString() }))}>
          <label className="font-medium text-gray-700">Date and time <span className="text-red-600">*</span><input name="scheduledAt" type="datetime-local" required className={`${inputClass} mt-1`} /></label>
          <label className="font-medium text-gray-700">Length (minutes)<input name="duration" type="number" min={10} max={480} defaultValue={60} className={`${inputClass} mt-1`} /></label>
          <label className="font-medium text-gray-700">Type<select name="type" className={`${inputClass} mt-1`}><option value="IN_PERSON">In person</option><option value="VIDEO">Video call</option><option value="PHONE">Phone</option></select></label>
          <label className="font-medium text-gray-700">Place or link<input name="location" maxLength={200} className={`${inputClass} mt-1`} /></label>
          <label className="col-span-2 font-medium text-gray-700">Interviewers (comma separated)<input name="interviewers" maxLength={500} className={`${inputClass} mt-1`} /></label>
          <div className="col-span-2"><Btns><button type="submit" disabled={run.isLoading} className="px-3 py-1.5 text-sm rounded-md bg-indigo-600 text-white disabled:opacity-50">Schedule</button></Btns></div>
        </form>
      )}

      <section>
        <h3 className="font-semibold text-gray-900 mb-2">Interviews</h3>
        {c.interviews.length === 0 ? <p className="text-gray-500">None yet.</p> : (
          <ul className="space-y-3">
            {c.interviews.map((iv) => (
              <li key={iv.id} className="rounded-md border border-gray-200 p-3">
                <p className="text-gray-900">{when(iv.scheduledAt)} · {iv.duration} min · {String(iv.type || '').replace('_', ' ').toLowerCase()}{iv.location ? ` · ${iv.location}` : ''}</p>
                {Array.isArray(iv.interviewers) && iv.interviewers.length > 0 && <p className="text-xs text-gray-500">With {iv.interviewers.join(', ')}</p>}
                {iv.status === 'COMPLETED' && <p className="mt-1 text-gray-700"><strong>{REC[iv.recommendation] || iv.recommendation}</strong>{iv.rating ? ` · ${iv.rating}/5` : ''} — {iv.feedback}</p>}
                {iv.status === 'CANCELLED' && <p className="mt-1 text-gray-500">Cancelled: {iv.cancelReason}</p>}
                {iv.status === 'NO_SHOW' && <p className="mt-1 text-gray-500">Candidate did not attend</p>}
                {iv.status === 'SCHEDULED' && canManage && (form === iv.id ? (
                  <form className="mt-2 grid grid-cols-2 gap-2" onSubmit={submit((b) => recruitmentAPI.recordInterview(iv.id, b))}>
                    <label className="font-medium text-gray-700">Outcome<select name="status" className={`${inputClass} mt-1`}><option value="COMPLETED">Completed</option><option value="NO_SHOW">Did not attend</option><option value="CANCELLED">Cancelled</option></select></label>
                    <label className="font-medium text-gray-700">Recommendation<select name="recommendation" className={`${inputClass} mt-1`}><option value="HIRE">Hire</option><option value="MAYBE">Maybe</option><option value="NO_HIRE">Do not hire</option></select></label>
                    <label className="font-medium text-gray-700">Rating (1–5)<input name="rating" type="number" min={1} max={5} className={`${inputClass} mt-1`} /></label>
                    <label className="font-medium text-gray-700">Cancel reason<input name="cancelReason" maxLength={300} className={`${inputClass} mt-1`} /></label>
                    <label className="col-span-2 font-medium text-gray-700">Feedback notes<textarea name="feedback" rows={3} maxLength={3000} className={`${inputClass} mt-1`} /></label>
                    <div className="col-span-2"><Btns><button type="submit" disabled={run.isLoading} className="px-3 py-1.5 text-sm rounded-md bg-indigo-600 text-white disabled:opacity-50">Save</button></Btns></div>
                  </form>
                ) : <button type="button" onClick={() => setForm(iv.id)} className="mt-1 text-indigo-600 hover:text-indigo-800">Record outcome</button>)}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

export default CandidatePanel
