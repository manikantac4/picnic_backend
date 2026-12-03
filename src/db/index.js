const path = require('path');
const crypto = require('crypto');
const Datastore = require('@seald-io/nedb');
const { MongoClient } = require('mongodb');
const { DATA_DIR, MONGO_URI, MONGO_DB_NAME, NODE_ENV } = require('../config/env');

function createNedbCollection(filename) {
  return new Datastore({
    filename: path.join(DATA_DIR, filename),
    autoload: true,
    timestampData: false,
  });
}

function createMongoCollection(collection) {
  return {
    async findOneAsync(query = {}) {
      return collection.findOne(query);
    },

    findAsync(query = {}) {
      let sortSpec = null;
      let limitCount = null;

      const chain = {
        sort(spec) {
          sortSpec = spec;
          return chain;
        },
        limit(count) {
          limitCount = count;
          return chain;
        },
        then(resolve, reject) {
          let cursor = collection.find(query);
          if (sortSpec) cursor = cursor.sort(sortSpec);
          if (typeof limitCount === 'number') cursor = cursor.limit(limitCount);
          return cursor.toArray().then(resolve, reject);
        },
      };

      return chain;
    },

    async countAsync(query = {}) {
      return collection.countDocuments(query);
    },

    async insertAsync(docOrDocs) {
      if (Array.isArray(docOrDocs)) {
        if (docOrDocs.length === 0) return [];
        const docs = docOrDocs.map((d) => ({
          _id: d._id || crypto.randomUUID(),
          ...d,
        }));
        await collection.insertMany(docs);
        return docs;
      }
      const doc = {
        _id: docOrDocs._id || crypto.randomUUID(),
        ...docOrDocs,
      };
      await collection.insertOne(doc);
      return doc;
    },

    async updateAsync(query, update, options = {}) {
      if (options.multi) {
        const res = await collection.updateMany(query, update);
        return res.modifiedCount;
      }
      const res = await collection.updateOne(query, update);
      return res.modifiedCount;
    },

    async removeAsync(query, options = {}) {
      if (options.multi) {
        const res = await collection.deleteMany(query);
        return res.deletedCount;
      }
      const res = await collection.deleteOne(query);
      return res.deletedCount;
    },

    async ensureIndexAsync({ fieldName, unique = false }) {
      await collection.createIndex({ [fieldName]: 1 }, unique ? { unique: true } : {});
    },
  };
}

const db = {};
let mongoClient = null;
let activeDbMode = 'nedb';

async function initDatabase() {
  const useMongo = Boolean(MONGO_URI) && NODE_ENV !== 'test';

  if (useMongo) {
    mongoClient = new MongoClient(MONGO_URI, {
      serverSelectionTimeoutMS: 12000,
    });
    await mongoClient.connect();
    const database = mongoClient.db(MONGO_DB_NAME);

    db.admins = createMongoCollection(database.collection('admins'));
    db.refreshTokens = createMongoCollection(database.collection('refresh_tokens'));
    db.members = createMongoCollection(database.collection('members'));
    db.expenses = createMongoCollection(database.collection('expenses'));
    db.settings = createMongoCollection(database.collection('settings'));
    db.auditLogs = createMongoCollection(database.collection('audit_logs'));
    activeDbMode = `mongodb:${MONGO_DB_NAME}`;
    console.log(`Connected to MongoDB Atlas database "${MONGO_DB_NAME}"`);
  } else {
    db.admins = createNedbCollection('admins.db');
    db.refreshTokens = createNedbCollection('refresh_tokens.db');
    db.members = createNedbCollection('members.db');
    db.expenses = createNedbCollection('expenses.db');
    db.settings = createNedbCollection('settings.db');
    db.auditLogs = createNedbCollection('audit_logs.db');

    Object.values(db).forEach((collection) => {
      collection.setAutocompactionInterval(60000);
    });
    activeDbMode = 'nedb';
  }

  await db.admins.ensureIndexAsync({ fieldName: 'username', unique: true });
  await db.refreshTokens.ensureIndexAsync({ fieldName: 'tokenHash', unique: true });
  await db.refreshTokens.ensureIndexAsync({ fieldName: 'adminId' });
  await db.members.ensureIndexAsync({ fieldName: 'memberNumber' });
  await db.expenses.ensureIndexAsync({ fieldName: 'category' });
  await db.auditLogs.ensureIndexAsync({ fieldName: 'createdAt' });
}

async function closeDatabase() {
  if (mongoClient) {
    await mongoClient.close();
    mongoClient = null;
  }
}

function getDatabaseMode() {
  return activeDbMode;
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
  closeDatabase,
  getDatabaseMode,
  recordAuditLog,
};
