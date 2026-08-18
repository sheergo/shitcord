# Shitcord Accounts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the shared room password with invite-only permanent accounts (nickname + password), plus a minimal admin panel for generating invites and deleting users.

**Architecture:** SQLite (better-sqlite3) stores users and unused invite codes only; argon2id hashes passwords; per-user JWTs (signed with a new `JWT_SECRET`) replace the shared-password JWT everywhere; admin endpoints sit in the same express app behind a Bearer admin token from `ADMIN_PASSWORD`. Client gains login/register modes on the join screen and a new AdminPanel component.

**Tech Stack:** Node 20 (alpine Docker), express, ws, jsonwebtoken, better-sqlite3, argon2, jest + supertest (already devDeps), Vite + React + Tailwind v3 client.

**Spec:** `docs/superpowers/specs/2026-08-18-shitcord-accounts-design.md`

## Global Constraints

- Env vars (required at runtime): `JWT_SECRET`, `ADMIN_PASSWORD`; optional: `DB_PATH` (default `server/data.sqlite`), `APP_ORIGIN` (default `https://${req.get('host')}`), `PORT` (default 3001). `LIVEKIT_SHARED_PASSWORD` is removed everywhere.
- Password: min 8 chars. Nickname: trimmed, 1–24 chars, unique.
- Invite codes: 12-char base64url (`crypto.randomBytes(9).toString('base64url')`), single-use — row deleted on successful registration.
- Rate limits: login/register 5 attempts / 5 min / IP; admin login 5 / 15 min / IP.
- Tokens: user JWT `{ uid, nickname, room: 'lobby' }`, 24h; admin JWT `{ role: 'admin' }`, 15m; both signed with `JWT_SECRET`.
- Password hashing: argon2id (argon2 package defaults).
- Server tests: jest + supertest, following `server/index.test.js` style (set env before `require('./index.js')`). DB in tests: `process.env.DB_PATH = ':memory:'`.
- Client: no new deps; neo-brutalist styling (border-4/shadow-brut, uppercase bold labels) as in existing components.
- `MAX_PARTICIPANTS = 5` and the WS relay behavior stay unchanged.

---

### Task 1: SQLite db module

**Files:**
- Create: `server/db.js`
- Test: `server/db.test.js`
- Modify: `server/package.json` (add `better-sqlite3` dep)

**Interfaces:**
- Produces (used by Tasks 2–4):
  - `openDb(dbPath)` → better-sqlite3 Database with tables created
  - `createUser(db, { nickname, passwordHash })` → `{ id }` (throws on duplicate nickname)
  - `findUserByNickname(db, nickname)` → `{ id, nickname, password_hash, created_at } | null`
  - `findUserById(db, id)` → same shape | null
  - `deleteUser(db, id)` → `{ nickname } | null` (returns deleted user's nickname, or null if id unknown)
  - `listUsers(db)` → `[{ id, nickname, created_at }]`
  - `createInvite(db, code)` → void
  - `consumeInvite(db, code)` → boolean (true if the code existed and was deleted)
  - `listInvites(db)` → `[{ code, created_at }]`
  - `revokeInvite(db, code)` → boolean

- [ ] **Step 1: Install dependency**

Run: `npm install better-sqlite3 --save` in `server/`

- [ ] **Step 2: Write the failing test**

```js
// server/db.test.js
const { openDb } = require('./db');

function freshDb() {
  return openDb(':memory:');
}

describe('db users', () => {
  it('creates and finds a user', () => {
    const db = freshDb();
    const { id } = createUserFor(db);
    expect(findUserById(db, id).nickname).toBe('alice');
    expect(findUserByNickname(db, 'alice').id).toBe(id);
    expect(findUserByNickname(db, 'nobody')).toBeNull();
  });

  it('rejects duplicate nicknames', () => {
    const db = freshDb();
    createUserFor(db);
    expect(() => createUserFor(db)).toThrow(/UNIQUE/);
  });

  it('deletes a user and returns its nickname', () => {
    const db = freshDb();
    const { id } = createUserFor(db);
    expect(deleteUser(db, id)).toEqual({ nickname: 'alice' });
    expect(findUserById(db, id)).toBeNull();
    expect(deleteUser(db, 999)).toBeNull();
  });

  it('lists users', () => {
    const db = freshDb();
    createUserFor(db);
    expect(listUsers(db).map((u) => u.nickname)).toEqual(['alice']);
  });
});

describe('db invites', () => {
  it('consumes a code exactly once', () => {
    const db = freshDb();
    createInvite(db, 'abc');
    expect(consumeInvite(db, 'abc')).toBe(true);
    expect(consumeInvite(db, 'abc')).toBe(false);
  });

  it('lists and revokes invites', () => {
    const db = freshDb();
    createInvite(db, 'abc');
    createInvite(db, 'def');
    expect(listInvites(db).map((i) => i.code).sort()).toEqual(['abc', 'def']);
    expect(revokeInvite(db, 'abc')).toBe(true);
    expect(listInvites(db).map((i) => i.code)).toEqual(['def']);
  });
});

function createUserFor(db) {
  const { createUser } = require('./db');
  return createUser(db, { nickname: 'alice', passwordHash: 'x' });
}
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx jest db.test.js`
Expected: FAIL — `Cannot find module './db'`

- [ ] **Step 4: Write minimal implementation**

```js
// server/db.js
const Database = require('better-sqlite3');

function openDb(dbPath) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      nickname      TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS invite_codes (
      code       TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}

function createUser(db, { nickname, passwordHash }) {
  const res = db
    .prepare('INSERT INTO users (nickname, password_hash) VALUES (?, ?)')
    .run(nickname, passwordHash);
  return { id: res.lastInsertRowid };
}

const userRow = (db) => (row) =>
  row && { id: row.id, nickname: row.nickname, password_hash: row.password_hash, created_at: row.created_at };

function findUserByNickname(db, nickname) {
  return userRow(db)(db.prepare('SELECT * FROM users WHERE nickname = ?').get(nickname));
}

function findUserById(db, id) {
  return userRow(db)(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
}

function deleteUser(db, id) {
  const user = findUserById(db, id);
  if (!user) return null;
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return { nickname: user.nickname };
}

function listUsers(db) {
  return db.prepare('SELECT id, nickname, created_at FROM users ORDER BY nickname').all();
}

function createInvite(db, code) {
  db.prepare('INSERT INTO invite_codes (code) VALUES (?)').run(code);
}

function consumeInvite(db, code) {
  return db.prepare('DELETE FROM invite_codes WHERE code = ?').run(code).changes > 0;
}

function listInvites(db) {
  return db.prepare('SELECT code, created_at FROM invite_codes ORDER BY created_at').all();
}

function revokeInvite(db, code) {
  return db.prepare('DELETE FROM invite_codes WHERE code = ?').run(code).changes > 0;
}

module.exports = {
  openDb, createUser, findUserByNickname, findUserById, deleteUser,
  listUsers, createInvite, consumeInvite, listInvites, revokeInvite,
};
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx jest db.test.js`
Expected: PASS (7 tests)

- [ ] **Step 6: Commit**

```bash
git add server/db.js server/db.test.js server/package.json server/package-lock.json
git commit -m "feat: sqlite users + invite codes module"
```

---

### Task 2: Auth module (argon2, JWTs, rate limiter)

**Files:**
- Create: `server/auth.js`
- Test: `server/auth.test.js`
- Modify: `server/package.json` (add `argon2` dep)

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces (used by Tasks 3–4):
  - `hashPassword(password)` → Promise<string>
  - `verifyPassword(hash, password)` → Promise<boolean>
  - `signUserToken({ uid, nickname })` → string
  - `signAdminToken()` → string
  - `verifyToken(token)` → payload object | null
  - `createRateLimiter(max, windowMs)` → `{ check(key) → { ok, retryAfterMs } }`

- [ ] **Step 1: Install dependency**

Run: `npm install argon2 --save` in `server/`

- [ ] **Step 2: Write the failing test**

```js
// server/auth.test.js
process.env.JWT_SECRET = 'test-secret';
const {
  hashPassword, verifyPassword, signUserToken,
  signAdminToken, verifyToken, createRateLimiter,
} = require('./auth');

describe('passwords', () => {
  it('hashes and verifies with argon2id', async () => {
    const hash = await hashPassword('hunter22');
    expect(hash).not.toContain('hunter22');
    expect(await verifyPassword(hash, 'hunter22')).toBe(true);
    expect(await verifyPassword(hash, 'wrong')).toBe(false);
  });
});

describe('tokens', () => {
  it('round-trips a user token', () => {
    const token = signUserToken({ uid: 7, nickname: 'alice' });
    const payload = verifyToken(token);
    expect(payload.uid).toBe(7);
    expect(payload.nickname).toBe('alice');
  });

  it('round-trips an admin token and rejects bad tokens', () => {
    expect(verifyToken(signAdminToken()).role).toBe('admin');
    expect(verifyToken('garbage.token.here')).toBeNull();
  });
});

describe('rate limiter', () => {
  it('allows max requests then blocks until the window resets', () => {
    const limiter = createRateLimiter(2, 60_000);
    expect(limiter.check('ip1').ok).toBe(true);
    expect(limiter.check('ip1').ok).toBe(true);
    const third = limiter.check('ip1');
    expect(third.ok).toBe(false);
    expect(third.retryAfterMs).toBeGreaterThan(0);
    expect(limiter.check('ip2').ok).toBe(true); // other keys unaffected
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx jest auth.test.js`
Expected: FAIL — `Cannot find module './auth'`

- [ ] **Step 4: Write minimal implementation**

```js
// server/auth.js
const argon2 = require('argon2');
const jwt = require('jsonwebtoken');

const SECRET = () => process.env.JWT_SECRET;
if (!SECRET()) throw new Error('JWT_SECRET env var is required');

async function hashPassword(password) {
  return argon2.hash(password); // argon2id by default
}

async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

function signUserToken({ uid, nickname }) {
  return jwt.sign({ uid, nickname, room: 'lobby' }, SECRET(), { expiresIn: '24h' });
}

function signAdminToken() {
  return jwt.sign({ role: 'admin' }, SECRET(), { expiresIn: '15m' });
}

function verifyToken(token) {
  try {
    return jwt.verify(token, SECRET());
  } catch {
    return null;
  }
}

function createRateLimiter(max, windowMs) {
  const hits = new Map(); // key -> { count, resetAt }
  return {
    check(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || now >= entry.resetAt) {
        hits.set(key, { count: 1, resetAt: now + windowMs });
        return { ok: true, retryAfterMs: 0 };
      }
      if (entry.count < max) {
        entry.count += 1;
        return { ok: true, retryAfterMs: 0 };
      }
      return { ok: false, retryAfterMs: entry.resetAt - now };
    },
  };
}

module.exports = {
  hashPassword, verifyPassword, signUserToken,
  signAdminToken, verifyToken, createRateLimiter,
};
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx jest auth.test.js`
Expected: PASS (4 tests)

- [ ] **Step 6: Commit**

```bash
git add server/auth.js server/auth.test.js server/package.json server/package-lock.json
git commit -m "feat: argon2 + JWT auth module with rate limiter"
```

---

### Task 3: Server routes — register, login, admin API, WS token verification

**Files:**
- Modify: `server/index.js` (replace `/api/join`, add register/login/admin routes, update WS `join` case)
- Test: `server/index.test.js` (rewrite), add `server/routes.test.js`

**Interfaces:**
- Consumes: Task 1 (`openDb`, user + invite functions), Task 2 (all exports).
- Produces (consumed by Task 4, the client):
  - `POST /api/register` `{ code, nickname, password }` → 200 `{ token }` | 400 `{ error }` | 401 `{ error: 'invalid invite code' }` | 409 `{ error: 'nickname taken' }` | 429 `{ error, retryAfterMs }`
  - `POST /api/login` `{ nickname, password }` → 200 `{ token }` | 401 `{ error: 'wrong nickname or password' }` | 429
  - `POST /api/admin/login` `{ password }` → 200 `{ token }` | 401 `{ error: 'wrong admin password' }` | 429
  - `GET /api/admin/invites` (Bearer admin) → `{ invites: [{ code, created_at }] }`
  - `POST /api/admin/invites` → `{ code, link }` (link = `APP_ORIGIN || https://host/?invite=CODE`)
  - `DELETE /api/admin/invites/:code` → 200 `{ ok: true }`
  - `GET /api/admin/users` → `{ users: [{ id, nickname, created_at }] }`
  - `DELETE /api/admin/users/:id` → 200 `{ ok: true, nickname }` — also closes that user's live WS connections
  - All admin routes return 401 without a valid Bearer admin token.
- WS: `join` verifies the token with `JWT_SECRET`, rejects tokens whose `uid` no longer exists in `users`.

- [ ] **Step 1: Write the failing tests**

```js
// server/routes.test.js
process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_PASSWORD = 'adminpass';
process.env.DB_PATH = ':memory:';
process.env.RATE_LIMIT_MAX = '1000'; // the suite hits the API many times from one IP

const request = require('supertest');
const { createInvite } = require('./db');

const app = require('./index.js'); // sets app._db at require time

let inviteCounter = 0;
function newInvite() {
  const code = `invite-${++inviteCounter}`;
  createInvite(app._db, code);
  return code;
}

async function registerAndLogin(overrides = {}) {
  const nickname = overrides.nickname || 'alice';
  const res = await request(app)
    .post('/api/register')
    .send({ code: newInvite(), nickname, password: 'hunter22' })
    .expect(200);
  return { token: res.body.token, nickname };
}

describe('POST /api/register', () => {
  it('registers with a valid code and returns a token', async () => {
    const { token } = await registerAndLogin();
    expect(token.split('.').length).toBe(3);
  });

  it('rejects a reused code', async () => {
    const code = newInvite();
    await request(app)
      .post('/api/register')
      .send({ code, nickname: 'alice', password: 'hunter22' })
      .expect(200);
    const res = await request(app)
      .post('/api/register')
      .send({ code, nickname: 'bob', password: 'hunter22' })
      .expect(401);
    expect(res.body.error).toMatch(/invite/);
  });

  it('rejects a taken nickname', async () => {
    await registerAndLogin();
    const res = await request(app)
      .post('/api/register')
      .send({ code: newInvite(), nickname: 'alice', password: 'hunter22' })
      .expect(409);
    expect(res.body.error).toMatch(/nickname taken/);
  });

  it('rejects short passwords', async () => {
    const res = await request(app)
      .post('/api/register')
      .send({ code: newInvite(), nickname: 'carol', password: 'short' })
      .expect(400);
    expect(res.body.error).toMatch(/8/);
  });
});

describe('POST /api/login', () => {
  it('logs in with correct credentials', async () => {
    await registerAndLogin();
    const res = await request(app)
      .post('/api/login')
      .send({ nickname: 'alice', password: 'hunter22' })
      .expect(200);
    expect(res.body.token.split('.').length).toBe(3);
  });

  it('rejects wrong password', async () => {
    await registerAndLogin();
    const res = await request(app)
      .post('/api/login')
      .send({ nickname: 'alice', password: 'wrongpass' })
      .expect(401);
    expect(res.body.error).toMatch(/wrong nickname or password/);
  });
});

describe('admin API', () => {
  async function adminToken() {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ password: 'adminpass' })
      .expect(200);
    return res.body.token;
  }

  it('rejects wrong admin password', async () => {
    await request(app).post('/api/admin/login').send({ password: 'nope' }).expect(401);
  });

  it('creates, lists, and revokes invites', async () => {
    const token = await adminToken();
    const created = await request(app)
      .post('/api/admin/invites')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(created.body.code).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(created.body.link).toContain(created.body.code);

    const list = await request(app)
      .get('/api/admin/invites')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(list.body.invites.some((i) => i.code === created.body.code)).toBe(true);

    await request(app)
      .delete(`/api/admin/invites/${created.body.code}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('lists and deletes users', async () => {
    const token = await adminToken();
    const { nickname } = await registerAndLogin({ nickname: 'deleteme' });

    const list = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const user = list.body.users.find((u) => u.nickname === nickname);
    expect(user).toBeDefined();

    const del = await request(app)
      .delete(`/api/admin/users/${user.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(del.body.nickname).toBe(nickname);
  });

  it('rejects admin routes without a token', async () => {
    await request(app).get('/api/admin/users').expect(401);
  });
});
```

**Rewrite `server/index.test.js`** — the old `/api/join` tests must go. Replace the file with:

```js
// server/index.test.js
process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_PASSWORD = 'adminpass';
process.env.DB_PATH = ':memory:';

const request = require('supertest');

let app;
beforeAll(() => {
  app = require('./index.js');
});

describe('GET /api/health', () => {
  it('returns ok', async () => {
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body.status).toBe('ok');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx jest index.test.js routes.test.js`
Expected: FAIL — `app._db` is undefined; register routes 404.

- [ ] **Step 3: Implement — replace the top of `server/index.js`**

Replace lines 1–36 (imports through `/api/health`) with:

```js
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { WebSocketServer } = require('ws');
const {
  openDb, createUser, findUserByNickname, findUserById, deleteUser, listUsers,
  createInvite, consumeInvite, listInvites, revokeInvite,
} = require('./db');
const {
  hashPassword, verifyPassword, signUserToken, signAdminToken,
  verifyToken, createRateLimiter,
} = require('./auth');

const app = express();
app.use(express.json());

const db = openDb(process.env.DB_PATH || path.join(__dirname, 'data.sqlite'));
app._db = db; // exposed for tests

// RATE_LIMIT_MAX is an escape hatch so the test suite (one IP) can disable limits.
const loginLimiter = createRateLimiter(Number(process.env.RATE_LIMIT_MAX) || 5, 5 * 60_000);
const adminLimiter = createRateLimiter(Number(process.env.RATE_LIMIT_MAX) || 5, 15 * 60_000);

function limiterGuard(limiter, key, res) {
  const { ok, retryAfterMs } = limiter.check(key);
  if (!ok) {
    res.status(429).json({ error: 'too many attempts — wait a few minutes or ask the admin for help', retryAfterMs });
    return true; // blocked
  }
  return false;
}

function validNickname(nickname) {
  const trimmed = typeof nickname === 'string' ? nickname.trim() : '';
  return trimmed.length >= 1 && trimmed.length <= 24 ? trimmed : null;
}

// POST /api/register — one-time invite code → account + login token
app.post('/api/register', async (req, res) => {
  const { code, nickname, password } = req.body || {};

  if (typeof code !== 'string' || !code) {
    return res.status(400).json({ error: 'invite code is required' });
  }
  const nick = validNickname(nickname);
  if (!nick) return res.status(400).json({ error: 'nickname must be 1-24 characters' });
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'password must be at least 8 characters' });
  }
  if (limiterGuard(loginLimiter, req.ip, res)) return;

  if (!consumeInvite(db, code)) {
    return res.status(401).json({ error: 'invalid invite code' });
  }
  if (findUserByNickname(db, nick)) {
    return res.status(409).json({ error: 'nickname taken' });
  }

  const passwordHash = await hashPassword(password);
  const { id } = createUser(db, { nickname: nick, passwordHash });
  res.json({ token: signUserToken({ uid: id, nickname: nick }) });
});

// POST /api/login — nickname + password → token
app.post('/api/login', async (req, res) => {
  const { nickname, password } = req.body || {};
  const nick = validNickname(nickname);
  if (!nick || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'nickname and password are required' });
  }
  if (limiterGuard(loginLimiter, req.ip, res)) return;

  const user = findUserByNickname(db, nick);
  const ok = user && (await verifyPassword(user.password_hash, password));
  if (!ok) {
    return res.status(401).json({ error: 'wrong nickname or password' });
  }
  res.json({ token: signUserToken({ uid: user.id, nickname: user.nickname }) });
});

// ---- Admin ----
function requireAdmin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  if (!payload || payload.role !== 'admin') {
    return res.status(401).json({ error: 'admin auth required' });
  }
  req.admin = payload;
  next();
}

app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'password is required' });
  }
  if (limiterGuard(adminLimiter, req.ip, res)) return;
  if (password !== process.env.ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'wrong admin password' });
  }
  res.json({ token: signAdminToken() });
});

app.get('/api/admin/invites', requireAdmin, (_req, res) => {
  res.json({ invites: listInvites(db) });
});

app.post('/api/admin/invites', requireAdmin, (req, res) => {
  const code = crypto.randomBytes(9).toString('base64url');
  createInvite(db, code);
  const origin = process.env.APP_ORIGIN || `https://${req.get('host')}`;
  res.json({ code, link: `${origin}/?invite=${code}` });
});

app.delete('/api/admin/invites/:code', requireAdmin, (req, res) => {
  revokeInvite(db, req.params.code);
  res.json({ ok: true });
});

app.get('/api/admin/users', requireAdmin, (_req, res) => {
  res.json({ users: listUsers(db) });
});

// Delete a user; also kick their live connections (the "forgot password" flow).
app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const deleted = deleteUser(db, Number(req.params.id));
  if (!deleted) return res.status(404).json({ error: 'user not found' });
  for (const [ws, p] of participants) {
    if (p.nickname === deleted.nickname && ws.readyState === 1) {
      ws.close();
    }
  }
  res.json({ ok: true, nickname: deleted.nickname });
});

// GET /api/health — Docker healthcheck
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});
```

- [ ] **Step 4: Implement — update the WS `join` case**

In `server/index.js`, replace the `jwt.verify(msg.token, SHARED_PASSWORD)` try/catch block inside the `'join'` case (the whole block that sets `nickname`) with:

```js
          try {
            const payload = verifyToken(msg.token);
            if (!payload || !payload.uid || !findUserById(db, payload.uid)) {
              throw new Error('invalid or deleted user');
            }
            nickname = payload.nickname;
          } catch {
            ws.send(JSON.stringify({ type: 'error', message: 'invalid token' }));
            ws.close();
            return;
          }
```

Then delete these lines elsewhere in the file (every reference must go — grep for `SHARED_PASSWORD` and `jwt.verify` at the end to confirm):

- `const jwt = require('jsonwebtoken');`
- `const SHARED_PASSWORD = process.env.LIVEKIT_SHARED_PASSWORD;`
- any other `SHARED_PASSWORD` usage

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx jest`
Expected: PASS — db, auth, routes, index suites all green; old join tests gone.

- [ ] **Step 6: Commit**

```bash
git add server/index.js server/index.test.js server/routes.test.js
git commit -m "feat: invite registration, login, admin API, per-user WS auth"
```

---

### Task 4: Client — login/register join screen + AdminPanel

**Files:**
- Modify: `client/src/JoinForm.jsx` (login/register modes, ADMIN link, remove room-password field)
- Create: `client/src/components/AdminPanel.jsx`
- Modify: `client/src/App.jsx` (admin view state)

**Interfaces:**
- Consumes: Task 3 endpoints (exact paths/response shapes above).
- Produces: `JoinForm` gets new prop `onAdmin={() => void}`; `App` renders `<AdminPanel onBack={...} />` when admin view is active.

- [ ] **Step 1: Rewrite `client/src/JoinForm.jsx`**

Replace the file with:

```jsx
import { useState } from 'react';

function getStoredNickname() {
  return localStorage.getItem('voxroom_nickname') || '';
}

export default function JoinForm({ onJoin, onAdmin }) {
  const invite = new URLSearchParams(window.location.search).get('invite') || '';
  const isRegister = invite.length > 0;

  const [nickname, setNickname] = useState(getStoredNickname);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (isRegister && password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      const body = isRegister
        ? { code: invite, nickname: nickname.trim() || 'Anonymous', password }
        : { nickname: nickname.trim() || 'Anonymous', password };
      const res = await fetch(isRegister ? '/api/register' : '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Connection failed');
        return;
      }
      localStorage.setItem('voxroom_nickname', nickname.trim() || 'Anonymous');
      onJoin(data.token);
    } catch {
      setError('Connection failed — is the server running?');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex items-center justify-center h-full bg-ink p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm bg-ink2 border-4 border-line shadow-brut p-8 space-y-6"
      >
        <div className="text-center space-y-2">
          <h1 className="font-display text-4xl text-paper">💩 SHITCORD</h1>
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-paper/50">
            {isRegister ? 'Create account' : 'Voice chat'}
          </p>
        </div>

        {isRegister && (
          <div className="bg-ink border-2 border-blaze px-3 py-2 text-xs font-bold uppercase tracking-wider text-blaze">
            Invite code: {invite}
          </div>
        )}

        <div>
          <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="nickname">
            Nickname
          </label>
          <input
            id="nickname"
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            onBlur={(e) => setNickname(e.target.value.trim())}
            className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
            placeholder="How others see you"
            autoComplete="off"
          />
        </div>

        <div>
          <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
            placeholder={isRegister ? 'At least 8 characters' : 'Your password'}
          />
        </div>

        {isRegister && (
          <div>
            <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="confirm">
              Confirm password
            </label>
            <input
              id="confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
              placeholder="Same again"
            />
          </div>
        )}

        {error && (
          <p className="text-danger text-sm font-bold text-center bg-danger/10 border-2 border-danger py-2 px-3">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full py-3 bg-electric text-paper font-bold uppercase tracking-wider text-base border-4 border-line shadow-brut hover:brightness-110 disabled:opacity-50 active:translate-x-2 active:translate-y-2 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2"
        >
          {loading ? 'Working...' : isRegister ? 'Create account & join' : 'Join room'}
        </button>

        {onAdmin && (
          <button
            type="button"
            onClick={onAdmin}
            className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] text-paper/30 hover:text-blaze transition-colors"
          >
            Admin
          </button>
        )}
      </form>
    </div>
  );
}
```

- [ ] **Step 2: Create `client/src/components/AdminPanel.jsx`**

```jsx
import { useState, useCallback } from 'react';

export default function AdminPanel({ onBack }) {
  const [adminToken, setAdminToken] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [invites, setInvites] = useState([]);
  const [users, setUsers] = useState([]);
  const [lastLink, setLastLink] = useState('');
  const [lastCode, setLastCode] = useState('');
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);

  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };

  const refresh = useCallback(async () => {
    try {
      const [invRes, usrRes] = await Promise.all([
        fetch('/api/admin/invites', { headers }),
        fetch('/api/admin/users', { headers }),
      ]);
      if (invRes.status === 401 || usrRes.status === 401) {
        setAdminToken('');
        return;
      }
      setInvites((await invRes.json()).invites || []);
      setUsers((await usrRes.json()).users || []);
    } catch {
      setError('Connection failed');
    }
  }, [adminToken]);

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Login failed');
        return;
      }
      setAdminToken(data.token);
      setPassword('');
    } catch {
      setError('Connection failed');
    } finally {
      setBusy(false);
    }
  };

  const handleNewInvite = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/invites', { method: 'POST', headers });
      const data = await res.json();
      setLastLink(data.link);
      setLastCode(data.code);
      await refresh();
    } catch {
      setError('Connection failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (code) => {
    await fetch(`/api/admin/invites/${code}`, { method: 'DELETE', headers });
    await refresh();
  };

  const handleDeleteUser = async (user) => {
    if (!window.confirm(`Delete ${user.nickname}? They'll need a fresh invite to rejoin.`)) return;
    await fetch(`/api/admin/users/${user.id}`, { method: 'DELETE', headers });
    await refresh();
  };

  const copy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  // Admin login screen
  if (!adminToken) {
    return (
      <div className="flex items-center justify-center h-full bg-ink p-4">
        <form onSubmit={handleLogin} className="w-full max-w-sm bg-ink2 border-4 border-line shadow-brut p-8 space-y-6">
          <div className="text-center">
            <h1 className="font-display text-2xl text-paper">ADMIN</h1>
          </div>
          <div>
            <label className="block text-sm font-bold uppercase tracking-wider text-paper/60 mb-2" htmlFor="adminpw">
              Admin password
            </label>
            <input
              id="adminpw"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-3 bg-ink border-2 border-line focus:border-blaze focus:outline-none text-paper text-base"
              autoComplete="off"
            />
          </div>
          {error && (
            <p className="text-danger text-sm font-bold text-center bg-danger/10 border-2 border-danger py-2 px-3">{error}</p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 bg-electric text-paper font-bold uppercase tracking-wider text-base border-4 border-line shadow-brut active:translate-x-2 active:translate-y-2 active:shadow-none transition-all duration-100"
          >
            {busy ? 'Checking...' : 'Enter'}
          </button>
          <button
            type="button"
            onClick={onBack}
            className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] text-paper/30 hover:text-blaze transition-colors"
          >
            Back
          </button>
        </form>
      </div>
    );
  }

  // Dashboard
  return (
    <div className="h-full bg-ink p-4 overflow-y-auto">
      <div className="max-w-xl mx-auto space-y-4">
        <div className="flex items-center justify-between bg-ink2 border-4 border-line shadow-brut p-4">
          <h1 className="font-display text-xl text-paper">ADMIN PANEL</h1>
          <button
            onClick={onBack}
            className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
          >
            ← Back
          </button>
        </div>

        <div className="bg-ink2 border-4 border-line shadow-brut p-4 space-y-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-paper/60">Invites</h2>
          <button
            onClick={handleNewInvite}
            disabled={busy}
            className="w-full py-2.5 bg-electric text-paper font-bold uppercase tracking-wider text-sm border-4 border-line shadow-brut-sm active:translate-x-1 active:translate-y-1 active:shadow-none transition-all duration-100 disabled:opacity-50"
          >
            + New invite
          </button>
          {lastCode && (
            <div className="bg-ink border-2 border-blaze p-3 space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-blaze">Fresh invite</p>
              <p className="text-paper text-sm font-mono break-all">{lastLink}</p>
              <div className="flex gap-2">
                <button onClick={() => copy(lastLink, 'link')} className="flex-1 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink2 border-2 border-line text-paper/80 active:translate-x-0.5 active:translate-y-0.5 transition-all duration-100">
                  {copied === 'link' ? 'Copied!' : 'Copy link'}
                </button>
                <button onClick={() => copy(lastCode, 'code')} className="flex-1 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink2 border-2 border-line text-paper/80 active:translate-x-0.5 active:translate-y-0.5 transition-all duration-100">
                  {copied === 'code' ? 'Copied!' : 'Copy code'}
                </button>
              </div>
            </div>
          )}
          {invites.length > 0 && (
            <ul className="space-y-1">
              {invites.map((i) => (
                <li key={i.code} className="flex items-center justify-between gap-2 bg-ink border-2 border-line px-3 py-2">
                  <span className="text-sm font-mono text-paper/80">{i.code}</span>
                  <button onClick={() => handleRevoke(i.code)} className="text-[11px] font-bold uppercase tracking-wider text-danger hover:underline">
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-ink2 border-4 border-line shadow-brut p-4 space-y-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-paper/60">Users ({users.length})</h2>
          <ul className="space-y-1">
            {users.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-2 bg-ink border-2 border-line px-3 py-2">
                <span className="text-sm font-bold uppercase tracking-wide text-paper">{u.nickname}</span>
                <button onClick={() => handleDeleteUser(u)} className="text-[11px] font-bold uppercase tracking-wider text-danger hover:underline">
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </div>

        {error && (
          <p className="text-danger text-sm font-bold text-center bg-danger/10 border-2 border-danger py-2 px-3">{error}</p>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Rewrite `client/src/App.jsx`**

Replace the file with:

```jsx
import { useState } from 'react';
import JoinForm from './JoinForm';
import AdminPanel from './components/AdminPanel';
import Room from './Room';

function getStoredToken() {
  const token = localStorage.getItem('voxroom_token');
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    if (payload.exp * 1000 < Date.now()) {
      localStorage.removeItem('voxroom_token');
      return null;
    }
  } catch {
    localStorage.removeItem('voxroom_token');
    return null;
  }
  return token;
}

export default function App() {
  const [token, setToken] = useState(getStoredToken);
  const [showAdmin, setShowAdmin] = useState(false);

  const handleJoin = (newToken) => {
    localStorage.setItem('voxroom_token', newToken);
    setToken(newToken);
  };

  const handleLeave = () => {
    localStorage.removeItem('voxroom_token');
    setToken(null);
  };

  if (showAdmin) {
    return <AdminPanel onBack={() => setShowAdmin(false)} />;
  }

  if (!token) {
    return <JoinForm onJoin={handleJoin} onAdmin={() => setShowAdmin(true)} />;
  }

  return <Room token={token} onLeave={handleLeave} />;
}
```

- [ ] **Step 4: Manual verification with dev servers**

Run backend: `ADMIN_PASSWORD=adminpass JWT_SECRET=devsecret DB_PATH=:memory: PORT=3001 node server/index.js`
Run client: `npm --prefix client run dev -- --port 5173`

Check in the browser:
- `/` shows Login (nickname + password, no room-password field)
- `/?invite=xyz` shows Create account mode with the code banner
- ADMIN link → admin password form → wrong password errors, right password shows panel
- Panel: New invite returns a link; the link registers a real account; the code disappears from the invite list after use; Delete removes the user

- [ ] **Step 5: Commit**

```bash
git add client/src/JoinForm.jsx client/src/components/AdminPanel.jsx client/src/App.jsx
git commit -m "feat: login/register join screen + admin panel"
```

---

### Task 5: Deploy config + end-to-end smoke test

**Files:**
- Modify: `docker-compose.yml` (SQLite data volume)
- Modify: `Dockerfile` (native build deps fallback)
- Create: `.env.example` (document required vars)
- Create: `scripts/e2e-smoke.js` (end-to-end smoke script)

**Interfaces:**
- Consumes: Tasks 3–4.
- Produces: a deployable stack; nothing else consumes this.

- [ ] **Step 1: Add data volume to `docker-compose.yml`**

Add to the `voxroom` service's `volumes:` list:

```yaml
      - ./data:/app/server/data
```

(alongside the existing `./ssl` mount)

- [ ] **Step 2: Add native build deps to `Dockerfile`**

Change the apk line to:

```dockerfile
RUN apk add --no-cache \
    nginx \
    nodejs \
    npm \
    supervisor \
    curl \
    python3 \
    make \
    g++
```

(better-sqlite3/argon2 ship prebuilt binaries, but this guarantees the build succeeds if prebuilds are unavailable)

- [ ] **Step 3: Create `.env.example`**

```bash
# Required
ADMIN_PASSWORD=change-me
JWT_SECRET=long-random-string
# Optional
APP_ORIGIN=https://your.domain
PORT=3001
```

- [ ] **Step 4: Production build check**

Run: `npm --prefix client run build`
Expected: build succeeds, no errors.

- [ ] **Step 5: End-to-end smoke (headless)**

Keep the Task 4 dev stack running (backend on 3001 with `ADMIN_PASSWORD=adminpass JWT_SECRET=devsecret DB_PATH=:memory:`, client dev server on 5173). Note: the smoke script uses `playwright-core` + Chrome at `/usr/bin/google-chrome` (already available in this environment; `npm i -D playwright-core` if run elsewhere).

```js
// scripts/e2e-smoke.js — admin invite → browser register → room → reload persists → admin delete → kicked to login
const { chromium } = require('playwright-core');

const API = 'http://localhost:3001';
const APP = 'http://localhost:5173';

async function main() {
  // 1. Admin login
  const loginRes = await fetch(`${API}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
  });
  const { token: adminToken } = await loginRes.json();
  if (!adminToken) throw new Error(`admin login failed: ${loginRes.status}`);

  // 2. Create invite
  const invRes = await fetch(`${API}/api/admin/invites`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const { code } = await invRes.json();
  if (!code) throw new Error(`invite creation failed: ${invRes.status}`);

  // 3. Register in the browser and land in the room
  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(`${APP}/?invite=${code}`, { waitUntil: 'networkidle' });
  await page.fill('#nickname', 'E2EUser');
  await page.fill('#password', 'hunter22');
  await page.fill('#confirm', 'hunter22');
  await page.click('button[type="submit"]');
  try {
    await page.waitForSelector('text=online', { timeout: 10000 });
  } catch {
    /* fall through; the assertions below report what happened */
  }
  await page.waitForTimeout(2000);
  const inRoom = await page.evaluate(() => document.body.innerText.includes('1 online'));

  // 4. Reload → token persists → straight to the room (no nickname field)
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  const persisted = await page.evaluate(() => !document.querySelector('#nickname'));

  // 5. Admin deletes the user → the call drops → Rejoin → back at login
  const usersRes = await fetch(`${API}/api/admin/users`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const { users } = await usersRes.json();
  const user = users.find((u) => u.nickname === 'E2EUser');
  await fetch(`${API}/api/admin/users/${user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  await page.waitForTimeout(2000);
  const dropped = await page.evaluate(() => document.body.innerText.includes('CALL INTERRUPTED'));
  if (dropped) {
    const rejoin = page.getByText('Rejoin room', { exact: true });
    await rejoin.click();
    await page.waitForTimeout(1000);
  }
  const kicked = await page.evaluate(() => !!document.querySelector('#nickname'));

  console.log(JSON.stringify({ inRoom, persisted, dropped, kicked, pageErrors }, null, 2));
  await browser.close();
  if (!inRoom || !persisted || !kicked || pageErrors.length) process.exit(1);
}

main().catch((e) => { console.error('SMOKE FAIL', e); process.exit(1); });
```

Run: `ADMIN_PASSWORD=adminpass node scripts/e2e-smoke.js`
Expected: `{ "inRoom": true, "persisted": true, "dropped": true, "kicked": true, "pageErrors": [] }` and exit code 0.

- [ ] **Step 6: Commit**

```bash
git add docker-compose.yml Dockerfile .env.example scripts/e2e-smoke.js
git commit -m "chore: sqlite data volume, native build deps, env template, e2e smoke"
```

---

## Self-Review Notes

- Spec coverage: invite-only registration ✓ (Task 3), login ✓, admin generate/revoke/delete ✓, shared password removed ✓ (Task 3 removes `SHARED_PASSWORD`), SQLite users+invites ✓ (Task 1), volatile-chat future-proofing is a non-goal noted in the spec ✓, WS per-user auth ✓, rate limits ✓, admin access UX ✓ (Task 4).
- The spec's "drops WS on next message" is implemented more strongly: admin delete closes live sockets immediately (Task 3 delete route).
- Placeholder scan: none — all steps carry code.
- Type consistency: `openDb`, `signUserToken({ uid, nickname })`, `verifyToken` names match across db.test/auth.test/routes.test/index.js/client call sites. Admin endpoints' response shapes (`{ invites }`, `{ users }`, `{ code, link }`, `{ ok, nickname }`) match AdminPanel usage.
