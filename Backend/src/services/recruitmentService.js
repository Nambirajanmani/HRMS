// Recruitment: job openings -> candidates -> stages (applied, screening, interview, offer) ->
// hire, which creates the employee record in one step (with onboarding checklist and the
// resume copied into their documents).
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { STORAGE_ROOT, checkUploadedFile, safeDisplayName } from './employeeDocumentService.js';
import { createEmployee } from './employeeService.js';
import { like } from '../utils/dbText.js';

export const STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED'];
const OPEN_STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER'];
const JOB_STATUSES = ['OPEN', 'ON_HOLD', 'CLOSED', 'CANCELLED'];
const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT'];
const CANDIDATE_ROOT = path.join(STORAGE_ROOT, '_candidates');
const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && dayKey(v).toISOString().startsWith(v);

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};
const blank = (v) => (v === '' || v === null ? undefined : v);
const optText = (max) => z.preprocess(blank, z.string().trim().max(max).optional());
const optId = z.preprocess(blank, z.string().uuid().optional());
const optDate = (label) => z.preprocess(blank, z.string().refine(isDate, `${label} must be a date (YYYY-MM-DD)`).optional());

// ---------------------------------------------------------------------------
// Job openings
// ---------------------------------------------------------------------------

const jobSchema = z.object({
  title: z.string({ required_error: 'Title is required' }).trim().min(2, 'Title is required').max(150),
  description: z.string({ required_error: 'Add a short description' }).trim().min(5, 'Add a short description').max(5000),
  departmentId: optId,
  positionId: optId,
  vacancies: z.preprocess((v) => (blank(v) === undefined ? 1 : Number(v)), z.number().int().min(1, 'At least 1 vacancy').max(500)),
  employmentType: z.preprocess(blank, z.enum(EMPLOYMENT_TYPES).optional()),
  location: optText(150),
  salaryMin: z.preprocess((v) => (blank(v) === undefined ? undefined : Number(v)), z.number().min(0).optional()),
  salaryMax: z.preprocess((v) => (blank(v) === undefined ? undefined : Number(v)), z.number().min(0).optional()),
  expiresAt: optDate('Closing date'),
});

const jobInclude = { department: { select: { id: true, name: true } }, position: { select: { id: true, title: true } } };

const withCounts = async (jobs) => {
  if (!jobs.length) return [];
  const grouped = await prisma.jobApplication.groupBy({ by: ['jobPostingId', 'status'], where: { jobPostingId: { in: jobs.map((j) => j.id) } }, _count: { _all: true } });
  return jobs.map((j) => {
    const counts = Object.fromEntries(STAGES.map((s) => [s, 0]));
    grouped.filter((g) => g.jobPostingId === j.id).forEach((g) => { if (g.status in counts) counts[g.status] = g._count._all; });
    return { ...j, counts, candidates: Object.values(counts).reduce((a, b) => a + b, 0), filled: counts.HIRED, open: Math.max(0, j.vacancies - counts.HIRED) };
  });
};

export const listJobs = async ({ status, departmentId, search } = {}) => {
  const jobs = await prisma.jobPosting.findMany({
    where: {
      ...(status && status !== 'ALL' && { status }),
      ...(departmentId && { departmentId }),
      ...(search && { title: like(search) }),
    },
    include: jobInclude,
    orderBy: [{ status: 'asc' }, { postedAt: 'desc' }],
  });
  return withCounts(jobs);
};

export const getJob = async (id) => {
  const job = await prisma.jobPosting.findUnique({ where: { id }, include: jobInclude });
  if (!job) throw new NotFoundError('Job opening not found');
  return (await withCounts([job]))[0];
};

const checkJob = async (input) => {
  if (input.salaryMin !== undefined && input.salaryMax !== undefined && input.salaryMin > input.salaryMax) {
    throw new ValidationError('Minimum salary cannot be above maximum', null, 'INVALID_RANGE');
  }
  if (input.departmentId && !(await prisma.department.findFirst({ where: { id: input.departmentId, isActive: true } }))) {
    throw new ValidationError('Choose an active department', null, 'INVALID_DEPARTMENT');
  }
  if (input.positionId && !(await prisma.position.findUnique({ where: { id: input.positionId } }))) {
    throw new ValidationError('Choose a valid designation', null, 'INVALID_POSITION');
  }
};

export const createJob = async (body, req) => {
  const input = parse(jobSchema, body);
  await checkJob(input);
  const job = await prisma.jobPosting.create({
    data: { ...input, expiresAt: input.expiresAt ? dayKey(input.expiresAt) : null, status: 'OPEN', createdById: req.user.id },
    include: jobInclude,
  });
  await createAuditLog(req.user.id, 'CREATE', 'job_postings', job.id, null, { title: job.title, vacancies: job.vacancies, department: job.department?.name }, req);
  return getJob(job.id);
};

export const updateJob = async (id, body, req) => {
  const existing = await prisma.jobPosting.findUnique({ where: { id } });
  if (!existing) throw new NotFoundError('Job opening not found');
  const input = parse(jobSchema.partial(), body);
  await checkJob({ salaryMin: existing.salaryMin ?? undefined, salaryMax: existing.salaryMax ?? undefined, ...input });
  const job = await prisma.jobPosting.update({
    where: { id },
    data: { ...input, ...('expiresAt' in input && { expiresAt: input.expiresAt ? dayKey(input.expiresAt) : null }) },
  });
  await createAuditLog(req.user.id, 'UPDATE', 'job_postings', id, { title: existing.title, vacancies: existing.vacancies }, { title: job.title, vacancies: job.vacancies }, req);
  return getJob(id);
};

export const setJobStatus = async (id, body, req) => {
  const { status, reason } = parse(z.object({ status: z.enum(JOB_STATUSES), reason: optText(300) }), body);
  const job = await prisma.jobPosting.findUnique({ where: { id } });
  if (!job) throw new NotFoundError('Job opening not found');
  if (job.status === status) throw new ValidationError(`Already ${status.toLowerCase().replace('_', ' ')}`, null, 'NO_CHANGE');
  await prisma.jobPosting.update({ where: { id }, data: { status, closedAt: ['CLOSED', 'CANCELLED'].includes(status) ? new Date() : null } });
  await createAuditLog(req.user.id, 'UPDATE', 'job_postings', id, { status: job.status }, { status, reason: reason || null, title: job.title }, req);
  return getJob(id);
};

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

const candidateSchema = z.object({
  firstName: z.string({ required_error: 'First name is required' }).trim().min(1, 'First name is required').max(50),
  lastName: z.string({ required_error: 'Last name is required' }).trim().min(1, 'Last name is required').max(50),
  email: z.string({ required_error: 'Email is required' }).trim().toLowerCase().email('Invalid email address'),
  phone: z.preprocess(blank, z.string().trim().regex(/^\+?[\d\s()-]{7,20}$/, 'Invalid phone number').optional()),
  source: optText(100),
  coverLetter: optText(5000),
  notes: optText(2000),
});

const candidateSelect = {
  id: true, jobPostingId: true, firstName: true, lastName: true, email: true, phone: true, source: true, coverLetter: true,
  status: true, appliedAt: true, stageChangedAt: true, notes: true, rating: true, rejectionReason: true,
  offeredSalary: true, offerJoinDate: true, employeeId: true, resumeFileName: true, resumeSize: true,
  jobPosting: { select: { id: true, title: true, status: true } },
  interviews: { orderBy: { scheduledAt: 'asc' } },
};

const getCandidateOrThrow = async (id) => {
  const c = await prisma.jobApplication.findUnique({ where: { id }, select: candidateSelect });
  if (!c) throw new NotFoundError('Candidate not found');
  return c;
};

export const listCandidates = async (jobId, { stage, search } = {}) => prisma.jobApplication.findMany({
  where: {
    jobPostingId: jobId,
    ...(stage && stage !== 'ALL' && { status: stage }),
    ...(search && { OR: [{ firstName: like(search) }, { lastName: like(search) }, { email: like(search) }] }),
  },
  select: candidateSelect,
  orderBy: [{ appliedAt: 'desc' }],
});

export const getCandidate = getCandidateOrThrow;

const saveResume = async (candidateId, file) => {
  const { ext, mime } = checkUploadedFile(file);
  const relative = path.join(candidateId, `${randomUUID()}${ext}`);
  const full = path.resolve(CANDIDATE_ROOT, relative);
  if (!full.startsWith(path.resolve(CANDIDATE_ROOT))) throw new ValidationError('Invalid file path', null, 'INVALID_PATH');
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, file.buffer, { flag: 'wx' });
  return { resumePath: relative, resumeFileName: safeDisplayName(file.originalname), resumeMime: mime, resumeSize: file.size };
};

export const addCandidate = async (jobId, body, file, req) => {
  const job = await prisma.jobPosting.findUnique({ where: { id: jobId } });
  if (!job) throw new NotFoundError('Job opening not found');
  if (job.status !== 'OPEN') throw new ValidationError('Candidates can only be added to an open job', null, 'JOB_NOT_OPEN');
  const input = parse(candidateSchema, body);
  if (await prisma.jobApplication.findFirst({ where: { jobPostingId: jobId, email: input.email } })) {
    throw new ValidationError('This person has already applied for this job', null, 'DUPLICATE_CANDIDATE');
  }
  if (file) checkUploadedFile(file); // reject a bad file before creating anything
  const candidate = await prisma.jobApplication.create({
    data: { ...input, jobPostingId: jobId, status: 'APPLIED', stageChangedAt: new Date(), createdById: req.user.id },
  });
  if (file) {
    const resume = await saveResume(candidate.id, file);
    await prisma.jobApplication.update({ where: { id: candidate.id }, data: resume });
  }
  await createAuditLog(req.user.id, 'CREATE', 'candidates', candidate.id, null, { job: job.title, name: `${input.firstName} ${input.lastName}`, email: input.email, resume: !!file }, req);
  return getCandidateOrThrow(candidate.id);
};

export const updateCandidate = async (id, body, req) => {
  const c = await getCandidateOrThrow(id);
  if (c.status === 'HIRED') throw new ValidationError('This candidate is already an employee; edit the employee record instead', null, 'HIRED');
  const input = parse(candidateSchema.partial().extend({ rating: z.preprocess((v) => (blank(v) === undefined ? undefined : Number(v)), z.number().int().min(1).max(5).optional()) }), body);
  if (input.email && input.email !== c.email && await prisma.jobApplication.findFirst({ where: { jobPostingId: c.jobPostingId, email: input.email, id: { not: id } } })) {
    throw new ValidationError('Another candidate for this job has that email', null, 'DUPLICATE_CANDIDATE');
  }
  await prisma.jobApplication.update({ where: { id }, data: input });
  await createAuditLog(req.user.id, 'UPDATE', 'candidates', id, { email: c.email, rating: c.rating }, input, req);
  return getCandidateOrThrow(id);
};

export const replaceResume = async (id, file, req) => {
  const c = await prisma.jobApplication.findUnique({ where: { id } });
  if (!c) throw new NotFoundError('Candidate not found');
  const resume = await saveResume(id, file);
  await prisma.jobApplication.update({ where: { id }, data: resume });
  if (c.resumePath) await fs.unlink(path.resolve(CANDIDATE_ROOT, c.resumePath)).catch(() => {});
  await createAuditLog(req.user.id, 'UPDATE', 'candidates', id, null, { resume: resume.resumeFileName }, req);
  return getCandidateOrThrow(id);
};

export const resumeForDownload = async (id) => {
  const c = await prisma.jobApplication.findUnique({ where: { id } });
  if (!c?.resumePath) throw new NotFoundError('No resume uploaded');
  const full = path.resolve(CANDIDATE_ROOT, c.resumePath);
  if (!full.startsWith(path.resolve(CANDIDATE_ROOT))) throw new NotFoundError('No resume uploaded');
  return { full, fileName: c.resumeFileName, mime: c.resumeMime, size: c.resumeSize };
};

// Move through the hiring stages. HIRED only happens through hire(); REJECTED needs a reason.
const stageSchema = z.object({
  stage: z.enum(['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'REJECTED'], { errorMap: () => ({ message: 'Choose a stage' }) }),
  reason: optText(500),
  offeredSalary: z.preprocess((v) => (blank(v) === undefined ? undefined : Number(v)), z.number().min(0).optional()),
  offerJoinDate: optDate('Joining date'),
});

export const moveStage = async (id, body, req) => {
  const input = parse(stageSchema, body);
  const c = await getCandidateOrThrow(id);
  if (c.status === 'HIRED') throw new ValidationError('This candidate has already been hired', null, 'HIRED');
  if (c.status === input.stage) throw new ValidationError(`Already at ${input.stage.toLowerCase()}`, null, 'NO_CHANGE');
  if (input.stage === 'REJECTED' && (!input.reason || input.reason.length < 3)) throw new ValidationError('Give a reason for rejecting', null, 'REASON_REQUIRED');
  const now = new Date();
  await prisma.jobApplication.update({
    where: { id },
    data: {
      status: input.stage, stageChangedAt: now,
      ...(input.stage === 'SCREENING' && { screenedAt: now }),
      ...(input.stage === 'REJECTED' ? { rejectionReason: input.reason } : { rejectionReason: null }),
      ...(input.stage === 'OFFER' && { offeredSalary: input.offeredSalary ?? null, offerJoinDate: input.offerJoinDate ? dayKey(input.offerJoinDate) : null }),
    },
  });
  await createAuditLog(req.user.id, input.stage === 'REJECTED' ? 'REJECT' : 'UPDATE', 'candidates', id,
    { stage: c.status }, { stage: input.stage, reason: input.reason || null, job: c.jobPosting.title }, req);
  return getCandidateOrThrow(id);
};

// ---------------------------------------------------------------------------
// Interviews
// ---------------------------------------------------------------------------

const interviewSchema = z.object({
  scheduledAt: z.string({ required_error: 'Choose the date and time' }).refine((v) => !Number.isNaN(Date.parse(v)), 'Choose the date and time'),
  duration: z.preprocess((v) => (blank(v) === undefined ? 60 : Number(v)), z.number().int().min(10).max(480)),
  type: z.preprocess(blank, z.enum(['IN_PERSON', 'VIDEO', 'PHONE']).default('IN_PERSON')),
  location: optText(200),
  interviewers: z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v ?? []), z.array(z.string().trim().min(1).max(100)).max(10)),
});

export const scheduleInterview = async (candidateId, body, req) => {
  const c = await getCandidateOrThrow(candidateId);
  if (!OPEN_STAGES.includes(c.status)) throw new ValidationError(`Cannot interview a candidate who is ${c.status.toLowerCase()}`, null, 'NOT_ACTIVE');
  const input = parse(interviewSchema, body);
  if (new Date(input.scheduledAt) < new Date(Date.now() - 5 * 60000)) throw new ValidationError('Interviews are scheduled in the future', null, 'PAST_TIME');
  const interview = await prisma.interview.create({
    data: { applicationId: candidateId, scheduledAt: new Date(input.scheduledAt), duration: input.duration, type: input.type, location: input.location || null, interviewers: input.interviewers, status: 'SCHEDULED', createdById: req.user.id },
  });
  if (['APPLIED', 'SCREENING'].includes(c.status)) {
    await prisma.jobApplication.update({ where: { id: candidateId }, data: { status: 'INTERVIEW', stageChangedAt: new Date() } });
  }
  await createAuditLog(req.user.id, 'CREATE', 'interviews', interview.id, null, { candidate: `${c.firstName} ${c.lastName}`, at: input.scheduledAt, interviewers: input.interviewers }, req);
  return getCandidateOrThrow(candidateId);
};

const feedbackSchema = z.object({
  status: z.enum(['COMPLETED', 'CANCELLED', 'NO_SHOW']),
  rating: z.preprocess((v) => (blank(v) === undefined ? undefined : Number(v)), z.number().int().min(1).max(5).optional()),
  recommendation: z.preprocess(blank, z.enum(['HIRE', 'NO_HIRE', 'MAYBE']).optional()),
  feedback: optText(3000),
  cancelReason: optText(300),
});

export const recordInterview = async (interviewId, body, req) => {
  const input = parse(feedbackSchema, body);
  const iv = await prisma.interview.findUnique({ where: { id: interviewId } });
  if (!iv) throw new NotFoundError('Interview not found');
  if (iv.status !== 'SCHEDULED') throw new ValidationError(`This interview is already ${iv.status.toLowerCase()}`, null, 'NOT_SCHEDULED');
  if (input.status === 'COMPLETED' && (!input.feedback || input.feedback.length < 5 || !input.recommendation)) {
    throw new ValidationError('Add feedback notes and a recommendation', null, 'FEEDBACK_REQUIRED');
  }
  if (input.status === 'CANCELLED' && !input.cancelReason) throw new ValidationError('Give a reason for cancelling', null, 'REASON_REQUIRED');
  await prisma.interview.update({ where: { id: interviewId }, data: input });
  await createAuditLog(req.user.id, 'UPDATE', 'interviews', interviewId, { status: 'SCHEDULED' }, input, req);
  return getCandidateOrThrow(iv.applicationId);
};

// ---------------------------------------------------------------------------
// Hire: candidate -> employee in one step
// ---------------------------------------------------------------------------

const hireSchema = z.object({
  hireDate: z.string({ required_error: 'Joining date is required' }).refine(isDate, 'Joining date must be a date (YYYY-MM-DD)'),
  employmentStatus: z.enum(['ACTIVE', 'PROBATION']).default('PROBATION'),
  departmentId: optId,
  positionId: optId,
  managerId: optId,
  employmentType: z.preprocess(blank, z.enum(EMPLOYMENT_TYPES).optional()),
});

export const hireCandidate = async (candidateId, body, req) => {
  const input = parse(hireSchema, body);
  const c = await prisma.jobApplication.findUnique({ where: { id: candidateId }, include: { jobPosting: true } });
  if (!c) throw new NotFoundError('Candidate not found');
  if (c.status === 'HIRED' || c.employeeId) throw new ValidationError('This candidate has already been hired', null, 'HIRED');
  if (c.status !== 'OFFER') throw new ValidationError('Move the candidate to Offer before hiring', null, 'NOT_OFFERED');
  const job = c.jobPosting;

  // The usual employee rules apply (unique email, valid manager, automatic ID, onboarding checklist)
  const employee = await createEmployee({
    firstName: c.firstName, lastName: c.lastName, email: c.email, phone: c.phone || undefined,
    hireDate: input.hireDate, employmentStatus: input.employmentStatus,
    departmentId: input.departmentId || job.departmentId || undefined,
    positionId: input.positionId || job.positionId || undefined,
    managerId: input.managerId || undefined,
    employmentType: input.employmentType || job.employmentType,
    ...(c.offeredSalary && { baseSalary: c.offeredSalary }),
  }, req, { allowDuplicateName: true });

  await prisma.jobApplication.update({ where: { id: candidateId }, data: { status: 'HIRED', stageChangedAt: new Date(), employeeId: employee.id } });

  // Resume becomes the employee's first document
  if (c.resumePath) {
    try {
      const src = path.resolve(CANDIDATE_ROOT, c.resumePath);
      const relative = path.join(employee.id, `${randomUUID()}${path.extname(c.resumePath)}`);
      const dest = path.resolve(STORAGE_ROOT, relative);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(src, dest);
      await prisma.document.create({
        data: { employeeId: employee.id, title: 'Resume', documentType: 'RESUME', fileName: c.resumeFileName || 'resume', filePath: relative, fileSize: c.resumeSize || 0, mimeType: c.resumeMime || 'application/octet-stream', uploadedById: req.user.employee?.id || null },
      });
    } catch { /* the hire stands even if the copy fails; the resume stays on the candidate */ }
  }

  // Close the opening once every vacancy is filled
  const hired = await prisma.jobApplication.count({ where: { jobPostingId: job.id, status: 'HIRED' } });
  if (hired >= job.vacancies && job.status === 'OPEN') {
    await prisma.jobPosting.update({ where: { id: job.id }, data: { status: 'CLOSED', closedAt: new Date() } });
  }
  await createAuditLog(req.user.id, 'APPROVE', 'candidates', candidateId, { stage: 'OFFER' },
    { stage: 'HIRED', employee: employee.employeeId, job: job.title, jobClosed: hired >= job.vacancies }, req);
  return { employee, candidate: await getCandidateOrThrow(candidateId) };
};

export const recruitmentOverview = async () => {
  const [openJobs, active, upcoming] = await Promise.all([
    prisma.jobPosting.count({ where: { status: 'OPEN' } }),
    prisma.jobApplication.count({ where: { status: { in: OPEN_STAGES } } }),
    prisma.interview.findMany({
      where: { status: 'SCHEDULED', scheduledAt: { gte: new Date(), lte: new Date(Date.now() + 7 * 86400000) } },
      orderBy: { scheduledAt: 'asc' }, take: 10,
      include: { application: { select: { id: true, firstName: true, lastName: true, jobPostingId: true, jobPosting: { select: { title: true } } } } },
    }),
  ]);
  return { openJobs, activeCandidates: active, upcomingInterviews: upcoming };
};
