// HR portal, Phase 8: Recruitment. "Done when": a candidate can go from opening to employee.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { api, adminToken, expectStatus, createDepartment, uid, todayLocal, addDays, createPersonWithRole } from './helpers.mjs'

let admin, hr, dept, job, cand
const pdf = (name) => {
  const form = new FormData()
  form.append('resume', new Blob([Buffer.from(`%PDF-1.4\n% ${name}\n`)], { type: 'application/pdf' }), `${name}.pdf`)
  return form
}
const candidateForm = (fields, withResume = true) => {
  const form = withResume ? pdf('cv') : new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  return form
}

before(async () => {
  admin = await adminToken()
  dept = await createDepartment(admin, `Hiring ${uid()}`)
  hr = await createPersonWithRole(admin, 'HR', { departmentId: dept.id })
})

test('HR opens a job and adds candidates with resumes', async () => {
  const t = hr.token
  assert.equal((await api('POST', '/recruitment/jobs', { token: t, body: { title: '', description: 'x' } })).status, 400, 'title required')
  assert.equal((await api('POST', '/recruitment/jobs', { token: t, body: { title: 'Dev', description: 'Build things', salaryMin: 50, salaryMax: 10 } })).status, 400, 'salary range')
  job = expectStatus(await api('POST', '/recruitment/jobs', { token: t, body: { title: `Backend Developer ${uid()}`, description: 'Node.js and PostgreSQL', departmentId: dept.id, vacancies: 1, employmentType: 'FULL_TIME' } }), 201).data.job
  assert.equal(job.status, 'OPEN')
  assert.equal(job.open, 1)

  const email = `cand.${uid()}@example.com`
  cand = expectStatus(await api('POST', `/recruitment/jobs/${job.id}/candidates`, { token: t, raw: true, body: candidateForm({ firstName: 'Asha', lastName: 'Kumar', email, phone: '+91 98765 43210', source: 'Referral' }) }), 201).data.candidate
  assert.equal(cand.status, 'APPLIED')
  assert.equal(cand.resumeFileName, 'cv.pdf')
  const dup = await api('POST', `/recruitment/jobs/${job.id}/candidates`, { token: t, raw: true, body: candidateForm({ firstName: 'Asha', lastName: 'K', email }, false) })
  assert.equal(dup.status, 400, 'same email twice for one job')
  const badFile = new FormData()
  badFile.append('resume', new Blob([Buffer.from('not a pdf')], { type: 'application/pdf' }), 'fake.pdf')
  for (const [k, v] of Object.entries({ firstName: 'Bad', lastName: 'File', email: `bad.${uid()}@example.com` })) badFile.append(k, v)
  assert.equal((await api('POST', `/recruitment/jobs/${job.id}/candidates`, { token: t, raw: true, body: badFile })).status, 400, 'file content checked')

  const dl = await fetch(`${process.env.TEST_BASE_URL}/recruitment/candidates/${cand.id}/resume`, { headers: { Authorization: `Bearer ${t}` } })
  assert.equal(dl.status, 200)
  assert.ok((await dl.text()).startsWith('%PDF'), 'resume downloads')
})

test('stages, interview scheduling and feedback', async () => {
  const t = hr.token
  expectStatus(await api('POST', `/recruitment/candidates/${cand.id}/stage`, { token: t, body: { stage: 'SCREENING' } }), 200)
  assert.equal((await api('POST', `/recruitment/candidates/${cand.id}/interviews`, { token: t, body: { scheduledAt: addDays(todayLocal(), -2) + 'T10:00:00Z' } })).status, 400, 'past time')
  const when = `${addDays(todayLocal(), 2)}T10:00:00.000Z`
  let c = expectStatus(await api('POST', `/recruitment/candidates/${cand.id}/interviews`, { token: t, body: { scheduledAt: when, duration: 45, type: 'VIDEO', interviewers: 'Tech Lead, HR' } }), 201).data.candidate
  assert.equal(c.status, 'INTERVIEW', 'moves to Interview when scheduled')
  const iv = c.interviews[0]
  assert.deepEqual(iv.interviewers, ['Tech Lead', 'HR'])
  assert.equal((await api('PATCH', `/recruitment/interviews/${iv.id}`, { token: t, body: { status: 'COMPLETED' } })).status, 400, 'feedback required')
  c = expectStatus(await api('PATCH', `/recruitment/interviews/${iv.id}`, { token: t, body: { status: 'COMPLETED', rating: 4, recommendation: 'HIRE', feedback: 'Strong on databases, good communication' } }), 200).data.candidate
  assert.equal(c.interviews[0].recommendation, 'HIRE')
  const ov = expectStatus(await api('GET', '/recruitment/overview', { token: t }), 200).data
  assert.ok(ov.openJobs >= 1 && ov.activeCandidates >= 1)

  // Hiring needs an offer first
  assert.equal((await api('POST', `/recruitment/candidates/${cand.id}/hire`, { token: t, body: { hireDate: todayLocal() } })).status, 400, 'offer first')
  expectStatus(await api('POST', `/recruitment/candidates/${cand.id}/stage`, { token: t, body: { stage: 'OFFER', offeredSalary: 720000, offerJoinDate: addDays(todayLocal(), 14) } }), 200)
})

test('hire turns the candidate into an employee in one step', async () => {
  const t = hr.token
  const joinDate = addDays(todayLocal(), 14)
  const res = expectStatus(await api('POST', `/recruitment/candidates/${cand.id}/hire`, { token: t, body: { hireDate: joinDate, employmentStatus: 'PROBATION' } }), 201).data
  const e = res.employee
  assert.match(e.employeeId, /^[A-Z]+-\d+$/, 'automatic employee ID')
  assert.equal(res.candidate.status, 'HIRED')
  assert.equal(res.candidate.employeeId, e.id)

  const prof = expectStatus(await api('GET', `/employees/${e.id}`, { token: admin }), 200).data
  assert.equal(prof.firstName, 'Asha')
  assert.equal(prof.department?.id, dept.id, 'department from the job')
  assert.equal(prof.employmentStatus, 'PROBATION')
  assert.ok(prof.probationEndDate, 'probation end suggested')
  const docs = expectStatus(await api('GET', `/employees/${e.id}/documents`, { token: t }), 200).data.documents
  assert.ok(docs.some((d) => d.documentType === 'RESUME'), 'resume copied to the employee\'s documents')
  const lists = expectStatus(await api('GET', `/employees/${e.id}/checklists`, { token: t }), 200).data
  assert.ok(lists.onboarding, 'onboarding checklist started')

  const after = expectStatus(await api('GET', `/recruitment/jobs/${job.id}`, { token: t }), 200).data.job
  assert.equal(after.status, 'CLOSED', 'job closes when all vacancies are filled')
  assert.equal(after.filled, 1)
  assert.equal((await api('POST', `/recruitment/candidates/${cand.id}/hire`, { token: t, body: { hireDate: joinDate } })).status, 400, 'cannot hire twice')
  assert.equal((await api('POST', `/recruitment/jobs/${job.id}/candidates`, { token: t, raw: true, body: candidateForm({ firstName: 'Late', lastName: 'Applicant', email: `late.${uid()}@example.com` }, false) })).status, 400, 'closed job takes no candidates')
})

test('rejection needs a reason; job status changes are recorded', async () => {
  const t = hr.token
  const j = expectStatus(await api('POST', '/recruitment/jobs', { token: t, body: { title: `QA Engineer ${uid()}`, description: 'Testing', departmentId: dept.id, vacancies: 2 } }), 201).data.job
  const c = expectStatus(await api('POST', `/recruitment/jobs/${j.id}/candidates`, { token: t, raw: true, body: candidateForm({ firstName: 'Ravi', lastName: 'S', email: `ravi.${uid()}@example.com` }, false) }), 201).data.candidate
  assert.equal((await api('POST', `/recruitment/candidates/${c.id}/stage`, { token: t, body: { stage: 'REJECTED' } })).status, 400)
  const r = expectStatus(await api('POST', `/recruitment/candidates/${c.id}/stage`, { token: t, body: { stage: 'REJECTED', reason: 'Not enough automation experience' } }), 200).data.candidate
  assert.equal(r.rejectionReason, 'Not enough automation experience')
  const listed = expectStatus(await api('GET', `/recruitment/jobs/${j.id}/candidates?stage=REJECTED`, { token: t }), 200).data.candidates
  assert.ok(listed.some((x) => x.id === c.id))
  expectStatus(await api('PATCH', `/recruitment/jobs/${j.id}/status`, { token: t, body: { status: 'ON_HOLD', reason: 'Budget review' } }), 200)
  const logs = expectStatus(await api('GET', '/audit-logs?resource=job_postings&limit=20', { token: t }), 200).data.logs
  assert.ok(logs.some((l) => l.resourceId === j.id && l.action === 'UPDATE'))
})

test('employees and managers have no access to recruitment', async () => {
  const emp = await createPersonWithRole(admin, 'EMPLOYEE')
  const mgr = await createPersonWithRole(admin, 'MANAGER')
  for (const tok of [emp.token, mgr.token]) {
    assert.equal((await api('GET', '/recruitment/jobs', { token: tok })).status, 403)
    assert.equal((await api('GET', `/recruitment/candidates/${cand.id}/resume`, { token: tok })).status, 403)
  }
  assert.equal((await api('GET', '/recruitment/jobs')).status, 401)
})
