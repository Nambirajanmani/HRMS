// src/routes/searchRoutes.js  (mounted at /api/search)
//   GET /api/search?q=   employees, departments and user accounts the caller may see (max a few of each)
import express from 'express';
import prisma from '../config/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { can } from '../config/permissions.js';
import { like } from '../utils/dbText.js';
import { myTeamIds } from '../utils/team.js';

const router = express.Router();

// Every word must match one of the fields: "john sal" finds John Salazar
const allTerms = (q, fields) => ({
  AND: q.split(/\s+/).filter(Boolean).slice(0, 4).map((t) => ({ OR: fields.map((f) => ({ [f]: like(t) })) })),
});

router.get('/', authenticate, async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const role = req.user.role;
    if (q.length < 2) return res.json({ status: 'success', data: { query: q, employees: [], departments: [], users: [] } });

    const [employees, departments, users] = await Promise.all([
      can(role, 'employees.view') || can(role, 'team.view')
        ? prisma.employee.findMany({
          // Managers only find their own team
          where: { ...allTerms(q, ['firstName', 'lastName', 'employeeId', 'email', 'phone']), ...(!can(role, 'employees.view') && { id: { in: await myTeamIds(req) } }) },
          select: { id: true, employeeId: true, firstName: true, lastName: true, employmentStatus: true, department: { select: { name: true } }, position: { select: { title: true } } },
          orderBy: [{ firstName: 'asc' }], take: 6,
        })
        : [],
      can(role, 'departments.view')
        ? prisma.department.findMany({ where: allTerms(q, ['name', 'description']), select: { id: true, name: true, isActive: true }, take: 4 })
        : [],
      can(role, 'users.view')
        ? prisma.user.findMany({
          where: { employee: null, ...allTerms(q, ['email']) }, // accounts without an employee record (employees show above)
          select: { id: true, email: true, role: true }, take: 4,
        })
        : [],
    ]);
    res.json({ status: 'success', data: { query: q, employees, departments, users } });
  } catch (err) { next(err); }
});

export default router;
