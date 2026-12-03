const path = require('path');
const Datastore = require('@seald-io/nedb');
const { DATA_DIR } = require('../config/env');

function createCollection(filename) {
  return new Datastore({
    filename: path.join(DATA_DIR, filename),
    autoload: true,
    timestampData: false,
  });
}

const db = {
  admins: createCollection('admins.db'),
  refreshTokens: createCollection('refresh_tokens.db'),
  members: createCollection('members.db'),
  expenses: createCollection('expenses.db'),
  settings: createCollection('settings.db'),
  auditLogs: createCollection('audit_logs.db'),
};

async function initDatabase() {
  await db.admins.ensureIndexAsync({ fieldName: 'username', unique: true });
  await db.refreshTokens.ensureIndexAsync({ fieldName: 'tokenHash', unique: true });
  await db.refreshTokens.ensureIndexAsync({ fieldName: 'adminId' });
  await db.members.ensureIndexAsync({ fieldName: 'memberNumber' });
  await db.expenses.ensureIndexAsync({ fieldName: 'category' });
  await db.auditLogs.ensureIndexAsync({ fieldName: 'createdAt' });

  // Enable periodic compaction so append-only NoSQL data files stay compact
  Object.values(db).forEach((collection) => {
    collection.setAutocompactionInterval(60000);
  });
}

async function recordAuditLog({ adminId = null, adminUsername = 'system', action, entityType, entityId = null, summary, ip = '' }) {
  try {
    await db.auditLogs.insertAsync({
      adminId,
      adminUsername,
      action,
      entityType,
      entityId,
      summary,
      ip,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Audit log insert error:', err.message);
  }
}

module.exports = {
  db,
  initDatabase,
  recordAuditLog,
};
