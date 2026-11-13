// src/routes/notificationRoutes.js  (mounted at /api/notifications) — always the caller's own notifications
//   GET   /api/notifications?unreadOnly&page&limit   { notifications, unread, pagination }
//   GET   /api/notifications/unread-count
//   PATCH /api/notifications/:id/read
//   POST  /api/notifications/read-all
import express from 'express';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { NotFoundError } from '../utils/errors.js';

const router = express.Router();
router.use(authenticate, requirePermission('notifications.own'));

const unreadCount = (userId) => prisma.notification.count({ where: { userId, isRead: false } });

router.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const where = { userId: req.user.id, ...(req.query.unreadOnly === 'true' && { isRead: false }) };
    const [notifications, total, unread] = await Promise.all([
      prisma.notification.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
        select: { id: true, message: true, type: true, link: true, isRead: true, createdAt: true },
      }),
      prisma.notification.count({ where }),
      unreadCount(req.user.id),
    ]);
    res.json({ status: 'success', data: { notifications, unread, pagination: { page, limit, total, pages: Math.ceil(total / limit) } } });
  } catch (err) { next(err); }
});

router.get('/unread-count', async (req, res, next) => {
  try {
    res.json({ status: 'success', data: { unread: await unreadCount(req.user.id) } });
  } catch (err) { next(err); }
});

router.patch('/:id/read', async (req, res, next) => {
  try {
    const { count } = await prisma.notification.updateMany({ where: { id: req.params.id, userId: req.user.id }, data: { isRead: true } });
    if (!count) throw new NotFoundError('Notification not found');
    res.json({ status: 'success', data: { unread: await unreadCount(req.user.id) } });
  } catch (err) { next(err); }
});

router.post('/read-all', async (req, res, next) => {
  try {
    await prisma.notification.updateMany({ where: { userId: req.user.id, isRead: false }, data: { isRead: true } });
    res.json({ status: 'success', data: { unread: 0 } });
  } catch (err) { next(err); }
});

export default router;
