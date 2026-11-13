// Helpers for the PostgreSQL command-line tools (pg_dump, pg_restore, psql).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// PG_BIN overrides; otherwise the newest standard Windows install, otherwise PATH
export const pgBin = (tool) => {
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  if (process.env.PG_BIN) return path.join(process.env.PG_BIN, exe);
  if (process.platform === 'win32') {
    for (const v of ['18', '17', '16', '15', '14']) {
      const p = path.join('C:\\Program Files\\PostgreSQL', v, 'bin', exe);
      if (existsSync(p)) return p;
    }
  }
  return tool;
};

// postgresql://user:pass@host:port/db?schema=public -> connection parts for the CLI tools
export const parsePgUrl = (url) => {
  const u = new URL(url);
  return {
    host: u.hostname || 'localhost',
    port: u.port || '5432',
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    schema: u.searchParams.get('schema') || 'public',
  };
};

export const withDatabase = (url, database) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

// Run a PostgreSQL tool; the password goes through PGPASSWORD, never the command line
export const runPg = (tool, args, url) => {
  const c = parsePgUrl(url);
  const r = spawnSync(pgBin(tool), ['-h', c.host, '-p', c.port, '-U', c.user, '-w', ...args], {
    env: { ...process.env, PGPASSWORD: c.password },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw new Error(`${tool} could not start (${r.error.message}). Set PG_BIN to the PostgreSQL bin folder.`);
  if (r.status !== 0) throw new Error(`${tool} failed: ${(r.stderr || r.stdout || '').trim().slice(0, 1000)}`);
  return r.stdout;
};

export const isPostgresUrl = (url) => /^postgres(ql)?:\/\//i.test(url || '');
