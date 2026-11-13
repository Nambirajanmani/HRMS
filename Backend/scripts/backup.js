// Usage: node scripts/backup.js            (or: npm run backup)
//
// Makes a consistent copy of the live database (safe while the server is running)
// plus the private employee documents, in  backups/<timestamp>/ :
//   PostgreSQL:  hrms.dump   (pg_dump custom format; restore with scripts/restore.js)
//   SQLite:      hrms.db     (VACUUM INTO: a clean, consistent snapshot)
//   documents/       employee documents (DOCUMENT_STORAGE_DIR)
//   manifest.json    when, row counts per table and a SHA-256 of the database file (checked on restore)
//
// Env: BACKUP_DIR (default Backend/backups), BACKUP_KEEP (how many backups to keep, default 14),
//      PG_BIN (folder with pg_dump.exe, if not the standard install).
// Copy the backup folder off this machine (cloud drive, NAS) — a backup on the same disk
// does not survive a disk failure.
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { STORAGE_ROOT } from '../src/services/employeeDocumentService.js';
import { isPostgresUrl, parsePgUrl, runPg } from './pgTools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backupRoot = path.resolve(process.env.BACKUP_DIR || path.join(root, 'backups'));
const keep = Math.max(1, parseInt(process.env.BACKUP_KEEP || '14', 10));
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = path.join(backupRoot, stamp);
const url = process.env.DATABASE_URL;
const postgres = isPostgresUrl(url);

export const TABLES = ['user', 'employee', 'department', 'position', 'attendance', 'timeEntry', 'leaveRequest', 'leaveBalance', 'leavePolicy', 'holiday', 'salaryStructure', 'payrollRun', 'payrollRecord', 'auditLog', 'setting'];

const prisma = new PrismaClient();
try {
  mkdirSync(dir, { recursive: true });
  const dbOut = path.join(dir, postgres ? 'hrms.dump' : 'hrms.db');

  // Counts first, then the dump: on a busy system the dump may contain a few more rows, never fewer
  const counts = {};
  for (const t of TABLES) counts[t] = await prisma[t].count();

  if (postgres) {
    const c = parsePgUrl(url);
    runPg('pg_dump', ['-d', c.database, '-n', c.schema, '-Fc', '--no-owner', '--no-privileges', '-f', dbOut], url);
  } else {
    // VACUUM INTO writes a complete, consistent copy even while other connections are writing
    await prisma.$executeRawUnsafe(`VACUUM INTO '${dbOut.replace(/'/g, "''")}'`);
  }

  let documents = 0;
  if (existsSync(STORAGE_ROOT)) {
    cpSync(STORAGE_ROOT, path.join(dir, 'documents'), { recursive: true });
    const walk = (p) => readdirSync(p).forEach((f) => { const q = path.join(p, f); if (statSync(q).isDirectory()) walk(q); else documents += 1; });
    walk(path.join(dir, 'documents'));
  }

  const manifest = {
    createdAt: new Date().toISOString(),
    engine: postgres ? 'postgresql' : 'sqlite',
    database: path.basename(dbOut),
    sha256: createHash('sha256').update(readFileSync(dbOut)).digest('hex'),
    bytes: statSync(dbOut).size,
    counts,
    documents,
  };
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  // Keep only the newest N backups
  const all = readdirSync(backupRoot).filter((f) => existsSync(path.join(backupRoot, f, 'manifest.json'))).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(path.join(backupRoot, old), { recursive: true, force: true });

  console.log(`Backup written to ${dir}`);
  console.log(`  ${manifest.engine}: ${counts.employee} employees, ${counts.user} logins, ${counts.payrollRun} payroll runs, ${documents} document(s), ${(manifest.bytes / 1024).toFixed(0)} KB`);
} catch (err) {
  console.error(`Backup FAILED: ${err.message}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
