const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config();

const DATA_DIR = process.env.PICNIC_DATA_DIR
  ? path.resolve(process.env.PICNIC_DATA_DIR)
  : path.resolve(__dirname, '../../data');
const SECRETS_FILE = path.join(DATA_DIR, '.secrets.json');

function ensureSecrets() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  let persisted = {};
  if (fs.existsSync(SECRETS_FILE)) {
    try {
      persisted = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8'));
    } catch {
      persisted = {};
    }
  }

  let changed = false;
  if (!persisted.jwtAccessSecret) {
    persisted.jwtAccessSecret = crypto.randomBytes(48).toString('hex');
    changed = true;
  }
  if (!persisted.jwtRefreshSecret) {
    persisted.jwtRefreshSecret = crypto.randomBytes(48).toString('hex');
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(SECRETS_FILE, JSON.stringify(persisted, null, 2), { mode: 0o600 });
  }
  return persisted;
}

const generatedSecrets = ensureSecrets();

module.exports = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: Number(process.env.PORT || 5000),
  CORS_ORIGINS: (process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET || generatedSecrets.jwtAccessSecret,
  JWT_REFRESH_SECRET: process.env.JWT_REFRESH_SECRET || generatedSecrets.jwtRefreshSecret,
  ACCESS_TOKEN_TTL: process.env.ACCESS_TOKEN_TTL || '15m',
  REFRESH_TOKEN_TTL_DAYS: Number(process.env.REFRESH_TOKEN_TTL_DAYS || 7),
  DATA_DIR,
  MONGO_URI: process.env.MONGO_URI || process.env.MONGODB_URI || '',
  MONGO_DB_NAME: process.env.MONGO_DB_NAME || 'picnic',
  COOKIE_SECURE: process.env.NODE_ENV === 'production' || process.env.COOKIE_SAMESITE === 'none',
  COOKIE_SAMESITE: process.env.COOKIE_SAMESITE || 'strict',
};
