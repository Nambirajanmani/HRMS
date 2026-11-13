// Go-live check. Run on the live server before opening the system to users:
//   npm run preflight
// Exits with code 1 if anything marked FAIL needs fixing. WARN items are worth a look.
import 'dotenv/config';
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'node:child_process';
import { isPostgresUrl, pgBin } from './pgTools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (level, label, detail = '') => results.push({ level, label, detail });
const env = process.env;

// ---- Configuration ----
check(env.NODE_ENV === 'production' ? 'OK' : 'FAIL', 'NODE_ENV=production', `currently "${env.NODE_ENV || 'unset'}"`);
check(isPostgresUrl(env.DATABASE_URL) ? 'OK' : 'FAIL', 'DATABASE_URL points at PostgreSQL', env.DATABASE_URL?.split(':')[0]);
for (const k of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) {
  const v = env[k] || '';
  check(v.length >= 32 ? 'OK' : 'FAIL', `${k} is set and long (32+ characters)`, `${v.length} characters`);
}
check(env.JWT_ACCESS_SECRET !== env.JWT_REFRESH_SECRET ? 'OK' : 'FAIL', 'Access and refresh secrets differ');
check(env.FRONTEND_URL && !/localhost:5173/.test(env.FRONTEND_URL) ? 'OK' : 'WARN', 'FRONTEND_URL is the address users open', env.FRONTEND_URL || 'unset');
check(Number(env.RATE_LIMIT_MAX || 100) >= 500 ? 'OK' : 'WARN', 'RATE_LIMIT_MAX allows normal Admin use (500+ per 15 min)', env.RATE_LIMIT_MAX || '100 (default)');
check(env.EMAIL_ENABLED === 'true' ? 'OK' : 'WARN', 'Email enabled (login details are emailed on approval)', env.EMAIL_ENABLED === 'true' ? '' : 'off: Admins share login details by hand');

// ---- Files ----
const dist = path.resolve(env.FRONTEND_DIST || path.join(root, '..', 'Frontend', 'dist'));
check(existsSync(path.join(dist, 'index.html')) ? 'OK' : 'FAIL', 'Frontend is built', dist);
const writable = (dir) => { try { mkdirSync(dir, { recursive: true }); accessSync(dir, constants.W_OK); return true; } catch { return false; } };
const backupDir = path.resolve(env.BACKUP_DIR || path.join(root, 'backups'));
check(writable(backupDir) ? 'OK' : 'FAIL', 'Backup folder is writable', backupDir);
if (backupDir.slice(0, 2).toLowerCase() === root.slice(0, 2).toLowerCase()) check('WARN', 'Backups are on the same drive as the system', 'also copy them to another drive or cloud storage');
const docs = path.resolve(env.DOCUMENT_STORAGE_DIR || path.join(root, 'storage', 'employee-documents'));
check(writable(docs) ? 'OK' : 'FAIL', 'Document storage is writable', docs);

// ---- Database and accounts ----
const prisma = new PrismaClient();
try {
  await prisma.$queryRaw`SELECT 1`;
  check('OK', 'Database reachable');
  if (isPostgresUrl(env.DATABASE_URL)) {
    const v = spawnSync(pgBin('pg_dump'), ['--version'], { encoding: 'utf8' });
    check(v.status === 0 ? 'OK' : 'FAIL', 'pg_dump available for backups', v.status === 0 ? v.stdout.trim() : 'not found: set PG_BIN in .env');
  }
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true }, select: { email: true, password: true, lastLoginAt: true } });
  check(admins.length >= 1 ? 'OK' : 'FAIL', 'At least one active Admin', `${admins.length} active`);
  check(admins.length >= 2 ? 'OK' : 'WARN', 'A second Admin exists (so one person leaving cannot lock everyone out)');
  for (const a of admins) {
    if (/@example\.(com|org)$/i.test(a.email)) check('FAIL', `Placeholder Admin is still active: ${a.email}`, 'disable it under Users & Roles');
    for (const weak of ['Admin@123', 'admin123', 'password', 'Admin@12345']) {
      if (await bcrypt.compare(weak, a.password)) check('FAIL', `Admin ${a.email} uses a well-known password`, 'reset it');
    }
  }
  const testish = await prisma.user.findMany({ where: { isActive: true, email: { contains: 'test' } }, select: { email: true } });
  if (testish.length) check('WARN', 'Active logins that look like test accounts', testish.map((u) => u.email).join(', '));
  const settings = await prisma.setting.count({ where: { key: { startsWith: 'company.' } } });
  check(settings > 0 ? 'OK' : 'WARN', 'Company settings have been filled in', settings ? '' : 'Settings › Company still shows defaults');
  const holidays = await prisma.holiday.count({ where: { date: { gte: new Date(`${new Date().getFullYear()}-01-01`) } } });
  check(holidays > 0 ? 'OK' : 'WARN', 'Holidays for this year are entered', `${holidays} found`);
  const leaveTypes = await prisma.leavePolicy.count({ where: { isActive: true } });
  check(leaveTypes > 0 ? 'OK' : 'WARN', 'Leave types are set up', `${leaveTypes} active`);
} catch (err) {
  check('FAIL', 'Database reachable', err.message.split('\n')[0]);
} finally {
  await prisma.$disconnect();
}

const icon = { OK: '  ok  ', WARN: ' WARN ', FAIL: ' FAIL ' };
for (const r of results) console.log(`[${icon[r.level]}] ${r.label}${r.detail ? ` — ${r.detail}` : ''}`);
const fails = results.filter((r) => r.level === 'FAIL').length;
const warns = results.filter((r) => r.level === 'WARN').length;
console.log(`\n${fails ? `${fails} problem(s) must be fixed before go-live.` : 'Ready for go-live.'}${warns ? ` ${warns} warning(s) to review.` : ''}`);
process.exitCode = fails ? 1 : 0;
