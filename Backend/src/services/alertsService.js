// Time-based HR alerts, sent as notifications to HR and Admins:
//   - probation ending within 14 days (or overdue)
//   - an employee document expiring within 30 days (or expired)
// Runs at start-up and every few hours (server.js). Each alert is sent once: the
// notification carries meta.alertKey and is not repeated while one with that key exists.
import prisma from '../config/prisma.js';
import logger from '../utils/logger.js';
import { loadRules, todayLocal, WORKING } from './attendanceEngine.js';

const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const addDays = (s, n) => { const d = dayKey(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const fmt = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export const hrRecipients = async (excludeUserId = null) => (await prisma.user.findMany({
  where: { role: { in: ['ADMIN', 'HR'] }, isActive: true, ...(excludeUserId && { id: { not: excludeUserId } }) }, select: { id: true },
})).map((u) => u.id);

// Notify HR and Admins (used for "new employee added" as well)
export const notifyHr = async (message, link, meta = null, excludeUserId = null) => {
  try {
    const ids = await hrRecipients(excludeUserId);
    if (ids.length) await prisma.notification.createMany({ data: ids.map((userId) => ({ userId, message, type: 'HR', link, meta })) });
  } catch (err) {
    logger.warn('Could not notify HR', { error: err.message });
  }
};

const alreadySent = async (alertKey) => (await prisma.notification.count({ where: { meta: { path: ['alertKey'], equals: alertKey } } })) > 0;

export const runLifecycleAlerts = async () => {
  const t = todayLocal(await loadRules());
  const [probation, documents] = await Promise.all([
    prisma.employee.findMany({
      where: { employmentStatus: 'PROBATION', probationEndDate: { lte: dayKey(addDays(t, 14)) } },
      select: { id: true, firstName: true, lastName: true, probationEndDate: true },
    }),
    prisma.document.findMany({
      where: { expiresAt: { lte: dayKey(addDays(t, 30)) }, employee: { employmentStatus: { in: WORKING } } },
      select: { id: true, title: true, expiresAt: true, employee: { select: { id: true, firstName: true, lastName: true } } },
    }),
  ]);
  let sent = 0;
  for (const e of probation) {
    const end = ymd(e.probationEndDate);
    const key = `probation:${e.id}:${end}`;
    if (await alreadySent(key)) continue;
    await notifyHr(`${e.firstName} ${e.lastName}'s probation ${end < t ? 'ended' : 'ends'} on ${fmt(e.probationEndDate)}: confirm or extend it`, `/employees/${e.id}`, { alertKey: key });
    sent += 1;
  }
  for (const d of documents) {
    const on = ymd(d.expiresAt);
    const key = `document:${d.id}:${on}`;
    if (await alreadySent(key)) continue;
    await notifyHr(`${d.employee.firstName} ${d.employee.lastName}'s "${d.title}" ${on < t ? 'expired' : 'expires'} on ${fmt(d.expiresAt)}`, `/employees/${d.employee.id}`, { alertKey: key });
    sent += 1;
  }
  if (sent) logger.info('HR alerts sent', { sent });
  return { sent, probation: probation.length, documents: documents.length };
};

let timer = null;
export const startAlertSchedule = (everyHours = 6) => {
  if (timer) return;
  const run = () => runLifecycleAlerts().catch((err) => logger.warn('HR alerts failed', { error: err.message }));
  setTimeout(run, 15000);
  timer = setInterval(run, everyHours * 3600000);
  timer.unref?.();
};
