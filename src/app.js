const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { CORS_ORIGINS } = require('./config/env');
const { getDatabaseMode } = require('./db');
const { sanitizeNoSqlInput, requireCsrf } = require('./middleware/security');
const { apiLimiter } = require('./middleware/rateLimit');

const authRoutes = require('./routes/auth');
const memberRoutes = require('./routes/members');
const expenseRoutes = require('./routes/expenses');
const dashboardRoutes = require('./routes/dashboard');

function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", ...CORS_ORIGINS],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || CORS_ORIGINS.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS policy'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '256kb' }));
  app.use(sanitizeNoSqlInput);
  app.use('/api', apiLimiter);
  app.use('/api', requireCsrf);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'picnic-backend',
      database: getDatabaseMode(),
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/members', memberRoutes);
  app.use('/api/expenses', expenseRoutes);
  app.use('/api/dashboard', dashboardRoutes);

  app.use((err, _req, res, _next) => {
    if (err.message && err.message.includes('CORS')) {
      return res.status(403).json({ error: 'Cross-origin request blocked' });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON payload' });
    }
    console.error('Unhandled API error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
