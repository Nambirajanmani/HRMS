// Self-service: the limited personal details anyone may change on their own record.
// Name, date of birth, email, job, manager, salary, bank and tax details stay with HR.
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';

export const SELF_FIELDS = [
  'phone', 'address', 'city', 'state', 'country', 'zipCode',
  'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation', 'maritalStatus', 'bio',
];

const text = (max) => z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v), z.string().max(max).nullable().optional());
const phone = z.preprocess((v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v),
  z.string().regex(/^\+?[\d\s()-]{6,20}$/, 'Enter a valid phone number').nullable().optional());

const schema = z.object({
  phone,
  address: text(300), city: text(100), state: text(100), country: text(100), zipCode: text(20),
  emergencyContactName: text(120), emergencyContactPhone: phone, emergencyContactRelation: text(60),
  maritalStatus: z.preprocess((v) => (v === '' ? null : v), z.enum(['SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED']).nullable().optional()),
  bio: text(1000),
}).strict();

const select = Object.fromEntries(['id', 'employeeId', 'firstName', 'lastName', 'email', ...SELF_FIELDS].map((k) => [k, true]));

export const myPersonalDetails = async (req) => {
  const id = req.user.employee?.id;
  if (!id) throw new ValidationError('Your account is not linked to an employee record', null, 'NO_EMPLOYEE');
  return prisma.employee.findUnique({ where: { id }, select });
};

export const updateMyPersonalDetails = async (body, req) => {
  const id = req.user.employee?.id;
  if (!id) throw new ValidationError('Your account is not linked to an employee record', null, 'NO_EMPLOYEE');
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const issue = r.error.errors[0];
    const msg = issue.code === 'unrecognized_keys'
      ? `Only these details can be changed here: phone, address, emergency contact, marital status and bio. Ask HR to change ${issue.keys.join(', ')}.`
      : issue.message;
    throw new ValidationError(msg, r.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })), issue.code === 'unrecognized_keys' ? 'FIELD_NOT_ALLOWED' : 'VALIDATION_FAILED');
  }
  const data = Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== undefined));
  if (!Object.keys(data).length) throw new ValidationError('Nothing to change', null, 'NO_CHANGE');
  const before = await prisma.employee.findUnique({ where: { id }, select });
  const changed = Object.fromEntries(Object.entries(data).filter(([k, v]) => (before[k] ?? null) !== v));
  if (!Object.keys(changed).length) return before;
  const updated = await prisma.employee.update({ where: { id }, data: { ...changed, updatedById: req.user.id }, select });
  await createAuditLog(req.user.id, 'UPDATE', 'employees', id,
    Object.fromEntries(Object.keys(changed).map((k) => [k, before[k]])), { ...changed, action: 'own personal details' }, req);
  return updated;
};
