// Automated test run against a throw-away database. Never touches the real database.
//
//   npm test                 run everything
//   npm test -- --keep       keep the test database afterwards (name/path is printed)
//   npm test -- security     only files whose name contains "security"
//
// Steps: create an empty database (a SQLite file in the temp folder, or a hrms_test_<n> PostgreSQL
// database, matching the provider in prisma/schema.prisma) -> apply the Prisma schema ->
// seed one Admin -> start the real server on port 3999 -> run tests/*.test.mjs one file
// at a time over HTTP -> stop the server -> delete the database.
import 'dotenv/config';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPg, withDatabase, isPostgresUrl } from '../scripts/pgTools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const only = args.filter((a) => !a.startsWith('--'));
const port = process.env.TEST_PORT || '3999';
const stamp = Date.now();
const docDir = path.join(tmpdir(), `hrms-test-docs-${stamp}`);
const serverLogFile = path.join(tmpdir(), `hrms-test-${stamp}-server.log`);

// Which database engine the schema is built for
const datasource = readFileSync(path.join(root, 'prisma', 'schema.prisma'), 'utf8').split('datasource')[1];
const provider = /provider\s*=\s*"(\w+)"/.exec(datasource)[1];
const postgres = provider === 'postgresql';
const pgBase = [process.env.DATABASE_URL, process.env.DATABASE_URL_POSTGRES].find(isPostgresUrl);
if (postgres && !pgBase) {
  console.error('The schema uses PostgreSQL: set DATABASE_URL (or DATABASE_URL_POSTGRES) in .env');
  process.exit(1);
}
const dbFile = path.join(tmpdir(), `hrms-test-${stamp}.db`);
const testDbName = `hrms_test_${stamp}`;
const testDbUrl = postgres ? withDatabase(pgBase, testDbName) : `file:${dbFile.replace(/\\/g, '/')}`;

export const ADMIN = { email: 'test.admin@example.com', password: 'Admin@12345' };

const env = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: testDbUrl,
  PORT: port,
  EMAIL_ENABLED: 'false',
  RATE_LIMIT_MAX: '100000',
  SPEED_LIMIT_AFTER: '100000',
  LOG_LEVEL: 'error',
  BCRYPT_ROUNDS: '4',
  AUDIT_LOGGING_ENABLED: 'true',
  DOCUMENT_STORAGE_DIR: docDir,
  TEST_BASE_URL: `http://localhost:${port}/api`,
  TEST_ADMIN_EMAIL: ADMIN.email,
  TEST_ADMIN_PASSWORD: ADMIN.password,
  TEST_DB_URL: testDbUrl,
  TEST_DB_ENGINE: provider,
  TEST_DB_NAME: testDbName,
};

const run = (cmd, cmdArgs, label) => {
  const r = spawnSync(cmd, cmdArgs, { cwd: root, env, stdio: 'pipe', shell: process.platform === 'win32', encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`✗ ${label} failed\n${r.stdout}\n${r.stderr}`);
    throw new Error(`${label} failed`);
  }
  console.log(`✓ ${label}`);
};

const waitForServer = async (server) => {
  for (let i = 0; i < 60; i += 1) {
    if (server.exitCode !== null) throw new Error('Test server exited during start-up');
    try {
      const r = await fetch(`http://localhost:${port}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Test server did not start within 30 s');
};

let server;
let exitCode = 1;
try {
  console.log(`Test database: ${postgres ? `PostgreSQL ${testDbName}` : dbFile}`);
  // db push creates the PostgreSQL database if it does not exist (the login needs CREATEDB)
  run('npx', ['prisma', 'db', 'push', '--skip-generate'], 'schema applied to empty test database');
  run('node', ['scripts/set-password.js', ADMIN.email, ADMIN.password, 'ADMIN'], 'test Admin seeded');

  // Server output goes to a file: a pipe would fill up while the tests run and freeze the server
  const logFd = openSync(serverLogFile, 'w');
  server = spawn('node', ['src/server.js'], { cwd: root, env, stdio: ['ignore', logFd, logFd] });
  try {
    await waitForServer(server);
  } catch (err) {
    console.error(readFileSync(serverLogFile, 'utf8').slice(-4000));
    throw err;
  }
  console.log(`✓ test server running on port ${port}\n`);

  const files = readdirSync(path.join(root, 'tests'))
    .filter((f) => f.endsWith('.test.mjs') && (only.length === 0 || only.some((o) => f.includes(o))))
    .sort()
    .map((f) => path.join('tests', f));

  // One file at a time: they share the database
  const t = spawnSync('node', ['--test', '--test-concurrency=1', '--test-timeout=60000', '--test-reporter=spec', ...files], { cwd: root, env, stdio: 'inherit' });
  exitCode = t.status ?? 1;
  if (exitCode !== 0) {
    const lines = readFileSync(serverLogFile, 'utf8').split(/\r?\n/);
    const crash = lines.filter((l) => /error|exception|unhandled/i.test(l)).slice(-15).join('\n');
    if (crash) console.log(`\n--- test server errors (last 15, full log: ${serverLogFile}) ---\n${crash.slice(-6000)}`);
  }
} catch (err) {
  console.error(err.message);
} finally {
  if (server && server.exitCode === null) server.kill();
  await new Promise((r) => setTimeout(r, 500));
  if (keep) {
    console.log(`\nKept test database: ${postgres ? testDbName : dbFile}`);
  } else {
    for (const f of [dbFile, `${dbFile}-journal`, ...(exitCode === 0 ? [serverLogFile] : [])]) {
      if (existsSync(f)) try { rmSync(f); } catch { /* still locked */ }
    }
    if (postgres) {
      for (const db of [testDbName, `${testDbName}_restored`]) {
        try { runPg('psql', ['-d', 'postgres', '-c', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`], pgBase); } catch (err) { console.warn(`Could not drop ${db}: ${err.message}`); }
      }
    }
  }
  rmSync(docDir, { recursive: true, force: true });
}
process.exit(exitCode);
