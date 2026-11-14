// Employee lifecycle beyond hire/exit: onboarding and offboarding checklists, probation
// confirmation, and the planned exit (resignation + notice period).
//
// Checklist items are rows in checklist_items. Standard items are listed below; "auto" items
// tick themselves from the employee's data every time the checklist is read, so they can
// never disagree with reality. HR ticks the others (date and person are recorded) and may
// add custom items.
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import prisma from '../config/prisma.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { getSettings } from './settingsStore.js';
import { loadRules, todayLocal } from './attendanceEngine.js';

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
export const TYPES = ['ONBOARDING', 'OFFBOARDING'];
const EXIT_TYPES = ['RESIGNATION', 'TERMINATION', 'RETIREMENT', 'END_OF_CONTRACT', 'OTHER'];

// isDone(employee, today) decides auto items; null = HR ticks it
export const STANDARD_ITEMS = {
  ONBOARDING: [
    { key: 'profile', label: 'Profile created', isDone: () => true },
    { key: 'documents', label: 'Documents collected (ID proof, offer letter, certificates)', isDone: null },
    { key: 'login', label: 'Login created', isDone: (e) => !!e.user?.isActive },
    { key: 'placement', label: 'Department and manager assigned', isDone: (e) => !!e.departmentId && (!!e.managerId || e.managedDepartments.length > 0) },
    { key: 'equipment', label: 'Equipment and system access given', isDone: null },
    { key: 'orientation', label: 'Orientation done', isDone: null },
  ],
  OFFBOARDING: [
    { key: 'resignation', label: 'Resignation recorded', isDone: (e) => !!e.resignationDate },
    { key: 'notice', label: 'Notice period served', isDone: (e, today) => !!e.plannedExitDate && ymd(e.plannedExitDate) <= today },
    { key: 'handover', label: 'Work handed over', isDone: null },
    { key: 'clearance', label: 'Clearance: assets returned, dues cleared', isDone: null },
    { key: 'settlement', label: 'Final settlement done', isDone: null },
    { key: 'login', label: 'Login disabled', isDone: (e) => !e.user || !e.user.isActive },
  ],
};

const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const addDays = (s, n) => { const d = dayKey(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const addMonths = (s, n) => {
  const [y, m, d] = s.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate(); // clamp 31 Jan + 1 month -> 28/29 Feb
  return ymd(new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))));
};
const today = async () => todayLocal(await loadRules());

const parse = (schema, data) => {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const errors = r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message }));
    throw new ValidationError(errors[0].message, errors, 'VALIDATION_FAILED');
  }
  return r.data;
};
const dateField = (label) => z.string({ required_error: `${label} is required` })
  .regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a date (YYYY-MM-DD)`)
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && dayKey(v).toISOString().startsWith(v), `${label} is not a valid date`);

const employeeForChecklist = (id) => prisma.employee.findUnique({
  where: { id },
  select: {
    id: true, employeeId: true, firstName: true, lastName: true, employmentStatus: true, hireDate: true,
    departmentId: true, managerId: true, probationEndDate: true, confirmedAt: true,
    resignationDate: true, plannedExitDate: true, exitType: true, terminationDate: true,
    user: { select: { isActive: true } },
    managedDepartments: { where: { isActive: true }, select: { id: true } },
    _count: { select: { documents: true } },
  },
});

// ---------------------------------------------------------------------------
// Checklists
// ---------------------------------------------------------------------------

export const ensureChecklist = async (employeeId, type, client = prisma) => {
  const existing = await client.checklistItem.findMany({ where: { employeeId, type }, select: { key: true } });
  const have = new Set(existing.map((i) => i.key));
  const missing = STANDARD_ITEMS[type].map((item, i) => ({ item, i })).filter(({ item }) => !have.has(item.key));
  if (missing.length) {
    await client.checklistItem.createMany({
      data: missing.map(({ item, i }) => ({ employeeId, type, key: item.key, label: item.label, sortOrder: i * 10, auto: !!item.isDone })),
      skipDuplicates: true,
    });
  }
};

// Bring auto items in line with the employee's data
const syncAuto = async (employee, items, todayYmd) => {
  for (const it of items) {
    if (!it.auto) continue;
    const def = STANDARD_ITEMS[it.type].find((d) => d.key === it.key);
    if (!def?.isDone) continue;
    const done = !!def.isDone(employee, todayYmd);
    if (done && it.status !== 'DONE') {
      Object.assign(it, await prisma.checklistItem.update({ where: { id: it.id }, data: { status: 'DONE', completedAt: new Date(), completedById: null } }));
    } else if (!done && it.status === 'DONE') {
      Object.assign(it, await prisma.checklistItem.update({ where: { id: it.id }, data: { status: 'PENDING', completedAt: null, completedById: null } }));
    }
  }
};

const summarize = (items) => {
  const counted = items.filter((i) => i.status !== 'NOT_APPLICABLE');
  const done = counted.filter((i) => i.status === 'DONE').length;
  return { done, total: counted.length, percent: counted.length ? Math.round((done / counted.length) * 100) : 100, complete: done === counted.length };
};

const itemSelect = {
  id: true, type: true, key: true, label: true, sortOrder: true, auto: true, status: true, assignedTo: true,
  dueDate: true, completedAt: true, note: true,
  completedBy: { select: { email: true, employee: { select: { firstName: true, lastName: true } } } },
};
const present = (i) => ({
  ...i,
  custom: i.key.startsWith('custom-'),
  completedByName: i.completedBy ? (i.completedBy.employee ? `${i.completedBy.employee.firstName} ${i.completedBy.employee.lastName}` : i.completedBy.email) : (i.status === 'DONE' && i.auto ? 'Automatic' : null),
  completedBy: undefined,
});

export const getChecklists = async (employeeId) => {
  const employee = await employeeForChecklist(employeeId);
  if (!employee) throw new NotFoundError('Employee not found');
  const t = await today();
  const items = await prisma.checklistItem.findMany({ where: { employeeId }, select: itemSelect, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
  await syncAuto(employee, items, t);
  const out = {};
  for (const type of TYPES) {
    const list = items.filter((i) => i.type === type);
    out[type.toLowerCase()] = list.length ? { items: list.map(present), ...summarize(list) } : null;
  }
  return {
    ...out,
    employee: {
      id: employee.id, employmentStatus: employee.employmentStatus, documents: employee._count.documents,
      probationEndDate: employee.probationEndDate, confirmedAt: employee.confirmedAt,
      resignationDate: employee.resignationDate, plannedExitDate: employee.plannedExitDate, exitType: employee.exitType,
    },
    noticePeriodDays: (await getSettings(['employment.noticePeriodDays']))['employment.noticePeriodDays'],
  };
};

export const startOnboarding = async (employeeId, req) => {
  const employee = await employeeForChecklist(employeeId);
  if (!employee) throw new NotFoundError('Employee not found');
  if (!WORKING.includes(employee.employmentStatus)) throw new ValidationError('Onboarding is only for current employees', null, 'NOT_WORKING');
  await ensureChecklist(employeeId, 'ONBOARDING');
  await createAuditLog(req.user.id, 'CREATE', 'checklists', employeeId, null, { type: 'ONBOARDING', employee: employee.employeeId }, req);
  return getChecklists(employeeId);
};

const itemUpdateSchema = z.object({
  status: z.enum(['PENDING', 'DONE', 'NOT_APPLICABLE']).optional(),
  assignedTo: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(100).nullable().optional()),
  dueDate: z.preprocess((v) => (v === '' ? null : v), dateField('Due date').nullable().optional()),
  note: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(300).nullable().optional()),
});

export const updateItem = async (employeeId, itemId, body, req) => {
  const input = parse(itemUpdateSchema, body);
  const item = await prisma.checklistItem.findFirst({ where: { id: itemId, employeeId } });
  if (!item) throw new NotFoundError('Checklist item not found');
  if (item.auto && input.status && input.status !== 'NOT_APPLICABLE' && input.status !== item.status) {
    throw new ValidationError('This item ticks itself from the employee\'s record (for example once the login is approved). Update the record instead.', null, 'AUTO_ITEM');
  }
  if (input.status === 'NOT_APPLICABLE' && !(input.note || item.note)) {
    throw new ValidationError('Add a note explaining why this item does not apply', null, 'NOTE_REQUIRED');
  }
  const data = {
    ...('assignedTo' in input && { assignedTo: input.assignedTo }),
    ...('dueDate' in input && { dueDate: input.dueDate ? dayKey(input.dueDate) : null }),
    ...('note' in input && { note: input.note }),
  };
  if (input.status && input.status !== item.status) {
    data.status = input.status;
    data.completedAt = input.status === 'PENDING' ? null : new Date();
    data.completedById = input.status === 'PENDING' ? null : req.user.id;
  }
  const updated = await prisma.checklistItem.update({ where: { id: item.id }, data });
  await createAuditLog(req.user.id, 'UPDATE', 'checklists', employeeId,
    { item: item.label, status: item.status, assignedTo: item.assignedTo },
    { item: item.label, status: updated.status, assignedTo: updated.assignedTo, note: updated.note }, req);
  return getChecklists(employeeId);
};

export const addCustomItem = async (employeeId, type, body, req) => {
  if (!TYPES.includes(type)) throw new ValidationError('Unknown checklist', null, 'INVALID_TYPE');
  const input = parse(z.object({
    label: z.string({ required_error: 'Describe the task' }).trim().min(2, 'Describe the task').max(150),
    assignedTo: z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().max(100).optional()),
    dueDate: z.preprocess((v) => (v === '' ? undefined : v), dateField('Due date').optional()),
  }), body);
  const exists = await prisma.checklistItem.count({ where: { employeeId, type } });
  if (!exists) throw new ValidationError(`Start the ${type.toLowerCase()} checklist first`, null, 'NO_CHECKLIST');
  const max = await prisma.checklistItem.aggregate({ where: { employeeId, type }, _max: { sortOrder: true } });
  await prisma.checklistItem.create({
    data: {
      employeeId, type, key: `custom-${randomUUID()}`, label: input.label, sortOrder: (max._max.sortOrder || 0) + 10,
      assignedTo: input.assignedTo || null, dueDate: input.dueDate ? dayKey(input.dueDate) : null,
    },
  });
  await createAuditLog(req.user.id, 'CREATE', 'checklists', employeeId, null, { type, item: input.label }, req);
  return getChecklists(employeeId);
};

export const deleteCustomItem = async (employeeId, itemId, req) => {
  const item = await prisma.checklistItem.findFirst({ where: { id: itemId, employeeId } });
  if (!item) throw new NotFoundError('Checklist item not found');
  if (!item.key.startsWith('custom-')) throw new ValidationError('Standard items cannot be removed; mark them "not applicable" instead', null, 'STANDARD_ITEM');
  await prisma.checklistItem.delete({ where: { id: item.id } });
  await createAuditLog(req.user.id, 'DELETE', 'checklists', employeeId, { type: item.type, item: item.label }, null, req);
  return getChecklists(employeeId);
};

// ---------------------------------------------------------------------------
// Probation
// ---------------------------------------------------------------------------

export const defaultProbationEnd = async (hireYmd) => {
  const months = (await getSettings(['employment.probationMonths']))['employment.probationMonths'];
  return months > 0 ? addMonths(hireYmd, months) : null;
};

export const confirmProbation = async (employeeId, body, req) => {
  const { note } = parse(z.object({ note: z.preprocess((v) => (v === '' ? undefined : v), z.string().trim().max(300).optional()) }), body);
  const e = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!e) throw new NotFoundError('Employee not found');
  if (e.employmentStatus !== 'PROBATION') throw new ValidationError('This employee is not on probation', null, 'NOT_ON_PROBATION');
  const t = await today();
  const updated = await prisma.employee.update({ where: { id: employeeId }, data: { employmentStatus: 'ACTIVE', confirmedAt: dayKey(t), updatedById: req.user.id } });
  await createAuditLog(req.user.id, 'APPROVE', 'employees', employeeId,
    { employmentStatus: 'PROBATION', probationEndDate: ymd(e.probationEndDate) },
    { employmentStatus: 'ACTIVE', confirmedAt: t, note: note || null, action: 'probation confirmed' }, req);
  return updated;
};

export const extendProbation = async (employeeId, body, req) => {
  const input = parse(z.object({
    newEndDate: dateField('New probation end date'),
    reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(300),
  }), body);
  const e = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!e) throw new NotFoundError('Employee not found');
  if (e.employmentStatus !== 'PROBATION') throw new ValidationError('This employee is not on probation', null, 'NOT_ON_PROBATION');
  const current = ymd(e.probationEndDate);
  if (current && input.newEndDate <= current) throw new ValidationError(`The new end date must be after the current one (${current})`, null, 'NOT_LATER');
  if (input.newEndDate <= ymd(e.hireDate)) throw new ValidationError('The probation end must be after the joining date', null, 'INVALID_PROBATION');
  const updated = await prisma.employee.update({ where: { id: employeeId }, data: { probationEndDate: dayKey(input.newEndDate), updatedById: req.user.id } });
  await createAuditLog(req.user.id, 'UPDATE', 'employees', employeeId, { probationEndDate: current },
    { probationEndDate: input.newEndDate, reason: input.reason, action: 'probation extended' }, req);
  return updated;
};

// ---------------------------------------------------------------------------
// Offboarding (planned exit)
// ---------------------------------------------------------------------------

export const startOffboarding = async (employeeId, body, req) => {
  const input = parse(z.object({
    resignationDate: dateField('Resignation / notice date'),
    lastWorkingDay: z.preprocess((v) => (v === '' ? undefined : v), dateField('Last working day').optional()),
    exitType: z.enum(EXIT_TYPES).default('RESIGNATION'),
    reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(500),
  }), body);
  const e = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!e) throw new NotFoundError('Employee not found');
  if (!WORKING.includes(e.employmentStatus)) throw new ValidationError('Offboarding is only for current employees', null, 'NOT_WORKING');
  if (e.resignationDate) throw new ValidationError('Offboarding has already started for this employee', null, 'ALREADY_OFFBOARDING');
  if (input.resignationDate < ymd(e.hireDate)) throw new ValidationError('The resignation date cannot be before the joining date', null, 'INVALID_DATE');
  const t = await today();
  if (input.resignationDate > t) throw new ValidationError('The resignation date cannot be in the future', null, 'FUTURE_DATE');
  const notice = (await getSettings(['employment.noticePeriodDays']))['employment.noticePeriodDays'];
  const lastDay = input.lastWorkingDay || addDays(input.resignationDate, notice);
  if (lastDay < input.resignationDate) throw new ValidationError('The last working day cannot be before the resignation date', null, 'INVALID_DATE');

  await prisma.$transaction(async (tx) => {
    await tx.employee.update({
      where: { id: employeeId },
      data: { resignationDate: dayKey(input.resignationDate), plannedExitDate: dayKey(lastDay), exitType: input.exitType, terminationReason: input.reason, updatedById: req.user.id },
    });
    await ensureChecklist(employeeId, 'OFFBOARDING', tx);
  });
  await createAuditLog(req.user.id, 'UPDATE', 'employees', employeeId, null,
    { action: 'offboarding started', resignationDate: input.resignationDate, lastWorkingDay: lastDay, exitType: input.exitType, reason: input.reason, noticeDays: notice }, req);
  return getChecklists(employeeId);
};

export const cancelOffboarding = async (employeeId, body, req) => {
  const { reason } = parse(z.object({ reason: z.string({ required_error: 'A reason is required' }).trim().min(3, 'A reason is required').max(300) }), body);
  const e = await prisma.employee.findUnique({ where: { id: employeeId } });
  if (!e) throw new NotFoundError('Employee not found');
  if (!e.resignationDate || e.employmentStatus === 'TERMINATED') throw new ValidationError('There is no offboarding in progress', null, 'NO_OFFBOARDING');
  await prisma.$transaction([
    prisma.checklistItem.deleteMany({ where: { employeeId, type: 'OFFBOARDING' } }),
    prisma.employee.update({ where: { id: employeeId }, data: { resignationDate: null, plannedExitDate: null, exitType: null, terminationReason: null, updatedById: req.user.id } }),
  ]);
  await createAuditLog(req.user.id, 'UPDATE', 'employees', employeeId,
    { resignationDate: ymd(e.resignationDate), plannedExitDate: ymd(e.plannedExitDate) }, { action: 'offboarding cancelled', reason }, req);
  return getChecklists(employeeId);
};

// Called before the final exit: every HR item must be done or marked not applicable
export const assertOffboardingReady = async (employeeId) => {
  const pending = await prisma.checklistItem.findMany({
    where: { employeeId, type: 'OFFBOARDING', auto: false, status: 'PENDING' }, select: { label: true }, orderBy: { sortOrder: 'asc' },
  });
  if (pending.length) {
    throw new ValidationError(`Finish the offboarding checklist first: ${pending.map((p) => p.label).join('; ')}. Mark items "not applicable" if they do not apply.`, null, 'OFFBOARDING_INCOMPLETE');
  }
};

// ---------------------------------------------------------------------------
// Overview for the Onboarding & Exits screen (and dashboard pending items)
// ---------------------------------------------------------------------------

export const lifecycleOverview = async () => {
  const t = await today();
  const soon = addDays(t, 30);
  const [withChecklists, probation, documents] = await Promise.all([
    prisma.employee.findMany({
      where: { checklistItems: { some: {} }, employmentStatus: { in: WORKING } },
      select: { id: true },
    }),
    prisma.employee.findMany({
      where: { employmentStatus: 'PROBATION', probationEndDate: { lte: dayKey(soon) } },
      select: { id: true, employeeId: true, firstName: true, lastName: true, probationEndDate: true, department: { select: { name: true } } },
      orderBy: { probationEndDate: 'asc' },
    }),
    prisma.document.findMany({
      where: { expiresAt: { lte: dayKey(soon) }, employee: { employmentStatus: { in: WORKING } } },
      select: { id: true, title: true, documentType: true, expiresAt: true, employee: { select: { id: true, employeeId: true, firstName: true, lastName: true } } },
      orderBy: { expiresAt: 'asc' },
    }),
  ]);

  const onboarding = [];
  const offboarding = [];
  for (const { id } of withChecklists) {
    const c = await getChecklists(id); // also refreshes auto items
    const e = await prisma.employee.findUnique({ where: { id }, select: { id: true, employeeId: true, firstName: true, lastName: true, hireDate: true, department: { select: { name: true } } } });
    const base = { ...e, name: `${e.firstName} ${e.lastName}` };
    if (c.onboarding && !c.onboarding.complete) onboarding.push({ ...base, ...pick(c.onboarding), pendingItems: c.onboarding.items.filter((i) => i.status === 'PENDING').map((i) => i.label) });
    if (c.offboarding) offboarding.push({ ...base, ...pick(c.offboarding), resignationDate: c.employee.resignationDate, plannedExitDate: c.employee.plannedExitDate, exitType: c.employee.exitType, pendingItems: c.offboarding.items.filter((i) => i.status === 'PENDING').map((i) => i.label) });
  }
  onboarding.sort((a, b) => ymd(a.hireDate).localeCompare(ymd(b.hireDate)));
  offboarding.sort((a, b) => (ymd(a.plannedExitDate) || '').localeCompare(ymd(b.plannedExitDate) || ''));

  return {
    today: t,
    onboarding,
    offboarding,
    probation: probation.map((p) => ({ ...p, name: `${p.firstName} ${p.lastName}`, overdue: ymd(p.probationEndDate) < t })),
    documents: documents.map((d) => ({ ...d, expired: ymd(d.expiresAt) < t })),
  };
};
const pick = (s) => ({ done: s.done, total: s.total, percent: s.percent });
