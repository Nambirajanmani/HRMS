import jwt from 'jsonwebtoken';
import { randomBytes, randomUUID } from 'crypto';
import { ValidationError, AuthenticationError } from './errors.js';
import logger from './logger.js';

// Payload validation schema for JWT generation
const payloadSchema = {
  generate: {
    userId: (value) =>
      typeof value === 'string' &&
      (
        value.startsWith('usr-') || // Allow IDs like usr-001
        /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value) // Allow UUIDs
      ),
    role: (value) => ['ADMIN', 'HR', 'MANAGER', 'EMPLOYEE'].includes(value),
  },
};

// Validate JWT payload
const validatePayload = (payload, schema) => {
  const errors = Object.entries(schema).reduce((acc, [key, validator]) => {
    if (!(key in payload) || !validator(payload[key])) {
      acc.push(`Invalid ${key}`);
    }
    return acc;
  }, []);

  if (errors.length > 0) {
    throw new ValidationError('Invalid token payload', errors, 'INVALID_PAYLOAD');
  }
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

// Signing secrets must be configured; a hardcoded fallback would let anyone forge tokens.
const requireSecret = (key) => {
  const value = process.env[key];
  if (!value || value.length < 32) {
    throw new Error(`${key} is missing or too short (min 32 chars). Set it in Backend/.env`);
  }
  return value;
};

// Generate access and refresh tokens
export const generateTokens = (payload) => {
  validatePayload(payload, payloadSchema.generate);

  const accessToken = jwt.sign(
    payload,
    requireSecret('JWT_ACCESS_SECRET'),
    {
      expiresIn: getEnvVariable('JWT_ACCESS_EXPIRES_IN', '15m'),
      jwtid: randomUUID(), // unique per token, so two tokens issued in the same second never collide
      issuer: 'hrms-backend',
      audience: 'hrms-client',
    }
  );

  const refreshToken = jwt.sign(
    payload,
    requireSecret('JWT_REFRESH_SECRET'),
    {
      expiresIn: getEnvVariable('JWT_REFRESH_EXPIRES_IN', '7d'),
      jwtid: randomUUID(),
      issuer: 'hrms-backend',
      audience: 'hrms-client',
    }
  );

  return { accessToken, refreshToken };
};

// Verify access token
export const verifyAccessToken = (token) => {
  if (!token || typeof token !== 'string') {
    throw new AuthenticationError('Invalid access token', ['Token is missing or not a string'], 'INVALID_TOKEN');
  }
  try {
    return jwt.verify(token, requireSecret('JWT_ACCESS_SECRET'), {
      issuer: 'hrms-backend',
      audience: 'hrms-client',
    });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new AuthenticationError('Access token expired', null, 'TOKEN_EXPIRED');
    }
    throw new AuthenticationError('Invalid access token', [error.message], 'INVALID_TOKEN');
  }
};

// Verify refresh token
export const verifyRefreshToken = (token) => {
  if (!token || typeof token !== 'string') {
    throw new AuthenticationError('Invalid refresh token', ['Token is missing or not a string'], 'INVALID_TOKEN');
  }
  try {
    return jwt.verify(token, requireSecret('JWT_REFRESH_SECRET'), {
      issuer: 'hrms-backend',
      audience: 'hrms-client',
    });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw new AuthenticationError('Refresh token expired', null, 'TOKEN_EXPIRED');
    }
    throw new AuthenticationError('Invalid refresh token', [error.message], 'INVALID_TOKEN');
  }
};

// Generate password reset token
export const generatePasswordResetToken = () => {
  const token = randomBytes(32).toString('hex');
  const expiresAt = Date.now() + parseInt(getEnvVariable('PASSWORD_RESET_TOKEN_EXPIRES_MS', '600000')); // 10 minutes
  return { token, expiresAt };
};