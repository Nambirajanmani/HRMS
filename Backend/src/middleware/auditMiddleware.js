// src/middleware/auditMiddleware.js
import { z } from 'zod';
import prisma from '../config/prisma.js';
import logger from '../utils/logger.js';

// Fields that must never be copied into the audit trail
const SENSITIVE_KEYS = new Set(['password', 'passwordResetToken', 'passwordResetExpires', 'token', 'refreshToken', 'accessToken']);
const redact = (value) => {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(redact);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).filter(([k]) => !SENSITIVE_KEYS.has(k)).map(([k, v]) => [k, redact(v)])
    );
  }
  return value;
};

// Get environment variable with logging
const getEnvVariable = (key, defaultValue) => {
  const value = process.env[key];
  if (!value) {
    logger.warn(`Environment variable ${key} not set, using default: ${defaultValue}`);
    return defaultValue;
  }
  return value;
};

// Audit log validation schema
const auditLogSchema = z.object({
  userId: z.string().uuid('Invalid user ID').nullable(),
  action: z.enum(['CREATE', 'UPDATE', 'DELETE', 'READ', 'LOGIN', 'LOGOUT', 'PASSWORD_CHANGE', 'APPROVE', 'REJECT', 'LOCK', 'UNLOCK']),
  resource: z.string().min(1, 'Resource is required'),
  resourceId: z.string().uuid('Invalid resource ID').nullable(),
  oldValues: z.any().optional(),
  newValues: z.any().optional(),
  ipAddress: z.string().optional(),
  userAgent: z.string().optional(),
});

// Audit middleware for request/response logging
const auditMiddleware = async (req, res, next) => {
  if (getEnvVariable('AUDIT_LOGGING_ENABLED', 'true') === 'false') {
    return next();
  }

  const startTime = Date.now();
  const auditData = {
    userId: req.user?.id || null,
    requestId: req.logger?.requestContext?.requestId || null,
    method: req.method,
    url: req.originalUrl,
    ip: req.ip || req.connection?.remoteAddress,
    userAgent: req.get('User-Agent'),
    timestamp: new Date().toISOString(),
  };

  // Capture response status
  const originalEnd = res.end;
  res.end = function (...args) {
    auditData.statusCode = res.statusCode;
    auditData.responseTime = Date.now() - startTime;
    req.logger?.info('API Call', auditData);
    originalEnd.apply(this, args);
  };

  next();
};

// Create audit log for specific actions.
// Audit entries are append-only: there is deliberately no update/delete helper.
// A logging failure is reported but never fails the business action that already happened.
const createAuditLog = async (userId, action, resource, resourceId, oldValues = null, newValues = null, req = null) => {
  if (getEnvVariable('AUDIT_LOGGING_ENABLED', 'true') === 'false') {
    return;
  }

  try {
    const validatedData = auditLogSchema.parse({
      userId,
      action,
      resource,
      resourceId,
      oldValues,
      newValues,
      ipAddress: req?.ip,
      userAgent: req?.get('User-Agent'),
    });

    await prisma.auditLog.create({
      data: {
        userId: validatedData.userId,
        action: validatedData.action,
        resource: validatedData.resource,
        resourceId: validatedData.resourceId,
        oldValues: redact(validatedData.oldValues) ?? undefined,
        newValues: redact(validatedData.newValues) ?? undefined,
        ipAddress: validatedData.ipAddress,
        userAgent: validatedData.userAgent,
      },
    });

    (req?.logger || logger).info('Audit log created', {
      userId: validatedData.userId,
      action: validatedData.action,
      resource: validatedData.resource,
      resourceId: validatedData.resourceId,
    });
  } catch (error) {
    const errorMessage = error instanceof z.ZodError
      ? `Invalid audit log data: ${error.errors.map((e) => e.message).join(', ')}`
      : `Failed to create audit log: ${error.message}`;
    (req?.logger || logger).error(errorMessage, { userId, action, resource, resourceId });
  }
};

// Export for ES Modules
export { auditMiddleware, createAuditLog };
