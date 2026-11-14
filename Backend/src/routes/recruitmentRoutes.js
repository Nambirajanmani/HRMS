// src/routes/recruitmentRoutes.js  (mounted at /api/recruitment) — HR and Admin
//   GET    /overview                              open jobs, active candidates, interviews this week
//   GET    /jobs?status&departmentId&search       openings with candidate counts per stage
//   POST   /jobs                                  { title, description, departmentId?, positionId?, vacancies, ... }
//   GET    /jobs/:id      PUT /jobs/:id      PATCH /jobs/:id/status { status, reason? }
//   GET    /jobs/:id/candidates?stage&search
//   POST   /jobs/:id/candidates                   multipart: candidate fields + optional "resume" file
//   GET    /candidates/:id   PUT /candidates/:id
//   POST   /candidates/:id/resume                 multipart "resume"
//   GET    /candidates/:id/resume                 download
//   POST   /candidates/:id/stage                  { stage, reason?, offeredSalary?, offerJoinDate? }
//   POST   /candidates/:id/interviews             { scheduledAt, duration, type, location, interviewers }
//   PATCH  /interviews/:id                        { status: COMPLETED|CANCELLED|NO_SHOW, rating, recommendation, feedback, cancelReason }
//   POST   /candidates/:id/hire                   { hireDate, employmentStatus, departmentId?, positionId?, managerId? } -> employee
import express from 'express';
import multer from 'multer';
import { createReadStream } from 'node:fs';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { ValidationError } from '../utils/errors.js';
import { MAX_FILE_BYTES } from '../services/employeeDocumentService.js';
import {
  listJobs, getJob, createJob, updateJob, setJobStatus, listCandidates, getCandidate, addCandidate, updateCandidate,
  replaceResume, resumeForDownload, moveStage, scheduleInterview, recordInterview, hireCandidate, recruitmentOverview,
} from '../services/recruitmentService.js';

const router = express.Router();
const wrap = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (err) { next(err); } };
const view = [authenticate, requirePermission('recruitment.view')];
const manage = [authenticate, requirePermission('recruitment.manage')];
const upload = (req, res, next) => multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } }).single('resume')(req, res, (err) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return next(new ValidationError('The resume is larger than 10 MB', null, 'FILE_TOO_LARGE'));
  return next(err);
});
const ok = (res, data, message, code = 200) => res.status(code).json({ status: 'success', ...(message && { message }), data });

router.get('/overview', ...view, wrap(async (req, res) => ok(res, await recruitmentOverview())));
router.get('/jobs', ...view, wrap(async (req, res) => ok(res, { jobs: await listJobs({ status: req.query.status, departmentId: req.query.departmentId || undefined, search: req.query.search?.trim() || undefined }) })));
router.post('/jobs', ...manage, wrap(async (req, res) => ok(res, { job: await createJob(req.body, req) }, 'Job opening created', 201)));
router.get('/jobs/:id', ...view, wrap(async (req, res) => ok(res, { job: await getJob(req.params.id) })));
router.put('/jobs/:id', ...manage, wrap(async (req, res) => ok(res, { job: await updateJob(req.params.id, req.body, req) }, 'Job opening updated')));
router.patch('/jobs/:id/status', ...manage, wrap(async (req, res) => ok(res, { job: await setJobStatus(req.params.id, req.body, req) }, 'Status changed')));
router.get('/jobs/:id/candidates', ...view, wrap(async (req, res) => ok(res, { candidates: await listCandidates(req.params.id, { stage: req.query.stage, search: req.query.search?.trim() || undefined }) })));
router.post('/jobs/:id/candidates', ...manage, upload, wrap(async (req, res) => ok(res, { candidate: await addCandidate(req.params.id, req.body, req.file, req) }, 'Candidate added', 201)));
router.get('/candidates/:id', ...view, wrap(async (req, res) => ok(res, { candidate: await getCandidate(req.params.id) })));
router.put('/candidates/:id', ...manage, wrap(async (req, res) => ok(res, { candidate: await updateCandidate(req.params.id, req.body, req) }, 'Candidate updated')));
router.post('/candidates/:id/resume', ...manage, upload, wrap(async (req, res) => ok(res, { candidate: await replaceResume(req.params.id, req.file, req) }, 'Resume uploaded')));
router.get('/candidates/:id/resume', ...view, wrap(async (req, res) => {
  const f = await resumeForDownload(req.params.id);
  res.setHeader('Content-Type', f.mime || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.fileName || 'resume')}"; filename*=UTF-8''${encodeURIComponent(f.fileName || 'resume')}`);
  createReadStream(f.full).on('error', (e) => res.destroy(e)).pipe(res);
}));
router.post('/candidates/:id/stage', ...manage, wrap(async (req, res) => ok(res, { candidate: await moveStage(req.params.id, req.body, req) }, 'Stage updated')));
router.post('/candidates/:id/interviews', ...manage, wrap(async (req, res) => ok(res, { candidate: await scheduleInterview(req.params.id, req.body, req) }, 'Interview scheduled', 201)));
router.patch('/interviews/:id', ...manage, wrap(async (req, res) => ok(res, { candidate: await recordInterview(req.params.id, req.body, req) }, 'Interview updated')));
router.post('/candidates/:id/hire', ...manage, wrap(async (req, res) => {
  const result = await hireCandidate(req.params.id, req.body, req);
  ok(res, result, `Hired: employee ${result.employee.employeeId} created with an onboarding checklist`, 201);
}));

export default router;
