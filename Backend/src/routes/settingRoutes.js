// src/routes/settingRoutes.js
//
// Typed company settings (see services/settingsStore.js).
//   GET  /api/settings              -> current values + definitions for the Settings page
//   PUT  /api/settings              -> update some values; every change is validated and audited
//   GET  /api/settings/permissions  -> read-only role/permission matrix
import express from 'express';
import prisma from '../config/prisma.js';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import { ValidationError } from '../utils/errors.js';
import { PERMISSIONS, ROLES } from '../config/permissions.js';
import {
  SETTING_CATEGORIES, SETTING_DEFINITIONS, getSettings, validateSettings, describeSettings,
} from '../services/settingsStore.js';

const router = express.Router();

router.get('/', authenticate, requirePermission('settings.view'), async (req, res, next) => {
  try {
    const values = await getSettings();
    const rows = await prisma.setting.findMany({
      where: { key: { in: Object.keys(SETTING_DEFINITIONS) } },
      select: { key: true, updatedAt: true },
    });
    res.json({
      status: 'success',
      data: {
        values,
        definitions: describeSettings(),
        categories: SETTING_CATEGORIES,
        updatedAt: Object.fromEntries(rows.map((r) => [r.key, r.updatedAt])),
      },
    });
  } catch (error) {
    next(error);
  }
});

router.put('/', authenticate, requirePermission('settings.manage'), async (req, res, next) => {
  try {
    const input = req.body?.values;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('Body must be { values: { key: value } }', null, 'VALIDATION_FAILED');
    }

    const { values, errors } = await validateSettings(input);
    if (Object.keys(errors).length) {
      return res.status(400).json({
        status: 'error',
        code: 'VALIDATION_FAILED',
        message: 'Some settings are invalid',
        errors: Object.entries(errors).map(([field, message]) => ({ field, message })),
      });
    }

    const current = await getSettings(Object.keys(values));
    const changed = Object.keys(values).filter(
      (k) => JSON.stringify(values[k]) !== JSON.stringify(current[k])
    );

    for (const key of changed) {
      const def = SETTING_DEFINITIONS[key];
      const row = await prisma.setting.upsert({
        where: { key },
        update: { value: JSON.stringify(values[key]) },
        create: {
          key,
          value: JSON.stringify(values[key]),
          category: def.category,
          description: def.label,
        },
      });
      await createAuditLog(
        req.user.id, 'UPDATE', 'settings', row.id,
        { key, value: current[key] }, { key, value: values[key] }, req
      );
    }

    res.json({
      status: 'success',
      message: changed.length ? `Saved ${changed.length} change(s)` : 'No changes',
      data: { values: await getSettings(), changed },
    });
  } catch (error) {
    next(error);
  }
});

router.get('/permissions', authenticate, requirePermission('settings.view'), (req, res) => {
  res.json({ status: 'success', data: { roles: ROLES, permissions: PERMISSIONS } });
});

export default router;
