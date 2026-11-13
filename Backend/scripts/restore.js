// Usage:
//   node scripts/restore.js <backup-folder> --yes                     restore over the live database
//   node scripts/restore.js <backup-folder> --to <target> --yes       restore somewhere else to inspect it
//        <target> is a .db file (SQLite backups) or a database name (PostgreSQL backups; created if missing)
//   add --with-documents to also put back the employee documents
//
// STOP THE SERVER FIRST when restoring over the live database.
// SQLite: the current file is first copied to <db>.pre-restore-<timestamp>.
// PostgreSQL: the current database is first dumped to <backup-folder>/pre-restore-<timestamp>.dump.
// The backup's checksum is verified before anything changes.
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { STORAGE_ROOT } from '../src/services/employeeDocumentService.js';
import { isPostgresUrl, parsePgUrl, runPg, withDatabase } from './pgTools.js';

const args = process.argv.slice(2);
const toIdx = args.indexOf('--to');
const folder = args.find((a, i) => !a.startsWith('--') && i !== toIdx + 1);
const fail = (msg) => { console.error(`Restore refused: ${msg}`); process.exit(1); };

if (!folder) fail('give the backup folder, e.g. node scripts/restore.js backups/2026-11-13T22-00-00 --yes');
const manifestFile = path.join(folder, 'manifest.json');
if (!existsSync(manifestFile)) fail(`${manifestFile} not found — is this a backup folder?`);
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
const source = path.join(folder, manifest.database);
if (!existsSync(source)) fail(`${source} is missing`);
const sha = createHash('sha256').update(readFileSync(source)).digest('hex');
if (sha !== manifest.sha256) fail('the backup file does not match its checksum (damaged or edited)');

const engine = manifest.engine || 'sqlite';
const liveUrl = process.env.DATABASE_URL || '';
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

console.log(`Backup from ${manifest.createdAt} (${engine}): ${manifest.counts.employee} employees, ${manifest.counts.payrollRun} payroll runs`);

if (engine === 'postgresql') {
  if (!isPostgresUrl(liveUrl)) fail('this is a PostgreSQL backup but DATABASE_URL is not PostgreSQL');
  const live = parsePgUrl(liveUrl);
  const targetDb = toIdx !== -1 ? args[toIdx + 1] : live.database;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(targetDb || '')) fail('target database name must be letters, digits and _');
  const targetUrl = withDatabase(liveUrl, targetDb);
  console.log(`Target database: ${targetDb}`);
  if (!args.includes('--yes')) fail('add --yes to confirm (this replaces the target database contents)');

  const exists = runPg('psql', ['-d', 'postgres', '-tAc', `SELECT 1 FROM pg_database WHERE datname = '${targetDb}'`], liveUrl).trim() === '1';
  if (exists) {
    const safety = path.join(folder, `pre-restore-${targetDb}-${stamp}.dump`);
    runPg('pg_dump', ['-d', targetDb, '-n', live.schema, '-Fc', '--no-owner', '--no-privileges', '-f', safety], targetUrl);
    console.log(`Current contents of ${targetDb} saved as ${safety}`);
  } else {
    runPg('createdb', [targetDb], liveUrl);
  }
  // Remove the schema entirely (the dump re-creates it), so no stray tables or rows survive
  runPg('psql', ['-d', targetDb, '-v', 'ON_ERROR_STOP=1', '-c', `DROP SCHEMA IF EXISTS "${live.schema}" CASCADE;`], targetUrl);
  runPg('pg_restore', ['-d', targetDb, '--no-owner', '--no-privileges', '--exit-on-error', source], targetUrl);
} else {
  if (toIdx === -1 && !liveUrl.startsWith('file:')) fail('DATABASE_URL is not a SQLite file');
  const target = toIdx !== -1 ? path.resolve(args[toIdx + 1]) : path.resolve(liveUrl.slice('file:'.length));
  console.log(`Target: ${target}`);
  if (!args.includes('--yes')) fail('add --yes to confirm (this replaces the target database)');
  if (existsSync(target)) {
    const safety = `${target}.pre-restore-${stamp}`;
    copyFileSync(target, safety);
    console.log(`Current database saved as ${safety}`);
  }
  copyFileSync(source, target);
  if (existsSync(`${target}-journal`)) console.warn('Warning: a -journal file exists next to the target; make sure the server is stopped.');
}

if (args.includes('--with-documents') && existsSync(path.join(folder, 'documents'))) {
  cpSync(path.join(folder, 'documents'), STORAGE_ROOT, { recursive: true });
  console.log(`Documents restored to ${STORAGE_ROOT}`);
}
console.log('Restore complete. Start the server and check a few records.');
