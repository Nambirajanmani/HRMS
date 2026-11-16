// Manager go-live check: are the reporting lines right before managers get access?
//   npm run check:managers
// Read-only. Prints every manager with their team so HR can confirm it against reality,
// then lists problems. Exits with code 1 if anything marked FAIL needs fixing.
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];
const prisma = new PrismaClient();
const results = [];
const check = (level, label, detail = '') => results.push({ level, label, detail });
const name = (e) => `${e.firstName} ${e.lastName} (${e.employeeId})`;

try {
  const people = await prisma.employee.findMany({
    select: {
      id: true, employeeId: true, firstName: true, lastName: true, employmentStatus: true, managerId: true,
      user: { select: { email: true, role: true, isActive: true } },
    },
    orderBy: { employeeId: 'asc' },
  });
  const byId = new Map(people.map((p) => [p.id, p]));
  const working = people.filter((p) => WORKING.includes(p.employmentStatus));

  // ---- Teams, for HR to confirm ----
  const teams = new Map();
  for (const p of working) {
    if (!p.managerId) continue;
    if (!teams.has(p.managerId)) teams.set(p.managerId, []);
    teams.get(p.managerId).push(p);
  }
  console.log('\nTeams (direct reports who still work here). Confirm each one with HR:\n');
  if (!teams.size) console.log('  (nobody has a manager set)');
  for (const [mid, members] of [...teams].sort((a, b) => b[1].length - a[1].length)) {
    const m = byId.get(mid);
    const role = m?.user ? `${m.user.role}${m.user.isActive ? '' : ', login disabled'}` : 'no login';
    console.log(`  ${m ? name(m) : mid}  [${role}]  ${members.length} ${members.length === 1 ? 'person' : 'people'}`);
    for (const e of members) console.log(`      - ${name(e)}${e.employmentStatus === 'ON_LEAVE' ? ' (on leave)' : ''}`);
  }

  // ---- Problems ----
  for (const p of people) if (p.managerId === p.id) check('FAIL', `${name(p)} is set as their own manager`);

  for (const p of working) {
    const seen = new Set([p.id]);
    for (let cur = p.managerId; cur; cur = byId.get(cur)?.managerId) {
      if (seen.has(cur)) { check('FAIL', `Reporting loop involving ${name(p)}`, 'fix the manager field so the chain ends at the top'); break; }
      seen.add(cur);
    }
  }

  for (const [mid, members] of teams) {
    const m = byId.get(mid);
    const who = members.length === 1 ? '1 person reports' : `${members.length} people report`;
    if (!m) { check('FAIL', `${who} to a missing employee record`, members.map(name).join(', ')); continue; }
    if (!WORKING.includes(m.employmentStatus)) {
      check('FAIL', `${who} to ${name(m)}, who is ${m.employmentStatus}`, `give them a new manager: ${members.map(name).join(', ')}`);
    } else if (!m.user) {
      check('WARN', `${name(m)} has a team but no login`, 'approve their login, then give it the Manager role (requests go to HR until then)');
    } else if (!m.user.isActive) {
      check('WARN', `${name(m)} has a team but their login is disabled`, 'requests go to HR until it is enabled');
    } else if (m.user.role === 'EMPLOYEE') {
      check('WARN', `${name(m)} has a team but the Employee role`, `give ${m.user.email} the Manager role under Users & Roles (requests go to HR until then)`);
    }
  }

  const noManager = working.filter((p) => !p.managerId);
  if (noManager.length) {
    check('WARN', `${noManager.length} working ${noManager.length === 1 ? 'person has' : 'people have'} no manager`,
      `their requests go straight to HR; fine for the top of the company, otherwise set one: ${noManager.map(name).join(', ')}`);
  }

  for (const p of people) {
    if (p.user?.role === 'MANAGER' && p.user.isActive && !teams.has(p.id)) {
      check('WARN', `${name(p)} has the Manager role but nobody reports to them`, 'their team pages will be empty');
    }
  }
  const unlinkedManagers = await prisma.user.findMany({ where: { role: 'MANAGER', isActive: true, employee: null }, select: { email: true } });
  for (const u of unlinkedManagers) check('WARN', `Manager login ${u.email} has no employee record`, 'it cannot have a team');

  if (!results.some((r) => r.level === 'FAIL')) check('OK', 'No reporting loops, and no team reports to someone who has left');
} catch (err) {
  check('FAIL', 'Could not read the database', err.message);
} finally {
  await prisma.$disconnect();
}

console.log('\nChecks:\n');
for (const r of results) console.log(`  ${r.level.padEnd(4)}  ${r.label}${r.detail ? `\n        ${r.detail}` : ''}`);
const fails = results.filter((r) => r.level === 'FAIL').length;
console.log(`\n${fails ? `${fails} problem(s) to fix before giving managers access.` : 'Ready, once HR has confirmed the teams above.'}\n`);
process.exit(fails ? 1 : 0);
