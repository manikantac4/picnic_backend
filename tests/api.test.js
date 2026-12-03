const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Point DATA_DIR via temp env before loading modules? env.js uses DATA_DIR relative to __dirname,
// so let's verify against a clean copy or clean test database cleanup, or better: let's support PICNIC_DATA_DIR in env.js!
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'picnic-test-'));
process.env.PICNIC_DATA_DIR = tmpDir;
process.env.NODE_ENV = 'test';

const { initDatabase } = require('../src/db');
const { seedDatabase } = require('../src/db/seed');
const { createApp } = require('../src/app');

function extractCookies(res) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const map = {};
  for (const raw of setCookies) {
    const [pair] = raw.split(';');
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      map[pair.slice(0, eqIdx).trim()] = pair.slice(eqIdx + 1).trim();
    }
  }
  return map;
}

function buildCookieHeader(jar) {
  return Object.entries(jar)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

test('Picnic Backend Security, 60 Members, Cash/Card & Expenses Integration', async (t) => {
  await initDatabase();
  await seedDatabase();

  const app = createApp();
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;

  t.after(() => {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const cookieJar = {};

  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);

  // 1. Unauthenticated protected route should return 401
  const unauthRes = await fetch(`${baseUrl}/members`);
  assert.equal(unauthRes.status, 401);

  // 2. CSRF protection blocks POST without x-csrf-token
  const noCsrfRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Picnic@2026!' }),
  });
  assert.equal(noCsrfRes.status, 403);

  // 3. Fetch CSRF token
  const csrfRes = await fetch(`${baseUrl}/auth/csrf`);
  assert.equal(csrfRes.status, 200);
  Object.assign(cookieJar, extractCookies(csrfRes));
  const { csrfToken } = await csrfRes.json();
  assert.ok(csrfToken);

  // 4. Reject NoSQL injection payload
  const sqliRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ username: { $ne: null }, password: { $gt: '' } }),
  });
  assert.equal(sqliRes.status, 400);

  // 5. Valid login succeeds
  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ username: 'admin', password: 'Picnic@2026!' }),
  });
  assert.equal(loginRes.status, 200);
  Object.assign(cookieJar, extractCookies(loginRes));
  assert.ok(cookieJar.access_token);
  assert.ok(cookieJar.refresh_token);

  // 6. Seeded 60 members (50 @ 500 + 10 @ 350 = 28500 expected)
  const membersRes = await fetch(`${baseUrl}/members`, {
    headers: { Cookie: buildCookieHeader(cookieJar) },
  });
  assert.equal(membersRes.status, 200);
  const membersData = await membersRes.json();
  assert.equal(membersData.members.length, 60);
  assert.equal(membersData.studentsCatalog.length, 60);
  assert.equal(membersData.members[0].rollNumber, '238W1A1266');
  assert.equal(membersData.members[0].amountDue, 500);
  assert.equal(membersData.members[0].name, 'AKULA LAKSHMI VENKATA SAHITH');
  assert.equal(membersData.members[1].rollNumber, '238W1A1267');
  assert.equal(membersData.members[1].amountDue, 350);
  assert.equal(membersData.members[59].rollNumber, 'LE 9');
  assert.equal(membersData.memberSummary.totalExpected, 28500);
  assert.equal(membersData.memberSummary.totalReceived, 0);
  assert.equal(membersData.memberSummary.pendingAmount, 28500);

  // 7. Mark Member 1 (500) paid via cash, Member 2 (350) paid via card
  const m1 = membersData.members[0];
  const m2 = membersData.members[1];

  const p1 = await fetch(`${baseUrl}/members/${m1._id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ paid: true, paymentMethod: 'cash' }),
  });
  assert.equal(p1.status, 200);

  const p2 = await fetch(`${baseUrl}/members/${m2._id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ paid: true, paymentMethod: 'card' }),
  });
  assert.equal(p2.status, 200);
  const p2Body = await p2.json();
  assert.equal(p2Body.memberSummary.totalReceived, 850);
  assert.equal(p2Body.memberSummary.cashReceived, 500);
  assert.equal(p2Body.memberSummary.cardReceived, 350);
  assert.equal(p2Body.memberSummary.paidCount, 2);
  assert.equal(p2Body.memberSummary.pendingAmount, 27650);

  // 8. Add expenses in Food, Transport, Things and check Amount Left updates
  const exp1 = await fetch(`${baseUrl}/expenses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      category: 'food',
      title: 'Cold Drinks Advance',
      detail: '2 crates of soda',
      plannedAmount: 300,
      spentAmount: 300,
      paymentMethod: 'cash',
      status: 'spent',
    }),
  });
  assert.equal(exp1.status, 201);

  const exp2 = await fetch(`${baseUrl}/expenses`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      category: 'transport',
      title: 'Bus Advance',
      detail: 'Booking token',
      plannedAmount: 200,
      spentAmount: 200,
      paymentMethod: 'card',
      status: 'spent',
    }),
  });
  assert.equal(exp2.status, 201);
  const exp2Body = await exp2.json();
  assert.equal(exp2Body.expenseSummary.totalSpent, 500);
  assert.equal(exp2Body.expenseSummary.amountLeft, 350);
  assert.equal(exp2Body.expenseSummary.cashLeft, 200);
  assert.equal(exp2Body.expenseSummary.cardLeft, 150);

  // 9. Refresh token rotation
  const refreshRes = await fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: {
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
  });
  assert.equal(refreshRes.status, 200);
  Object.assign(cookieJar, extractCookies(refreshRes));

  // 10. Superadmin creates a regular admin and regular admin cannot access settings/password/users
  const createAdminRes = await fetch(`${baseUrl}/auth/admins`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(cookieJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      username: 'helper1',
      displayName: 'Helper Admin',
      password: 'Helper@2026!',
      role: 'admin',
    }),
  });
  assert.equal(createAdminRes.status, 201);

  const helperJar = { csrf_token: cookieJar.csrf_token };
  const helperLogin = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(helperJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ username: 'helper1', password: 'Helper@2026!' }),
  });
  assert.equal(helperLogin.status, 200);
  Object.assign(helperJar, extractCookies(helperLogin));

  const forbiddenSettings = await fetch(`${baseUrl}/dashboard/settings`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(helperJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ perPersonFee: 600 }),
  });
  assert.equal(forbiddenSettings.status, 403);

  const forbiddenPwd = await fetch(`${baseUrl}/auth/change-password`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: buildCookieHeader(helperJar),
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ currentPassword: 'Helper@2026!', newPassword: 'Helper2@2026!' }),
  });
  assert.equal(forbiddenPwd.status, 403);

  const helperMembers = await fetch(`${baseUrl}/members`, {
    headers: { Cookie: buildCookieHeader(helperJar) },
  });
  assert.equal(helperMembers.status, 200);
});
