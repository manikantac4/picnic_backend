const jwt = require('jsonwebtoken');
const { db } = require('../db');
const { JWT_ACCESS_SECRET } = require('../config/env');
const { safeEqualStrings } = require('../utils/crypto');

function hasDangerousKey(key) {
  return key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function sanitizeValue(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizeValue);
  }
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (hasDangerousKey(key)) {
        continue;
      }
      clean[key] = sanitizeValue(val);
    }
    return clean;
  }
  if (typeof value === 'string') {
    return value.replace(/\0/g, '');
  }
  return value;
}

function sanitizeObjectInPlace(obj) {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (hasDangerousKey(key)) {
      delete obj[key];
    } else {
      obj[key] = sanitizeValue(obj[key]);
    }
  }
}

function sanitizeNoSqlInput(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeValue(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    sanitizeObjectInPlace(req.query);
  }
  if (req.params && typeof req.params === 'object') {
    sanitizeObjectInPlace(req.params);
  }
  next();
}

function requireCsrf(req, res, next) {
  const safeMethods = ['GET', 'HEAD', 'OPTIONS'];
  if (safeMethods.includes(req.method)) return next();

  const cookieToken = req.cookies?.csrf_token;
  const headerToken = req.get('x-csrf-token');

  if (!cookieToken || !headerToken || !safeEqualStrings(cookieToken, headerToken)) {
    return res.status(403).json({
      error: 'Invalid or missing CSRF token. Please refresh and try again.',
    });
  }
  next();
}

async function requireAuth(req, res, next) {
  try {
    let token = req.cookies?.access_token;
    if (!token) {
      const authHeader = req.get('authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.slice(7).trim();
      }
    }

    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const payload = jwt.verify(token, JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
    });

    const admin = await db.admins.findOneAsync({ _id: payload.sub });
    if (!admin) {
      return res.status(401).json({ error: 'Account no longer active' });
    }

    req.admin = {
      id: admin._id,
      username: admin.username,
      displayName: admin.displayName,
      role: admin.role,
      isDefaultPassword: Boolean(admin.isDefaultPassword),
    };
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Session expired', code: 'TOKEN_EXPIRED' });
    }
    return res.status(401).json({ error: 'Invalid authentication token' });
  }
}

function requireSuperadmin(req, res, next) {
  if (!req.admin || req.admin.role !== 'superadmin') {
    return res.status(403).json({ error: 'Superadmin privileges required for this action' });
  }
  next();
}

function getClientIp(req) {
  const forwarded = req.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

module.exports = {
  sanitizeNoSqlInput,
  requireCsrf,
  requireAuth,
  requireSuperadmin,
  getClientIp,
};
