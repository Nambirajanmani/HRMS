// src/services/settingsStore.js
//
// Typed company settings stored in the generic `settings` key/value table.
// Every rule has a default, so the system works before the Admin configures anything.
// Defaults marked (CONFIRM) are business rules to be confirmed with the company (spec §2.14).
//
// To add a setting: add it to SETTING_DEFINITIONS; the API validates it and the
// Settings page renders it automatically.

import { z } from 'zod';
import prisma from '../config/prisma.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');

export const SETTING_CATEGORIES = {
  company: 'Company profile',
  attendance: 'Attendance rules',
  payroll: 'Payroll',
  employment: 'Employment',
  approvals: 'Approvals',
  security: 'Security',
};

export const SETTING_DEFINITIONS = {
  // ---- Company ----
  'company.name': {
    category: 'company', label: 'Company name', type: 'text', default: 'HRMS Pro',
    schema: z.string().trim().min(1, 'Required').max(120),
  },
  'company.address': {
    category: 'company', label: 'Address', type: 'textarea', default: '',
    schema: z.string().max(500),
  },
  'company.email': {
    category: 'company', label: 'Contact email', type: 'text', default: '',
    schema: z.union([z.literal(''), z.string().email('Invalid email')]),
  },
  'company.phone': {
    category: 'company', label: 'Contact phone', type: 'text', default: '',
    schema: z.union([z.literal(''), z.string().regex(/^[+\d][\d\s-]{6,19}$/, 'Invalid phone number')]),
  },
  'company.logoUrl': {
    category: 'company', label: 'Logo URL', type: 'text', default: '',
    schema: z.union([z.literal(''), z.string().url('Must be a full URL (https://...)')]),
  },
  'company.financialYearStartMonth': {
    category: 'company', label: 'Financial year starts in', type: 'month', default: 4, // (CONFIRM) April
    schema: z.number().int().min(1).max(12),
  },
  'company.timezone': {
    category: 'company', label: 'Time zone', type: 'select', default: 'Asia/Kolkata',
    help: 'Work hours and attendance days are calculated in this time zone.',
    options: ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC'],
    schema: z.enum(['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC']),
  },
  'company.currency': {
    category: 'company', label: 'Currency', type: 'select', default: 'INR',
    options: ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD'],
    schema: z.enum(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD']),
  },
  'company.employeeIdPrefix': {
    category: 'company', label: 'Employee ID prefix', type: 'text', default: 'EMP-', // (CONFIRM)
    help: 'New employees get IDs like EMP-0001. IDs are never reused.',
    schema: z.string().regex(/^[A-Za-z0-9-]{1,10}$/, 'Letters, numbers and dashes only (max 10)'),
  },
  'company.employeeIdPadding': {
    category: 'company', label: 'Employee ID digits', type: 'number', default: 4,
    schema: z.number().int().min(3).max(8),
  },

  // ---- Attendance (CONFIRM all) ----
  'attendance.workStart': {
    category: 'attendance', label: 'Work starts at', type: 'time', default: '09:30', schema: time,
  },
  'attendance.workEnd': {
    category: 'attendance', label: 'Work ends at', type: 'time', default: '18:30', schema: time,
  },
  'attendance.lateAfterMinutes': {
    category: 'attendance', label: 'Late after (minutes past start)', type: 'number', default: 15,
    schema: z.number().int().min(0).max(240),
  },
  'attendance.halfDayBelowHours': {
    category: 'attendance', label: 'Half day if worked less than (hours)', type: 'number', default: 4.5,
    help: 'Below this many hours the day counts as a half day.',
    schema: z.number().min(0).max(24),
  },
  'attendance.absentBelowHours': {
    category: 'attendance', label: 'Absent if worked less than (hours)', type: 'number', default: 2,
    schema: z.number().min(0).max(24),
  },
  'attendance.weeklyOffDays': {
    category: 'attendance', label: 'Weekly off days', type: 'weekdays', default: [0, 6], // Sun, Sat
    schema: z.array(z.number().int().min(0).max(6)).max(6, 'At least one working day is required'),
  },

  'attendance.regularizationDays': {
    category: 'attendance', label: 'Employees may request corrections for the last (days)', type: 'number', default: 30,
    help: 'How far back an employee can ask HR to fix a missing check-out or wrong time.',
    schema: z.number().int().min(1).max(90),
  },

  // ---- Payroll (CONFIRM) ----
  'payroll.cycle': {
    category: 'payroll', label: 'Pay cycle', type: 'select', default: 'MONTHLY', options: ['MONTHLY'],
    schema: z.enum(['MONTHLY']),
  },
  'payroll.payday': {
    category: 'payroll', label: 'Payday (day of the following month)', type: 'number', default: 1,
    schema: z.number().int().min(1).max(28),
  },
  'payroll.pfPercent': {
    category: 'payroll', label: 'Provident fund (% of basic)', type: 'number', default: 12,
    help: 'Default employee PF deduction for new salary structures.',
    schema: z.number().min(0).max(100),
  },
  'payroll.professionalTax': {
    category: 'payroll', label: 'Professional tax (per month)', type: 'number', default: 200,
    schema: z.number().min(0).max(100000),
  },
  'payroll.lopBasis': {
    category: 'payroll', label: 'Loss-of-pay day rate based on', type: 'select', default: 'WORKING_DAYS',
    options: ['WORKING_DAYS', 'CALENDAR_DAYS'],
    schema: z.enum(['WORKING_DAYS', 'CALENDAR_DAYS']),
  },
  'payroll.lopFromAttendance': {
    category: 'payroll', label: 'Deduct pay for absent days', type: 'boolean', default: true,
    help: 'On: absent days (no check-in) and half days reduce pay. Off: only unpaid leave reduces pay.',
    schema: z.boolean(),
  },

  // ---- Employment ----
  'employment.probationMonths': {
    category: 'employment', label: 'Probation length (months)', type: 'number', default: 6, // (CONFIRM)
    help: 'Used to suggest the probation end date for new employees on probation. 0 = no probation.',
    schema: z.number().int().min(0).max(24),
  },
  'employment.noticePeriodDays': {
    category: 'employment', label: 'Notice period (days)', type: 'number', default: 30, // (CONFIRM)
    help: 'Suggested last working day when a resignation is recorded.',
    schema: z.number().int().min(0).max(180),
  },

  // ---- Approvals (Manager portal; CONFIRM) ----
  'approvals.reminderDays': {
    category: 'approvals', label: 'Remind the approver after (days waiting)', type: 'number', default: 2,
    schema: z.number().int().min(1).max(30),
  },
  'approvals.escalateDays': {
    category: 'approvals', label: 'Send to HR after (days waiting)', type: 'number', default: 5,
    help: 'A request still waiting for a manager after this many days moves to HR.',
    schema: z.number().int().min(1).max(60),
  },
  'approvals.clashThreshold': {
    category: 'approvals', label: 'Warn when this many others in the team are away', type: 'number', default: 2,
    help: 'Shown to the manager as a clash warning. Requests are never blocked.',
    schema: z.number().int().min(1).max(50),
  },
  'approvals.minNoticeDays': {
    category: 'approvals', label: 'Minimum notice for planned leave (days)', type: 'number', default: 0,
    help: '0 = no minimum. Never applies to sick or emergency leave, or to leave entered by HR.',
    schema: z.number().int().min(0).max(90),
  },

  // ---- Security ----
  'security.passwordMinLength': {
    category: 'security', label: 'Minimum password length', type: 'number', default: 8,
    schema: z.number().int().min(8, 'At least 8').max(64),
  },
  'security.maxFailedLogins': {
    category: 'security', label: 'Lock account after failed logins', type: 'number', default: 5,
    schema: z.number().int().min(3).max(20),
  },
  'security.lockoutMinutes': {
    category: 'security', label: 'Lockout duration (minutes)', type: 'number', default: 15,
    schema: z.number().int().min(1).max(1440),
  },
  'security.sessionDays': {
    category: 'security', label: 'Stay signed in for (days)', type: 'number', default: 7,
    help: 'After this, users must log in again.',
    schema: z.number().int().min(1).max(30),
  },
};

// Backwards-compatible view used by older imports
export const SETTING_DEFAULTS = Object.fromEntries(
  Object.entries(SETTING_DEFINITIONS).map(([k, d]) => [k, { value: d.default, category: d.category }])
);

const parse = (raw) => {
  try { return JSON.parse(raw); } catch { return raw; }
};

export const getSetting = async (key) => {
  if (!(key in SETTING_DEFINITIONS)) throw new Error(`Unknown setting "${key}"`);
  const row = await prisma.setting.findUnique({ where: { key } });
  return row ? parse(row.value) : SETTING_DEFINITIONS[key].default;
};

export const getSettings = async (keys = Object.keys(SETTING_DEFINITIONS)) => {
  const rows = await prisma.setting.findMany({ where: { key: { in: keys } } });
  const found = Object.fromEntries(rows.map((r) => [r.key, parse(r.value)]));
  return Object.fromEntries(keys.map((k) => [k, k in found ? found[k] : SETTING_DEFINITIONS[k]?.default]));
};

/**
 * Validate a partial set of values. Returns { values, errors } where errors is { key: message }.
 * Cross-field rules (e.g. work end after start) are checked against the merged result.
 */
export const validateSettings = async (input) => {
  const errors = {};
  const values = {};
  for (const [key, raw] of Object.entries(input || {})) {
    const def = SETTING_DEFINITIONS[key];
    if (!def) { errors[key] = 'Unknown setting'; continue; }
    const result = def.schema.safeParse(raw);
    if (result.success) values[key] = result.data;
    else errors[key] = result.error.errors[0]?.message || 'Invalid value';
  }

  const merged = { ...(await getSettings()), ...values };
  if (merged['attendance.workEnd'] <= merged['attendance.workStart']) {
    errors['attendance.workEnd'] = 'Work end must be after work start';
  }
  if (merged['attendance.absentBelowHours'] > merged['attendance.halfDayBelowHours']) {
    errors['attendance.absentBelowHours'] = 'Must not be more than the half-day threshold';
  }
  return { values, errors };
};

// Public description of every setting for the Settings page (no zod objects)
export const describeSettings = () =>
  Object.entries(SETTING_DEFINITIONS).map(([key, d]) => ({
    key, category: d.category, label: d.label, type: d.type, default: d.default,
    ...(d.options && { options: d.options }), ...(d.help && { help: d.help }),
  }));

export default { getSetting, getSettings, validateSettings, describeSettings, SETTING_DEFINITIONS };
