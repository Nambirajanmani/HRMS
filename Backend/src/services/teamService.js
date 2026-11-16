// Manager portal: "My Team". Everything here is scoped with utils/team.js and returns a
// LIMITED view of a person: never salary, bank details, documents, address or HR notes.
import prisma from '../config/prisma.js';
import { NotFoundError } from '../utils/errors.js';
import { myTeamIds, assertInTeam } from '../utils/team.js';
import { loadRules, todayLocal, dailyView } from './attendanceEngine.js';
import { like } from '../utils/dbText.js';
import { getSettings } from './settingsStore.js';

const dayKey = (s) => new Date(`${s}T00:00:00.000Z`);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const name = (e) => `${e.firstName} ${e.lastName}`;

// The only fields a Manager ever receives about a team member
export const LIMITED_SELECT = {
  id: true, employeeId: true, firstName: true, lastName: true, email: true, phone: true, profilePicture: true,
  employmentStatus: true, employmentType: true, hireDate: true, probationEndDate: true, plannedExitDate: true,
  department: { select: { id: true, name: true } }, position: { select: { id: true, title: true } },
  manager: { select: { id: true, firstName: true, lastName: true } },
};

const balancesFor = async (ids, year) => {
  const rows = await prisma.leaveBalance.findMany({
    where: { employeeId: { in: ids }, year },
    select: { employeeId: true, remaining: true, used: true, allocated: true, carryForward: true, policy: { select: { name: true } } },
  });
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.employeeId)) by.set(r.employeeId, []);
    by.get(r.employeeId).push({ type: r.policy.name, remaining: r.remaining, used: r.used, allocated: r.allocated + r.carryForward });
  }
  return by;
};

export const teamMembers = async (req, { search, status } = {}) => {
  const ids = await myTeamIds(req);
  if (!ids.length) return { members: [], today: null };
  const today = todayLocal(await loadRules());
  const [people, view, balances] = await Promise.all([
    prisma.employee.findMany({
      where: { id: { in: ids }, ...(search && { OR: [{ firstName: like(search) }, { lastName: like(search) }, { employeeId: like(search) }, { email: like(search) }] }) },
      select: LIMITED_SELECT,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    }),
    dailyView(today, { employeeIds: ids }),
    balancesFor(ids, Number(today.slice(0, 4))),
  ]);
  const todayBy = new Map(view.rows.map((r) => [r.employee.id, r]))
  let members = people.map((p) => {
    const t = todayBy.get(p.id);
    return {
      ...p, name: name(p),
      today: t ? { status: t.status, checkIn: t.checkIn, checkOut: t.checkOut, leaveType: t.leave || null } : null,
      leaveBalances: balances.get(p.id) || [],
    };
  });
  if (status) members = members.filter((m) => m.today?.status === status);
  return { members, today, dayType: view.dayType };
};

export const teamMemberProfile = async (req, employeeId) => {
  await assertInTeam(req, employeeId);
  const p = await prisma.employee.findUnique({ where: { id: employeeId }, select: LIMITED_SELECT });
  if (!p) throw new NotFoundError('Employee not found');
  const today = todayLocal(await loadRules());
  const monthStart = `${today.slice(0, 7)}-01`;
  const [attendance, balances, upcoming] = await Promise.all([
    prisma.attendance.groupBy({
      by: ['status'], where: { employeeId, date: { gte: dayKey(monthStart), lte: dayKey(today) } }, _count: { _all: true },
    }),
    balancesFor([employeeId], Number(today.slice(0, 4))),
    prisma.leaveRequest.findMany({
      where: { employeeId, status: { in: ['PENDING', 'APPROVED'] }, endDate: { gte: dayKey(today) } },
      select: { id: true, startDate: true, endDate: true, days: true, status: true, stage: true, policy: { select: { name: true } } },
      orderBy: { startDate: 'asc' }, take: 10,
    }),
  ]);
  return {
    ...p, name: name(p),
    probation: p.employmentStatus === 'PROBATION' ? { endDate: p.probationEndDate, overdue: !!p.probationEndDate && ymd(p.probationEndDate) < today } : null,
    attendanceThisMonth: Object.fromEntries(attendance.map((a) => [a.status, a._count._all])),
    leaveBalances: balances.get(employeeId) || [],
    upcomingLeave: upcoming,
  };
};

// The caller's reporting line: managers above (up to the top) and direct team below
export const reportingLine = async (req) => {
  const me = req.user?.employee?.id;
  if (!me) return { me: null, above: [], team: [] };
  const self = await prisma.employee.findUnique({ where: { id: me }, select: { ...LIMITED_SELECT, managerId: true } });
  const above = [];
  let next = self?.managerId;
  for (let i = 0; next && i < 20; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const m = await prisma.employee.findUnique({ where: { id: next }, select: { id: true, firstName: true, lastName: true, managerId: true, position: { select: { title: true } }, department: { select: { name: true } } } });
    if (!m) break;
    above.push({ id: m.id, name: name(m), title: m.position?.title || null, department: m.department?.name || null });
    next = m.managerId;
  }
  const teamIds = await myTeamIds(req, { includeDelegated: false });
  const team = await prisma.employee.findMany({ where: { id: { in: teamIds } }, select: { id: true, firstName: true, lastName: true, position: { select: { title: true } } }, orderBy: { firstName: 'asc' } });
  return {
    me: self ? { id: self.id, name: name(self), title: self.position?.title || null, department: self.department?.name || null } : null,
    above,
    team: team.map((t) => ({ id: t.id, name: name(t), title: t.position?.title || null })),
  };
};

// Team leave calendar for a month: approved and pending leave, holidays, and clash days
// (more team members away than the approvals.clashThreshold setting allows without a warning)
export const teamCalendar = async (req, { month, policyId, employeeId } = {}) => {
  const ids = await myTeamIds(req);
  if (employeeId && !ids.includes(employeeId)) await assertInTeam(req, employeeId);
  const first = `${month}-01`;
  const [y, m] = month.split('-').map(Number);
  const last = ymd(new Date(Date.UTC(y, m, 0)));
  const [leaves, holidays, settings] = await Promise.all([
    prisma.leaveRequest.findMany({
      where: {
        employeeId: { in: employeeId ? [employeeId] : ids }, status: { in: ['APPROVED', 'PENDING'] },
        startDate: { lte: dayKey(last) }, endDate: { gte: dayKey(first) },
        ...(policyId && { policyId }),
      },
      select: { id: true, startDate: true, endDate: true, status: true, stage: true, days: true, employeeId: true, employee: { select: { firstName: true, lastName: true } }, policy: { select: { id: true, name: true } } },
      orderBy: { startDate: 'asc' },
    }),
    prisma.holiday.findMany({ where: { date: { gte: dayKey(first), lte: dayKey(last) } }, select: { date: true, name: true } }),
    getSettings(['approvals.clashThreshold']),
  ]);
  const threshold = settings['approvals.clashThreshold'];
  const days = {};
  for (let d = first; d <= last; d = ymd(new Date(dayKey(d).getTime() + 86400000))) days[d] = { away: [] };
  for (const l of leaves) {
    for (let d = ymd(l.startDate) < first ? first : ymd(l.startDate); d <= (ymd(l.endDate) > last ? last : ymd(l.endDate)); d = ymd(new Date(dayKey(d).getTime() + 86400000))) {
      days[d].away.push({ name: name(l.employee), status: l.status, type: l.policy.name });
    }
  }
  for (const h of holidays) days[ymd(h.date)].holiday = h.name;
  const rules = await loadRules();
  for (const d of Object.keys(days)) if (rules.weeklyOff.has(dayKey(d).getUTCDay())) days[d].weeklyOff = true;
  // Clash: more than `threshold` people away (the person asking plus `threshold` others)
  const clashDays = Object.entries(days).filter(([, v]) => !v.holiday && !v.weeklyOff && v.away.length > threshold).map(([d]) => d);
  return {
    month, threshold, teamSize: ids.length,
    leaves: leaves.map((l) => ({ ...l, name: name(l.employee) })),
    holidays: holidays.map((h) => ({ date: ymd(h.date), name: h.name })),
    days, clashDays,
  };
};
