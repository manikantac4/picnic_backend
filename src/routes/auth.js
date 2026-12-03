const express = require('express');
const jwt = require('jsonwebtoken');
const { db, recordAuditLog } = require('../db');
const {
  JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET,
  ACCESS_TOKEN_TTL,
  REFRESH_TOKEN_TTL_DAYS,
  COOKIE_SECURE,
  COOKIE_SAMESITE,
} = require('../config/env');
const {
  hashPassword,
  verifyPassword,
  sha256,
  generateSecureToken,
} = require('../utils/crypto');
const {
  loginSchema,
  changePasswordSchema,
  createAdminSchema,
  validateBody,
} = require('../utils/validation');
const { requireAuth, requireSuperadmin, getClientIp } = require('../middleware/security');
const { loginLimiter, sensitiveActionLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

function setAuthCookies(res, accessToken, refreshToken) {
  const baseCookie = {
    httpOnly: true,
    sameSite: COOKIE_SAMESITE,
    secure: COOKIE_SECURE,
    path: '/',
  };

  res.cookie('access_token', accessToken, {
    ...baseCookie,
    maxAge: 15 * 60 * 1000,
  });

  res.cookie('refresh_token', refreshToken, {
    ...baseCookie,
    maxAge: REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearAuthCookies(res) {
  const baseCookie = {
    httpOnly: true,
    sameSite: COOKIE_SAMESITE,
    secure: COOKIE_SECURE,
    path: '/',
  };
  res.clearCookie('access_token', baseCookie);
  res.clearCookie('refresh_token', baseCookie);
}

function issueAccessToken(admin) {
  return jwt.sign(
    {
      sub: admin._id,
      username: admin.username,
      role: admin.role,
    },
    JWT_ACCESS_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: ACCESS_TOKEN_TTL,
    }
  );
}

async function issueAndStoreRefreshToken(admin, req, familyId = null) {
  const jti = generateSecureToken(16);
  const rawToken = jwt.sign(
    {
      sub: admin._id,
      jti,
      family: familyId || generateSecureToken(12),
    },
    JWT_REFRESH_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: `${REFRESH_TOKEN_TTL_DAYS}d`,
    }
  );

  const decoded = jwt.decode(rawToken);
  await db.refreshTokens.insertAsync({
    adminId: admin._id,
    tokenHash: sha256(rawToken),
    family: decoded.family,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    revokedAt: null,
    userAgent: (req.get('user-agent') || '').slice(0, 200),
    ip: getClientIp(req),
    createdAt: new Date().toISOString(),
  });

  return rawToken;
}

router.get('/csrf', (req, res) => {
  const token = generateSecureToken(24);
  res.cookie('csrf_token', token, {
    httpOnly: false,
    sameSite: COOKIE_SAMESITE,
    secure: COOKIE_SECURE,
    path: '/',
    maxAge: 24 * 60 * 60 * 1000,
  });
  res.json({ csrfToken: token });
});

router.post('/login', loginLimiter, validateBody(loginSchema), async (req, res) => {
  try {
    const { username, password } = req.validatedBody;
    const normalizedUsername = username.toLowerCase();
    const ip = getClientIp(req);

    const admin = await db.admins.findOneAsync({ username: normalizedUsername });
    if (!admin) {
      await recordAuditLog({
        adminUsername: normalizedUsername,
        action: 'LOGIN_FAILED',
        entityType: 'auth',
        summary: 'Login attempt with unknown username',
        ip,
      });
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    if (admin.lockedUntil && new Date(admin.lockedUntil).getTime() > Date.now()) {
      const minsLeft = Math.ceil((new Date(admin.lockedUntil).getTime() - Date.now()) / 60000);
      return res.status(423).json({
        error: `Account temporarily locked due to multiple failed logins. Try again in ${minsLeft} minute(s).`,
      });
    }

    const valid = await verifyPassword(password, admin.passwordHash);
    if (!valid) {
      const nextAttempts = (admin.failedAttempts || 0) + 1;
      const update = {
        failedAttempts: nextAttempts,
        updatedAt: new Date().toISOString(),
      };
      if (nextAttempts >= MAX_FAILED_ATTEMPTS) {
        update.lockedUntil = new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString();
      }
      await db.admins.updateAsync({ _id: admin._id }, { $set: update });

      await recordAuditLog({
        adminId: admin._id,
        adminUsername: admin.username,
        action: 'LOGIN_FAILED',
        entityType: 'auth',
        summary: `Failed login attempt (${nextAttempts}/${MAX_FAILED_ATTEMPTS})`,
        ip,
      });

      return res.status(401).json({ error: 'Invalid username or password' });
    }

    await db.admins.updateAsync(
      { _id: admin._id },
      { $set: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date().toISOString() } }
    );

    const accessToken = issueAccessToken(admin);
    const refreshToken = await issueAndStoreRefreshToken(admin, req);
    setAuthCookies(res, accessToken, refreshToken);

    await recordAuditLog({
      adminId: admin._id,
      adminUsername: admin.username,
      action: 'LOGIN_SUCCESS',
      entityType: 'auth',
      summary: 'Admin signed in successfully',
      ip,
    });

    res.json({
      admin: {
        id: admin._id,
        username: admin.username,
        displayName: admin.displayName,
        role: admin.role,
        isDefaultPassword: Boolean(admin.isDefaultPassword),
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication service error' });
  }
});

router.post('/refresh', async (req, res) => {
  try {
    const rawRefresh = req.cookies?.refresh_token;
    if (!rawRefresh) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'No refresh token provided' });
    }

    let decoded;
    try {
      decoded = jwt.verify(rawRefresh, JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
    } catch {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Invalid or expired refresh token' });
    }

    const tokenHash = sha256(rawRefresh);
    const stored = await db.refreshTokens.findOneAsync({ tokenHash });

    if (!stored) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Session not recognized' });
    }

    // Reuse detection: if token already revoked, revoke entire token family
    if (stored.revokedAt) {
      await db.refreshTokens.updateAsync(
        { family: stored.family, revokedAt: null },
        { $set: { revokedAt: new Date().toISOString() } },
        { multi: true }
      );
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Session reuse detected. Please log in again.' });
    }

    if (new Date(stored.expiresAt).getTime() <= Date.now()) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Refresh session expired' });
    }

    const admin = await db.admins.findOneAsync({ _id: decoded.sub });
    if (!admin) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Admin account not found' });
    }

    await db.refreshTokens.updateAsync(
      { _id: stored._id },
      { $set: { revokedAt: new Date().toISOString() } }
    );

    const newAccessToken = issueAccessToken(admin);
    const newRefreshToken = await issueAndStoreRefreshToken(admin, req, stored.family);
    setAuthCookies(res, newAccessToken, newRefreshToken);

    res.json({
      admin: {
        id: admin._id,
        username: admin.username,
        displayName: admin.displayName,
        role: admin.role,
        isDefaultPassword: Boolean(admin.isDefaultPassword),
      },
    });
  } catch (err) {
    console.error('Refresh error:', err);
    clearAuthCookies(res);
    res.status(500).json({ error: 'Failed to refresh session' });
  }
});

router.post('/logout', async (req, res) => {
  try {
    const rawRefresh = req.cookies?.refresh_token;
    if (rawRefresh) {
      await db.refreshTokens.updateAsync(
        { tokenHash: sha256(rawRefresh) },
        { $set: { revokedAt: new Date().toISOString() } }
      );
    }
    clearAuthCookies(res);
    res.json({ ok: true });
  } catch {
    clearAuthCookies(res);
    res.json({ ok: true });
  }
});

router.get('/me', requireAuth, async (req, res) => {
  res.json({ admin: req.admin });
});

router.post('/change-password', requireAuth, requireSuperadmin, sensitiveActionLimiter, validateBody(changePasswordSchema), async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.validatedBody;
    const admin = await db.admins.findOneAsync({ _id: req.admin.id });
    if (!admin) return res.status(404).json({ error: 'Admin not found' });

    const valid = await verifyPassword(currentPassword, admin.passwordHash);
    if (!valid) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const newHash = await hashPassword(newPassword);
    await db.admins.updateAsync(
      { _id: admin._id },
      { $set: { passwordHash: newHash, isDefaultPassword: false, updatedAt: new Date().toISOString() } }
    );

    // Revoke all existing refresh sessions on password change
    await db.refreshTokens.updateAsync(
      { adminId: admin._id, revokedAt: null },
      { $set: { revokedAt: new Date().toISOString() } },
      { multi: true }
    );

    const accessToken = issueAccessToken(admin);
    const refreshToken = await issueAndStoreRefreshToken(admin, req);
    setAuthCookies(res, accessToken, refreshToken);

    await recordAuditLog({
      adminId: admin._id,
      adminUsername: admin.username,
      action: 'PASSWORD_CHANGED',
      entityType: 'admin',
      entityId: admin._id,
      summary: 'Admin updated password and rotated sessions',
      ip: getClientIp(req),
    });

    res.json({ ok: true, isDefaultPassword: false });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to update password' });
  }
});

router.get('/admins', requireAuth, requireSuperadmin, async (req, res) => {
  const admins = await db.admins.findAsync({}).sort({ createdAt: 1 });
  res.json({
    admins: admins.map((a) => ({
      id: a._id,
      username: a.username,
      displayName: a.displayName,
      role: a.role,
      isDefaultPassword: Boolean(a.isDefaultPassword),
      lastLoginAt: a.lastLoginAt || null,
      createdAt: a.createdAt,
    })),
  });
});

router.post('/admins', requireAuth, sensitiveActionLimiter, validateBody(createAdminSchema), async (req, res) => {
  try {
    if (req.admin.role !== 'superadmin') {
      return res.status(403).json({ error: 'Only superadmin can create new admin accounts' });
    }

    const { username, displayName, password, role } = req.validatedBody;
    const normalized = username.toLowerCase();
    const existing = await db.admins.findOneAsync({ username: normalized });
    if (existing) {
      return res.status(409).json({ error: 'An admin with that username already exists' });
    }

    const passwordHash = await hashPassword(password);
    const now = new Date().toISOString();
    const created = await db.admins.insertAsync({
      username: normalized,
      displayName,
      role,
      passwordHash,
      isDefaultPassword: false,
      failedAttempts: 0,
      lockedUntil: null,
      createdAt: now,
      updatedAt: now,
    });

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'ADMIN_CREATED',
      entityType: 'admin',
      entityId: created._id,
      summary: `Created admin user "${normalized}" (${role})`,
      ip: getClientIp(req),
    });

    res.status(201).json({
      admin: {
        id: created._id,
        username: created.username,
        displayName: created.displayName,
        role: created.role,
        createdAt: created.createdAt,
      },
    });
  } catch (err) {
    console.error('Create admin error:', err);
    res.status(500).json({ error: 'Failed to create admin user' });
  }
});

router.delete('/admins/:id', requireAuth, sensitiveActionLimiter, async (req, res) => {
  try {
    if (req.admin.role !== 'superadmin') {
      return res.status(403).json({ error: 'Only superadmin can remove admin accounts' });
    }
    if (req.params.id === req.admin.id) {
      return res.status(400).json({ error: 'You cannot delete your own active admin account' });
    }

    const target = await db.admins.findOneAsync({ _id: req.params.id });
    if (!target) return res.status(404).json({ error: 'Admin user not found' });

    await db.admins.removeAsync({ _id: req.params.id }, {});
    await db.refreshTokens.updateAsync(
      { adminId: req.params.id, revokedAt: null },
      { $set: { revokedAt: new Date().toISOString() } },
      { multi: true }
    );

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'ADMIN_DELETED',
      entityType: 'admin',
      entityId: req.params.id,
      summary: `Removed admin user "${target.username}"`,
      ip: getClientIp(req),
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Delete admin error:', err);
    res.status(500).json({ error: 'Failed to delete admin user' });
  }
});

router.get('/audit-logs', requireAuth, requireSuperadmin, async (req, res) => {
  const limit = Math.min(200, Math.max(10, Number(req.query.limit || 50)));
  const logs = await db.auditLogs.findAsync({}).sort({ createdAt: -1 }).limit(limit);
  res.json({ logs });
});

router.post('/revoke-other-sessions', requireAuth, requireSuperadmin, async (req, res) => {
  const currentHash = req.cookies?.refresh_token ? sha256(req.cookies.refresh_token) : null;
  const query = currentHash
    ? { adminId: req.admin.id, revokedAt: null, tokenHash: { $ne: currentHash } }
    : { adminId: req.admin.id, revokedAt: null };

  const count = await db.refreshTokens.updateAsync(
    query,
    { $set: { revokedAt: new Date().toISOString() } },
    { multi: true }
  );

  await recordAuditLog({
    adminId: req.admin.id,
    adminUsername: req.admin.username,
    action: 'SESSIONS_REVOKED',
    entityType: 'auth',
    summary: `Revoked ${count} other active session(s)`,
    ip: getClientIp(req),
  });

  res.json({ ok: true, revokedCount: count });
});

module.exports = router;
