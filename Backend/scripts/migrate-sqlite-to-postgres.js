// Copy all data from the SQLite database into PostgreSQL (one-time move at go-live).
//
//   node scripts/migrate-sqlite-to-postgres.js [--exclude cleanup.json]          dry run: shows what would be copied
//   node scripts/migrate-sqlite-to-postgres.js [--exclude cleanup.json] --yes    creates the tables and copies
//
// Source: DATABASE_URL_SQLITE, or DATABASE_URL when it is a file: URL (default file:./dev.db)
// Target: DATABASE_URL_POSTGRES, or DATABASE_URL when it is postgresql://
// The target's tables must be empty; the Prisma schema is applied to it first (prisma db push).
//
// cleanup.json (optional) leaves records out:
//   { "users": ["test@example.com"], "employees": ["EMP-0007"], "departments": ["Sample"],
//     "dropTables": ["AuditLog", "LoginHistory"] }
// Leaving out a row also leaves out rows that cannot exist without it (e.g. an employee's attendance),
// and clears optional links to it (e.g. "reports to"). Login sessions (RefreshToken) are never copied.
import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isPostgresUrl } from './pgTools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const write = args.includes('--yes');
const exIdx = args.indexOf('--exclude');
const exclude = exIdx !== -1 ? JSON.parse(readFileSync(args[exIdx + 1], 'utf8')) : {};

const sourceUrl = process.env.DATABASE_URL_SQLITE || (process.env.DATABASE_URL?.startsWith('file:') ? process.env.DATABASE_URL : 'file:./dev.db');
const targetUrl = [process.env.DATABASE_URL_POSTGRES, process.env.DATABASE_URL].find(isPostgresUrl);
if (!targetUrl) { console.error('Set DATABASE_URL_POSTGRES (postgresql://...) in .env'); process.exit(1); }

// ---- Build two dedicated Prisma clients from the current schema (independent of the app's client) ----
const workDir = path.join(root, 'node_modules', '.hrms-migrate');
mkdirSync(workDir, { recursive: true });
const schema = readFileSync(path.join(root, 'prisma', 'schema.prisma'), 'utf8');
const variant = (provider, out) => schema
  .replace(/datasource\s+db\s*\{[^}]*\}/, `datasource db {\n  provider = "${provider}"\n  url      = env("DATABASE_URL")\n}`)
  .replace(/generator\s+client\s*\{[^}]*\}/, `generator client {\n  provider = "prisma-client-js"\n  output   = "${out.replace(/\\/g, '/')}"\n}`);

const sh = (cmd, cmdArgs, env = {}) => {
  const r = spawnSync(cmd, cmdArgs, { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
};

const clients = {};
for (const [name, provider] of [['sqlite', 'sqlite'], ['pg', 'postgresql']]) {
  const out = path.join(workDir, `client-${name}`);
  const schemaFile = path.join(workDir, `schema-${name}.prisma`);
  writeFileSync(schemaFile, variant(provider, out));
  sh('npx', ['prisma', 'generate', `--schema=${schemaFile}`]);
  clients[name] = { schemaFile, mod: await import(pathToFileURL(path.join(out, 'index.js')).href) };
}
const { PrismaClient: SourceClient } = clients.sqlite.mod;
const { PrismaClient: TargetClient, Prisma } = clients.pg.mod;
const src = new SourceClient({ datasources: { db: { url: sourceUrl } } });
const dst = new TargetClient({ datasources: { db: { url: targetUrl } } });

// ---- Model graph from the schema ----
const models = Prisma.dmmf.datamodel.models;
const byName = new Map(models.map((m) => [m.name, m]));
const delegate = (m) => m.name[0].toLowerCase() + m.name.slice(1);
const fks = (m) => m.fields
  .filter((f) => f.kind === 'object' && f.relationFromFields?.length)
  .map((f) => ({ field: f.relationFromFields[0], target: f.type, required: f.isRequired }));
const jsonFields = (m) => m.fields.filter((f) => f.type === 'Json').map((f) => f.name);

const NEVER_COPY = new Set(['RefreshToken']);
const dropTables = new Set([...(exclude.dropTables || []), ...NEVER_COPY]);

try {
  // ---- Read everything ----
  const rows = new Map();
  for (const m of models) rows.set(m.name, await src[delegate(m)].findMany());
  const sourceCounts = Object.fromEntries([...rows].map(([k, v]) => [k, v.length]));

  // ---- Work out exclusions, then cascade them ----
  const excluded = new Map(models.map((m) => [m.name, new Set()]));
  const mark = (model, pred) => rows.get(model).forEach((r) => { if (pred(r)) excluded.get(model).add(r.id); });
  for (const t of dropTables) if (rows.has(t)) mark(t, () => true);
  const users = new Set((exclude.users || []).map((e) => e.toLowerCase()));
  const emps = new Set(exclude.employees || []);
  const depts = new Set((exclude.departments || []).map((d) => d.toLowerCase()));
  mark('User', (r) => users.has(r.email.toLowerCase()));
  mark('Employee', (r) => emps.has(r.employeeId));
  mark('Department', (r) => depts.has(r.name.toLowerCase()));
  // An excluded employee's own login goes too
  rows.get('User').forEach((u) => { if (rows.get('Employee').some((e) => e.userId === u.id && excluded.get('Employee').has(e.id))) excluded.get('User').add(u.id); });

  const nulled = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const m of models) {
      for (const r of rows.get(m.name)) {
        if (excluded.get(m.name).has(r.id)) continue;
        for (const fk of fks(m)) {
          const v = r[fk.field];
          if (v == null || !excluded.get(fk.target)?.has(v)) continue;
          if (fk.required) { excluded.get(m.name).add(r.id); changed = true; break; }
          r[fk.field] = null;
          nulled.push(`${m.name}.${fk.field}`);
        }
      }
    }
  }
  // Employee.userId points at User; a kept employee whose login was removed keeps no login
  const toCopy = new Map(models.map((m) => [m.name, rows.get(m.name).filter((r) => !excluded.get(m.name).has(r.id))]));

  console.log(`\nSource: ${sourceUrl}\nTarget: ${targetUrl.replace(/(:\/\/[^:]+:)[^@]+@/, '$1****@')}\n`);
  console.log('Table'.padEnd(22), 'in SQLite'.padStart(9), 'copy'.padStart(6), 'leave out'.padStart(10));
  for (const m of models) {
    const n = sourceCounts[m.name];
    if (!n) continue;
    console.log(m.name.padEnd(22), String(n).padStart(9), String(toCopy.get(m.name).length).padStart(6), String(n - toCopy.get(m.name).length).padStart(10));
  }
  if (nulled.length) console.log(`\nLinks cleared because the linked record is left out: ${[...new Set(nulled)].join(', ')}`);
  for (const [label, list, key] of [['logins', exclude.users, 'email'], ['employees', exclude.employees, 'employeeId'], ['departments', exclude.departments, 'name']]) {
    const model = { logins: 'User', employees: 'Employee', departments: 'Department' }[label];
    const missing = (list || []).filter((v) => !rows.get(model).some((r) => String(r[key]).toLowerCase() === String(v).toLowerCase()));
    if (missing.length) console.log(`Warning: ${label} not found in SQLite: ${missing.join(', ')}`);
  }

  if (!write) {
    console.log('\nDry run only. Add --yes to create the tables in PostgreSQL and copy the data.');
  } else {
    // ---- Create tables, check the target is empty ----
    sh('npx', ['prisma', 'db', 'push', `--schema=${clients.pg.schemaFile}`, '--skip-generate'], { DATABASE_URL: targetUrl });
    for (const m of models) {
      if (await dst[delegate(m)].count()) throw new Error(`Target table ${m.name} is not empty; refusing to mix data. Restore or empty it first.`);
    }

    // ---- Insert order: parents first; links that form cycles are filled in afterwards ----
    const done = new Set();
    const deferred = new Map(models.map((m) => [m.name, []]));
    const order = [];
    while (order.length < models.length) {
      let next = models.find((m) => !done.has(m.name) && fks(m).every((fk) => fk.target === m.name || done.has(fk.target)));
      if (!next) {
        // cycle: take any remaining model and postpone its links to unfinished models
        next = models.find((m) => !done.has(m.name));
        fks(next).filter((fk) => fk.target !== next.name && !done.has(fk.target)).forEach((fk) => deferred.get(next.name).push(fk.field));
      }
      fks(next).filter((fk) => fk.target === next.name).forEach((fk) => deferred.get(next.name).push(fk.field));
      order.push(next);
      done.add(next.name);
    }

    const fixJson = (m, r) => {
      for (const f of jsonFields(m)) if (r[f] === null) r[f] = Prisma.DbNull;
      return r;
    };
    for (const m of order) {
      const list = toCopy.get(m.name);
      const later = deferred.get(m.name);
      for (let i = 0; i < list.length; i += 500) {
        const chunk = list.slice(i, i + 500).map((r) => fixJson(m, { ...r, ...Object.fromEntries(later.map((f) => [f, null])) }));
        await dst[delegate(m)].createMany({ data: chunk });
      }
    }
    for (const m of order) {
      const later = deferred.get(m.name);
      if (!later.length) continue;
      for (const r of toCopy.get(m.name)) {
        const data = Object.fromEntries(later.filter((f) => r[f] != null).map((f) => [f, r[f]]));
        if (Object.keys(data).length) await dst[delegate(m)].update({ where: { id: r.id }, data });
      }
    }

    // ---- Verify ----
    const problems = [];
    for (const m of models) {
      const got = await dst[delegate(m)].count();
      if (got !== toCopy.get(m.name).length) problems.push(`${m.name}: expected ${toCopy.get(m.name).length}, found ${got}`);
    }
    if (problems.length) throw new Error(`Row counts do not match:\n  ${problems.join('\n  ')}`);
    console.log('\nCopied and verified: every table in PostgreSQL has exactly the expected number of rows.');
  }
} catch (err) {
  console.error(`\nMigration FAILED: ${err.message}`);
  process.exitCode = 1;
} finally {
  await src.$disconnect();
  await dst.$disconnect();
}
