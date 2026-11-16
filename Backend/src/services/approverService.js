// Who gives the FIRST approval on a team member's request (leave, attendance corrections).
// One rule for every request type:
//   - the employee's manager, if that manager still works here and can sign in to the
//     Admin/HR/Manager portal (role ADMIN, HR or MANAGER with an active login)
//   - otherwise nobody: the request goes straight to HR
// Delegation and absent managers (Manager portal rule 2) are handled in resolveApprover().
import prisma from '../config/prisma.js';

export const APPROVER_ROLES = ['ADMIN', 'HR', 'MANAGER'];
const WORKING = ['ACTIVE', 'PROBATION', 'ON_LEAVE'];

// Optional hook: (managerEmployeeId, onDate) -> { approverEmployeeId | null, via } for absent managers
let resolveAbsence = async (managerId) => ({ approverEmployeeId: managerId, via: 'manager' });
export const registerAbsenceResolver = (fn) => { resolveAbsence = fn; };

export const usableApprover = (e) => !!e && WORKING.includes(e.employmentStatus) && !!e.user?.isActive && APPROVER_ROLES.includes(e.user.role);

/**
 * { requesterRole, approverEmployeeId, via }
 *   via: 'manager' | 'delegate' | 'none' (no usable manager) | 'absent' (manager away, no delegate)
 */
export const firstApprover = async (employeeId, { onDate = null } = {}) => {
  const e = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: {
      user: { select: { role: true } },
      manager: { select: { id: true, employmentStatus: true, user: { select: { role: true, isActive: true } } } },
    },
  });
  const requesterRole = e?.user?.role || 'EMPLOYEE';
  if (!usableApprover(e?.manager)) return { requesterRole, approverEmployeeId: null, via: 'none' };
  const r = await resolveAbsence(e.manager.id, onDate);
  return { requesterRole, ...r };
};
