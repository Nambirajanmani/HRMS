// src/routes/holidayRoutes.js
//   GET    /api/holidays?year=2026      (everyone: employees need to see the holiday list)
//   POST   /api/holidays                (admin)
//   POST   /api/holidays/copy           (admin) copy one year's list into another
//   PUT    /api/holidays/:id            (admin)
//   DELETE /api/holidays/:id            (admin)
import express from 'express';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';

const router = express.Router();

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine(
  (v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Invalid date'
);

const holidaySchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100),
  date: dateOnly,
  isOptional: z.boolean().optional().default(false),
  description: z.string().max(300).optional().nullable(),
});

// Holidays are calendar dates: store at UTC midnight so they never shift by timezone
const toUtcDate = (ymd) => new Date(`${ymd}T00:00:00.000Z`);

const parseOrThrow = (schema, data) => {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ValidationError(
      result.error.errors[0]?.message || 'Invalid input',
      result.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
      'VALIDATION_FAILED'
    );
  }
  return result.data;
};

router.get('/', authenticate, requirePermission('holidays.view'), async (req, res, next) => {
  try {
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    const holidays = await prisma.holiday.findMany({ where: { year }, orderBy: { date: 'asc' } });
    res.json({ status: 'success', data: { year, holidays } });
  } catch (error) {
    next(error);
  }
});

router.post('/', authenticate, requirePermission('holidays.manage'), async (req, res, next) => {
  try {
    const data = parseOrThrow(holidaySchema, req.body);
    const date = toUtcDate(data.date);
    const existing = await prisma.holiday.findFirst({ where: { date } });
    if (existing) {
      throw new ValidationError(`${data.date} is already a holiday (${existing.name})`, null, 'DUPLICATE_HOLIDAY');
    }
    const holiday = await prisma.holiday.create({
      data: { ...data, date, year: date.getUTCFullYear() },
    });
    await createAuditLog(req.user.id, 'CREATE', 'holidays', holiday.id, null, holiday, req);
    res.status(201).json({ status: 'success', data: { holiday } });
  } catch (error) {
    next(error);
  }
});

router.post('/copy', authenticate, requirePermission('holidays.manage'), async (req, res, next) => {
  try {
    const { fromYear, toYear } = parseOrThrow(
      z.object({ fromYear: z.number().int().min(2000).max(2100), toYear: z.number().int().min(2000).max(2100) })
        .refine((v) => v.fromYear !== v.toYear, 'Years must differ'),
      req.body
    );
    const source = await prisma.holiday.findMany({ where: { year: fromYear } });
    let created = 0;
    for (const h of source) {
      // Same month/day in the target year (Feb 29 becomes Feb 28 in non-leap years)
      const m = h.date.getUTCMonth();
      const d = Math.min(h.date.getUTCDate(), new Date(Date.UTC(toYear, m + 1, 0)).getUTCDate());
      const date = new Date(Date.UTC(toYear, m, d));
      if (await prisma.holiday.findFirst({ where: { date } })) continue;
      await prisma.holiday.create({
        data: { name: h.name, date, year: toYear, isOptional: h.isOptional, description: h.description },
      });
      created += 1;
    }
    await createAuditLog(req.user.id, 'CREATE', 'holidays', null, null, { copiedFrom: fromYear, toYear, created }, req);
    res.json({
      status: 'success',
      message: `Copied ${created} holiday(s) to ${toYear}. Check dates for holidays that move each year.`,
      data: { created },
    });
  } catch (error) {
    next(error);
  }
});

router.put('/:id', authenticate, requirePermission('holidays.manage'), async (req, res, next) => {
  try {
    const existing = await prisma.holiday.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new NotFoundError('Holiday not found');

    const data = parseOrThrow(holidaySchema.partial(), req.body);
    const update = { ...data };
    if (data.date) {
      update.date = toUtcDate(data.date);
      update.year = update.date.getUTCFullYear();
      const clash = await prisma.holiday.findFirst({ where: { date: update.date, id: { not: existing.id } } });
      if (clash) throw new ValidationError(`${data.date} is already a holiday (${clash.name})`, null, 'DUPLICATE_HOLIDAY');
    }
    const holiday = await prisma.holiday.update({ where: { id: existing.id }, data: update });
    await createAuditLog(req.user.id, 'UPDATE', 'holidays', holiday.id, existing, holiday, req);
    res.json({ status: 'success', data: { holiday } });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', authenticate, requirePermission('holidays.manage'), async (req, res, next) => {
  try {
    const existing = await prisma.holiday.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new NotFoundError('Holiday not found');
    await prisma.holiday.delete({ where: { id: existing.id } });
    await createAuditLog(req.user.id, 'DELETE', 'holidays', existing.id, existing, null, req);
    res.json({ status: 'success', message: 'Holiday removed' });
  } catch (error) {
    next(error);
  }
});

export default router;
