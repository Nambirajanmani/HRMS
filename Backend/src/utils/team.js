// Team scoping: the one rule every Manager-facing action goes through.
// A "team" is the caller's direct reports who still work here. (Manager portal rule 1:
// direct reports only.) Delegated teams are added by services/delegationService.js.
import prisma from '../config/prisma.js';
import { AuthorizationError } from './errors.js';

const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];

// Optional hook so delegation can add the teams of managers who delegated to the caller
let extraTeams = async () => [];
export const registerDelegatedTeams = (fn) => { extraTeams = fn; };

// Employee ids the caller may see as "my team"
export const myTeamIds = async (req, { includeExited = false, includeDelegated = true } = {}) => {
  const me = req.user?.employee?.id;
  if (!me) return [];
  const managerIds = [me, ...(includeDelegated ? await extraTeams(me) : [])];
  const rows = await prisma.employee.findMany({
    where: { managerId: { in: managerIds }, id: { not: me }, ...(!includeExited && { employmentStatus: { in: WORKING } }) },
    select: { id: true },
  });
  return rows.map((r) => r.id);
};

// Refuse anything about a person outside the caller's team (also blocks edited IDs in the address)
export const assertInTeam = async (req, employeeId, opts) => {
  const ids = await myTeamIds(req, opts);
  if (!employeeId || !ids.includes(employeeId)) {
    throw new AuthorizationError('This person is not in your team', null, 'NOT_IN_TEAM');
  }
};
