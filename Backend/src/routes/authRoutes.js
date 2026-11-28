import express from 'express';
import bcrypt from 'bcryptjs';
import prisma from '../config/prisma.js';
import { validate, authSchemas } from '../middleware/validation.js';
import { authenticate } from '../middleware/auth.js';
import { generateTokens, verifyRefreshToken, generatePasswordResetToken } from '../utils/authUtils.js';
import { AppError, AuthenticationError, ValidationError } from '../utils/errors.js';
import { createAuditLog } from '../middleware/auditMiddleware.js';
import logger from '../utils/logger.js';
import { getSetting, getSettings } from '../services/settingsStore.js';
import { permissionsForRole } from '../config/permissions.js';
import { isManualLock } from '../services/accountService.js';

const router = express.Router();

// Portal names used in "please use the ... login" messages
const PORTAL_LABEL = { ADMIN: 'an Admin', HR: 'an HR', MANAGER: 'a Manager', EMPLOYEE: 'an Employee' };
// use centralized prisma client

const getEnvVariable = (key, defaultValue) => {
  const value = process.env[key];
  if (!value) {
    logger.warn(`Environment variable ${key} not set, using default: ${defaultValue}`);
    return defaultValue;
  }
  return value;
};

// Session length comes from Settings > Security ("Stay signed in for")
const refreshTtlMs = async () => (await getSetting('security.sessionDays')) * 24 * 60 * 60 * 1000;

// Strip secrets and attach the role's permission list for the frontend
const publicUser = (user) => {
  const {
    password, passwordResetToken, passwordResetExpires, failedLoginAttempts, lockedUntil, ...rest
  } = user;
  return { ...rest, permissions: permissionsForRole(user.role) };
};

// Create tokens and store the refresh token (one active session per user)
const issueSession = async (user) => {
  const tokens = generateTokens({ userId: user.id, role: user.role });
  await prisma.refreshToken.deleteMany({ where: { userId: user.id } });
  await prisma.refreshToken.create({
    data: { token: tokens.refreshToken, userId: user.id, expiresAt: new Date(Date.now() + (await refreshTtlMs())) }
  });
  return tokens;
};

// Login history is best-effort: never block a login because logging failed
const recordLogin = async (req, email, userId, success, reason) => {
  try {
    await prisma.loginHistory.create({
      data: {
        email,
        userId: userId || null,
        success,
        reason,
        ipAddress: req.ip,
        userAgent: req.get('user-agent')?.slice(0, 255)
      }
    });
  } catch (err) {
    logger.warn('Failed to record login history', { error: err.message });
  }
};

/** ========================= REGISTER ========================= */
router.post('/register', validate(authSchemas.register), async (req, res, next) => {
  try {
    if (!req.validatedData?.body) {
      throw new ValidationError('Validation data missing', null, 'VALIDATION_FAILED');
    }

    // Self-registration always creates an EMPLOYEE account that waits for HR approval
    const { email, password } = req.validatedData.body;

    // Check if user already exists
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      throw new ValidationError('User already exists with this email', null, 'USER_EXISTS');
    }

    // Hash password
    const saltRounds = parseInt(getEnvVariable('BCRYPT_ROUNDS', '12'));
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // Create user
    const user = await prisma.user.create({
      data: { email, password: hashedPassword, role: 'EMPLOYEE', isActive: false },
      select: { id: true, email: true, role: true, isActive: true, createdAt: true }
    });

    // Log audit
    await createAuditLog(user.id, 'CREATE', 'users', user.id, null, user, req);

    res.status(201).json({
      status: 'success',
      message: 'Registration received. You can log in once HR approves your account.',
      data: { user }
    });
  } catch (error) {
    next(error);
  }
});

/** ========================= LOGIN ========================= */
router.post('/login', async (req, res, next) => {
  try {
    const { email, password, role } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ status: 'error', message: 'Email and password required' });
    }

    const normalizedEmail = String(email).trim();
    const security = await getSettings(['security.maxFailedLogins', 'security.lockoutMinutes']);

    // Look up the account – accounts are only created by HR/Admin, never on login
    const user = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: { employee: { include: { department: true, position: true } } }
    });

    // Locked after too many failed attempts?
    if (user?.lockedUntil && user.lockedUntil > new Date()) {
      await recordLogin(req, normalizedEmail, user.id, false, 'LOCKED');
      if (isManualLock(user.lockedUntil)) {
        return res.status(423).json({
          status: 'error',
          code: 'ACCOUNT_LOCKED',
          message: 'Your account has been locked by an Admin. Please contact them.'
        });
      }
      const minutes = Math.ceil((user.lockedUntil - Date.now()) / 60000);
      return res.status(423).json({
        status: 'error',
        code: 'ACCOUNT_LOCKED',
        message: `Too many failed attempts. Try again in ${minutes} minute(s) or ask an Admin to unlock your account.`
      });
    }

    const passwordOk = user ? await bcrypt.compare(password, user.password) : false;
    if (!user || !passwordOk) {
      if (user) {
        const attempts = user.failedLoginAttempts + 1;
        const lock = attempts >= security['security.maxFailedLogins'];
        await prisma.user.update({
          where: { id: user.id },
          data: {
            failedLoginAttempts: lock ? 0 : attempts,
            lockedUntil: lock ? new Date(Date.now() + security['security.lockoutMinutes'] * 60000) : null
          }
        });
        if (lock) await createAuditLog(null, 'LOCK', 'users', user.id, null, { reason: 'Too many failed logins' }, req);
      }
      await recordLogin(req, normalizedEmail, user?.id, false, 'INVALID_CREDENTIALS');
      return res.status(401).json({ status: 'error', code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
    }

    // Accounts stay locked until approved: Employee logins by HR or an Admin,
    // HR / Manager / Admin logins by an Admin only
    if (!user.isActive) {
      await recordLogin(req, normalizedEmail, user.id, false, 'INACTIVE');
      const approver = user.role === 'EMPLOYEE' ? 'HR' : 'Admin';
      return res.status(403).json({
        status: 'error',
        code: 'ACCOUNT_PENDING_APPROVAL',
        message: user.lastLoginAt
          ? `Your account is disabled. Please contact ${approver === 'HR' ? 'HR' : 'an Admin'}.`
          : `Your account is awaiting ${approver} approval. You can log in once ${approver === 'HR' ? 'HR approves' : 'an Admin approves'} it.`
      });
    }

    if (user.employee && ['TERMINATED', 'INACTIVE'].includes(user.employee.employmentStatus)) {
      await recordLogin(req, normalizedEmail, user.id, false, 'EMPLOYEE_INACTIVE');
      return res.status(403).json({
        status: 'error',
        code: 'ACCOUNT_DISABLED',
        message: 'Your employee account is no longer active. Please contact HR.'
      });
    }

    // Separate portals, one per role: /login (Employee), /hr/login, /manager/login, /admin/login.
    // The portal must be given and must match the account's role.
    const portal = String(role || '').toUpperCase();
    if (portal !== user.role) {
      await recordLogin(req, normalizedEmail, user.id, false, 'ROLE_MISMATCH');
      return res.status(403).json({
        status: 'error',
        code: 'ROLE_MISMATCH',
        portal: user.role.toLowerCase(),
        message: `This is ${PORTAL_LABEL[user.role]} account. Please use the ${PORTAL_LABEL[user.role].replace(/^an? /, '')} login.`
      });
    }

    const { accessToken, refreshToken } = await issueSession(user);

    // Successful login resets the failure counter
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date(), failedLoginAttempts: 0, lockedUntil: null }
    });
    await recordLogin(req, normalizedEmail, user.id, true, null);
    await createAuditLog(user.id, 'LOGIN', 'users', user.id, null, null, req);

    logger.info('User logged in successfully', { userId: user.id, role: user.role });

    res.json({
      status: 'success',
      message: 'Login successful',
      data: { user: publicUser(user), accessToken, refreshToken }
    });
  } catch (error) {
    logger.error('Login error', { error: error.message });
    next(error);
  }
});

/** ========================= ME ========================= */
router.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.id },
      include: {
        employee: {
          include: {
            department: true,
            position: true,
            manager: { select: { id: true, firstName: true, lastName: true, email: true } }
          }
        }
      }
    });

    if (!user) {
      throw new AuthenticationError('User not found', null, 'USER_NOT_FOUND');
    }

    res.json({
      status: 'success',
      message: 'User profile retrieved successfully',
      data: { user: publicUser(user) }
    });
  } catch (error) {
    next(error);
  }
});

/** ========================= REFRESH ========================= */
// Exchanges a valid refresh token for a new token pair (rotation: the old one stops working)
router.post('/refresh', async (req, res, next) => {
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken) {
      return res.status(400).json({ status: 'error', code: 'TOKEN_REQUIRED', message: 'Refresh token required' });
    }

    const fail = () => res.status(401).json({ status: 'error', code: 'SESSION_EXPIRED', message: 'Session expired. Please log in again.' });

    let decoded;
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch {
      return fail();
    }

    const stored = await prisma.refreshToken.findUnique({ where: { token: refreshToken }, include: { user: true } });
    if (!stored || stored.userId !== decoded.userId || stored.expiresAt < new Date() || !stored.user.isActive) {
      return fail();
    }

    const tokens = await issueSession(stored.user);
    res.json({ status: 'success', data: tokens });
  } catch (error) {
    next(error);
  }
});

/** ========================= LOGOUT ========================= */
// Revokes the session server-side so a stolen refresh token can't be reused
router.post('/logout', authenticate, async (req, res, next) => {
  try {
    await prisma.refreshToken.deleteMany({ where: { userId: req.user.id } });
    await createAuditLog(req.user.id, 'LOGOUT', 'users', req.user.id, null, null, req);
    res.json({ status: 'success', message: 'Logged out' });
  } catch (error) {
    next(error);
  }
});

/** ========================= CHANGE PASSWORD ========================= */
router.post('/change-password', authenticate, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const minLength = await getSetting('security.passwordMinLength');

    if (!currentPassword || !newPassword) {
      throw new ValidationError('Current and new password are required', null, 'VALIDATION_FAILED');
    }
    if (newPassword.length < minLength || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      throw new ValidationError(`Password must be at least ${minLength} characters and contain letters and numbers`, null, 'WEAK_PASSWORD');
    }
    if (newPassword === currentPassword) {
      throw new ValidationError('New password must be different from the current one', null, 'SAME_PASSWORD');
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    if (!(await bcrypt.compare(currentPassword, user.password))) {
      throw new ValidationError('Current password is incorrect', null, 'WRONG_PASSWORD');
    }

    const hashed = await bcrypt.hash(newPassword, parseInt(getEnvVariable('BCRYPT_ROUNDS', '12')));
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { password: hashed, mustChangePassword: false, passwordChangedAt: new Date() },
      include: { employee: { include: { department: true, position: true } } }
    });
    await createAuditLog(user.id, 'PASSWORD_CHANGE', 'users', user.id, null, null, req);

    // Rotate the session so other devices using the old password are signed out
    const tokens = await issueSession(updated);
    res.json({ status: 'success', message: 'Password changed', data: { user: publicUser(updated), ...tokens } });
  } catch (error) {
    next(error);
  }
});

export default router;
