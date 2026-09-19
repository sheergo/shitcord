# DM Push Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notify a user on their device when a DM arrives and they have no live WebSocket connection.

**Architecture:** Web Push with VAPID via the `web-push` package. The server stores one subscription row per device and, after storing a DM, pushes to the recipient's subscriptions only when `uidToSockets` holds no live socket for them. A push-only service worker on the client shows the notification and deep-links into the conversation on tap.

**Tech Stack:** Node/Express/ws/better-sqlite3 (server), `web-push` (new, server-only), React 18 + Vite 5 (client), jest + supertest (server tests).

**Spec:** `docs/superpowers/specs/2026-09-19-push-notifications-design.md`

## Global Constraints

- **DMs only.** Room chat never pushes. Do not add push to `room-send`.
- **`web-push` is the only new dependency, and it is server-only.** Add no client dependencies.
- **The service worker must not register a `fetch` handler.** Push and notificationclick only.
- **Never call `Notification.requestPermission()` on load.** Only from a tap on the enable control.
- **Push is best-effort.** A DM is stored and delivered via `chat-state` regardless of push outcome. Never let a push failure affect `dm-sent`.
- **Never `await` a push inside the `dm-send` handler.**
- **"Offline" means the user has no live socket at all** — `uidToSockets` is per-user, not per-device.
- Test env vars are set before `require('./index.js')` in the existing suite; follow that pattern.

---

### Task 1: `push_subscriptions` table and helpers

**Files:**
- Modify: `server/db.js`
- Test: `server/db.test.js` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `upsertPushSubscription(db, { uid, endpoint, p256dh, auth })`, `deletePushSubscription(db, endpoint)`, `listPushSubscriptions(db, uid)` → `[{ id, uid, endpoint, p256dh, auth, created_at }]`.

- [ ] **Step 1: Write the failing test**

Create `server/db.test.js`:

```js
const { openDb, createUser, upsertPushSubscription, deletePushSubscription, listPushSubscriptions, deleteUser } = require('./db');

function freshDb() {
  return openDb(':memory:');
}

describe('push_subscriptions', () => {
  it('stores a subscription for a user', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    const subs = listPushSubscriptions(db, id);
    expect(subs).toHaveLength(1);
    expect(subs[0].endpoint).toBe('https://push.example/1');
  });

  it('upserts on a repeated endpoint instead of duplicating', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'old', auth: 'old' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'new', auth: 'new' });
    const subs = listPushSubscriptions(db, id);
    expect(subs).toHaveLength(1);
    expect(subs[0].p256dh).toBe('new');
  });

  it('deletes by endpoint', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    deletePushSubscription(db, 'https://push.example/1');
    expect(listPushSubscriptions(db, id)).toHaveLength(0);
  });

  it('keeps subscriptions of other users separate', () => {
    const db = freshDb();
    const a = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    const b = createUser(db, { nickname: 'bob', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: a.id, endpoint: 'https://push.example/a', p256dh: 'k', auth: 'a' });
    upsertPushSubscription(db, { uid: b.id, endpoint: 'https://push.example/b', p256dh: 'k', auth: 'a' });
    expect(listPushSubscriptions(db, a.id)).toHaveLength(1);
    expect(listPushSubscriptions(db, a.id)[0].endpoint).toBe('https://push.example/a');
  });

  it('drops a deleted user\'s subscriptions', () => {
    const db = freshDb();
    const { id } = createUser(db, { nickname: 'ana', passwordHash: 'x' });
    upsertPushSubscription(db, { uid: id, endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' });
    deleteUser(db, id);
    expect(listPushSubscriptions(db, id)).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server && npx jest db.test.js`
Expected: FAIL — `upsertPushSubscription is not a function`.

- [ ] **Step 3: Add the table**

In `server/db.js`, append to the `db.exec()` template string, after the `dm_watermarks` table:

```sql
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      uid         INTEGER NOT NULL,
      endpoint    TEXT UNIQUE NOT NULL,
      p256dh      TEXT NOT NULL,
      auth        TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
```

- [ ] **Step 4: Add the helpers**

In `server/db.js`, before `module.exports`:

```js
function upsertPushSubscription(db, { uid, endpoint, p256dh, auth }) {
  db.prepare(
    `INSERT INTO push_subscriptions (uid, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       uid = excluded.uid, p256dh = excluded.p256dh, auth = excluded.auth`
  ).run(uid, endpoint, p256dh, auth);
}

function deletePushSubscription(db, endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

function listPushSubscriptions(db, uid) {
  return db.prepare('SELECT * FROM push_subscriptions WHERE uid = ?').all(uid);
}
```

`ON CONFLICT(endpoint)` (not `ON CONFLICT(uid, endpoint)`) is deliberate: an endpoint identifies one physical browser, so a re-subscribe from a different account on the same device must rebind the row rather than create a second one that keeps pushing the old user's DMs.

- [ ] **Step 5: Clean up on deleteUser**

In `server/db.js`, in `deleteUser`, before deleting the user:

```js
  db.prepare('DELETE FROM push_subscriptions WHERE uid = ?').run(id);
```

- [ ] **Step 6: Export the helpers**

Add to `module.exports` in `server/db.js`:

```js
  upsertPushSubscription, deletePushSubscription, listPushSubscriptions,
```

- [ ] **Step 7: Run tests to verify they pass**

Run: `cd server && npx jest db.test.js`
Expected: PASS, 5 tests.

- [ ] **Step 8: Commit**

```bash
git add server/db.js server/db.test.js
git commit -m "feat(server): push_subscriptions table and helpers"
```

---

### Task 2: `web-push` wrapper

**Files:**
- Create: `server/push.js`
- Modify: `server/package.json` (dependency)
- Test: `server/push.test.js` (create)

**Interfaces:**
- Consumes: nothing.
- Produces: `configurePush({ publicKey, privateKey, subject })` → `boolean`; `buildDmPayload({ fromNickname, text, fromUid })` → `{ title, body, tag, data }`; `sendPush(subscription, payload)` → `Promise<'ok' | 'gone' | 'error'>`.

- [ ] **Step 1: Install the dependency**

```bash
cd server && npm install web-push
```

This is the single deliberate exception to the project's "no new dependencies" rule, and it is server-side only.

- [ ] **Step 2: Write the failing test**

Create `server/push.test.js`:

```js
jest.mock('web-push');

const webPush = require('web-push');
const { configurePush, buildDmPayload, sendPush } = require('./push');

const SUB = { endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } };

beforeEach(() => {
  jest.clearAllMocks();
  configurePush({ publicKey: 'pub', privateKey: 'priv', subject: 'mailto:x@example.com' });
});

describe('configurePush', () => {
  it('returns false and does not configure when keys are missing', () => {
    // The beforeEach configured valid keys, which called setVapidDetails —
    // clear that record before asserting this call did not add another.
    jest.clearAllMocks();
    expect(configurePush({})).toBe(false);
    expect(webPush.setVapidDetails).not.toHaveBeenCalled();
  });

  it('configures web-push when all values are present', () => {
    configurePush({ publicKey: 'pub', privateKey: 'priv', subject: 'mailto:x@example.com' });
    expect(webPush.setVapidDetails).toHaveBeenCalledWith('mailto:x@example.com', 'pub', 'priv');
  });

  it('returns false instead of throwing when keys are malformed', () => {
    // setVapidDetails rejects short keys / non-mailto subjects by throwing.
    // A throw here would crash server boot on a push misconfiguration.
    expect(
      configurePush({ publicKey: 'short', privateKey: 'short', subject: 'not-a-url' })
    ).toBe(false);
  });
});

describe('buildDmPayload', () => {
  it('carries the sender, the text, and the sender uid for deep linking', () => {
    const p = buildDmPayload({ fromNickname: 'Ana', text: 'are you around?', fromUid: 7 });
    expect(p).toEqual({
      title: 'Ana',
      body: 'are you around?',
      tag: 'dm-7',
      data: { peer: 'Ana', peerUid: 7 },
    });
  });

  it('truncates a long message to 120 characters', () => {
    const p = buildDmPayload({ fromNickname: 'Ana', text: 'x'.repeat(300), fromUid: 7 });
    expect(p.body).toHaveLength(120);
  });
});

describe('sendPush', () => {
  it('reports ok on success', async () => {
    webPush.sendNotification.mockResolvedValue({ statusCode: 201 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('ok');
  });

  it('reports gone on 410 so the caller can delete the row', async () => {
    webPush.sendNotification.mockRejectedValue({ statusCode: 410 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('gone');
  });

  it('reports gone on 404', async () => {
    webPush.sendNotification.mockRejectedValue({ statusCode: 404 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('gone');
  });

  it('reports error on 500 without treating the subscription as dead', async () => {
    webPush.sendNotification.mockRejectedValue({ statusCode: 500 });
    await expect(sendPush(SUB, { title: 'a' })).resolves.toBe('error');
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd server && npx jest push.test.js`
Expected: FAIL — `Cannot find module './push'`.

- [ ] **Step 4: Write the implementation**

Create `server/push.js`:

```js
// server/push.js
// Web Push wrapper. Kept separate from index.js so the send path is unit
// testable without a live socket registry.
const webPush = require('web-push');

const BODY_LIMIT = 120;

let configured = false;

// Returns false when VAPID keys are absent OR malformed, so the server can
// start (and the test suite can run) without push configured.
// setVapidDetails validates key lengths and the subject URL and THROWS on bad
// values — unguarded, a push misconfiguration becomes a boot crash.
function configurePush({ publicKey, privateKey, subject }) {
  if (!publicKey || !privateKey || !subject) return false;
  try {
    webPush.setVapidDetails(subject, publicKey, privateKey);
  } catch {
    return false;
  }
  configured = true;
  return true;
}

function isConfigured() {
  return configured;
}

function buildDmPayload({ fromNickname, text, fromUid }) {
  const body = typeof text === 'string' ? text : '';
  return {
    title: fromNickname,
    body: body.length > BODY_LIMIT ? body.slice(0, BODY_LIMIT) : body,
    // One notification per sender: a rapid back-and-forth replaces rather
    // than stacks on the lock screen.
    tag: `dm-${fromUid}`,
    data: { peer: fromNickname, peerUid: fromUid },
  };
}

// 'ok'    — delivered to the push service
// 'gone'  — subscription is dead (404/410): caller must delete the row
// 'error' — transient; leave the row alone
async function sendPush(subscription, payload) {
  if (!configured) return 'error';
  try {
    await webPush.sendNotification(subscription, JSON.stringify(payload));
    return 'ok';
  } catch (err) {
    const status = err && err.statusCode;
    if (status === 404 || status === 410) return 'gone';
    // Spec §7: "Log and drop". Without this the failure is invisible — a
    // contract violation here silently disables push for every device, and
    // Task 8's on-device check cannot tell "not subscribed" from "send failing".
    console.warn('[push] send failed', status || (err && err.message), subscription.endpoint);
    return 'error';
  }
}

module.exports = { configurePush, isConfigured, buildDmPayload, sendPush };
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd server && npx jest push.test.js`
Expected: PASS, 9 tests.

- [ ] **Step 6: Commit**

```bash
git add server/push.js server/push.test.js server/package.json server/package-lock.json
git commit -m "feat(server): web-push wrapper for DM payloads"
```

---

### Task 3: Auth middleware and subscription endpoints

**Files:**
- Modify: `server/index.js` (require push helpers near the top; add middleware near `requireAdmin` at index.js:112; add routes after the admin routes)
- Test: `server/index.test.js`

**Interfaces:**
- Consumes: `upsertPushSubscription`, `deletePushSubscription` from Task 1; `configurePush` from Task 2.
- Produces: `requireUser` middleware attaching `req.uid`; `GET /api/push/key` → `{ key }`; `POST /api/push/subscribe` → `{ ok: true }`; `POST /api/push/unsubscribe` → `{ ok: true }`.

- [ ] **Step 1: Write the failing test**

Append to `server/index.test.js`, after the existing `/api/health` block:

```js
const { upsertPushSubscription, listPushSubscriptions } = require('./db');

describe('push endpoints', () => {
  it('serves the vapid public key', async () => {
    const res = await request(app).get('/api/push/key').expect(200);
    expect(res.body).toEqual({ key: process.env.VAPID_PUBLIC_KEY });
  });

  it('rejects subscribe without a token', async () => {
    await request(app)
      .post('/api/push/subscribe')
      .send({ endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } })
      .expect(401);
  });

  it('rejects a malformed subscribe body', async () => {
    const u = makeUser('pushmalformed');
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ endpoint: 'https://push.example/1' })
      .expect(400);
  });

  it('stores a subscription for the caller', async () => {
    const u = makeUser('pushstore');
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ endpoint: 'https://push.example/store', keys: { p256dh: 'k', auth: 'a' } })
      .expect(200);
    const subs = listPushSubscriptions(app._db, u.id);
    expect(subs.map((s) => s.endpoint)).toContain('https://push.example/store');
  });

  it('unsubscribe removes only that endpoint', async () => {
    const u = makeUser('pushunsub');
    upsertPushSubscription(app._db, { uid: u.id, endpoint: 'https://push.example/keep', p256dh: 'k', auth: 'a' });
    upsertPushSubscription(app._db, { uid: u.id, endpoint: 'https://push.example/drop', p256dh: 'k', auth: 'a' });
    await request(app)
      .post('/api/push/unsubscribe')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ endpoint: 'https://push.example/drop' })
      .expect(200);
    const endpoints = listPushSubscriptions(app._db, u.id).map((s) => s.endpoint);
    expect(endpoints).toEqual(['https://push.example/keep']);
  });
});
```

Note: `makeUser` is declared later in the file than the `/api/health` block but is a function declaration, so it hoists — the existing suite already relies on this.

- [ ] **Step 2: Set VAPID env for the suite**

At the top of `server/index.test.js`, beside the existing env assignments:

```js
// A real generated VAPID keypair (throwaway, test-only — no service depends
// on it). These must be VALID: setVapidDetails validates key length, so
// placeholder strings make configurePush return false, `configured` stays
// false, and sendPush short-circuits to 'error' without ever reaching
// sendNotification — which silently breaks Task 4's offline-push assertion.
process.env.VAPID_PUBLIC_KEY = 'BFT5X_fiS6N6kdSBQkZ5b1-nnMigHoc8IqByvWYxpF5sJVrfEAYXtnf2Ss-DF9hxImUUFC50qKlgVUn5mCvmUPQ';
process.env.VAPID_PRIVATE_KEY = 'zR5zex-JrO7zJR1bnagRNTOa3uD9hMy4cayw1U32DLw';
process.env.VAPID_SUBJECT = 'mailto:test@example.com';
```

- [ ] **Step 3: Run test to verify it fails**

Run: `cd server && npx jest index.test.js -t "push endpoints"`
Expected: FAIL — 404 on `/api/push/key`.

- [ ] **Step 4: Add `requireUser`**

In `server/index.js`, immediately after `requireAdmin` (index.js:112):

```js
function requireUser(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  if (!payload || !payload.uid) {
    return res.status(401).json({ error: 'auth required' });
  }
  req.uid = payload.uid;
  next();
}
```

- [ ] **Step 5: Configure push and add the routes**

In `server/index.js`, add the import beside the other requires:

```js
const { configurePush, buildDmPayload, sendPush } = require('./push');
```

After the `db` is created (index.js:24), configure from env:

```js
configurePush({
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT,
});
```

Then add the routes after the admin routes:

```js
// ---- Push ----
// Unauthenticated by design: the VAPID public key is public, and the client
// needs it before it can subscribe.
app.get('/api/push/key', (_req, res) => {
  res.json({ key: process.env.VAPID_PUBLIC_KEY || null });
});

app.post('/api/push/subscribe', requireUser, (req, res) => {
  const { endpoint, keys } = req.body || {};
  if (typeof endpoint !== 'string' || !endpoint
      || !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') {
    return res.status(400).json({ error: 'endpoint and keys.p256dh/keys.auth are required' });
  }
  upsertPushSubscription(db, { uid: req.uid, endpoint, p256dh: keys.p256dh, auth: keys.auth });
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', requireUser, (req, res) => {
  const { endpoint } = req.body || {};
  if (typeof endpoint === 'string' && endpoint) {
    deletePushSubscription(db, endpoint);
  }
  res.json({ ok: true });
});
```

Add `upsertPushSubscription, deletePushSubscription, listPushSubscriptions` to the existing `require('./db')` destructuring at the top of index.js. `listPushSubscriptions` is not used until Task 4 — import it here so Task 4 never touches this line.

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd server && npx jest index.test.js -t "push endpoints"`
Expected: PASS, 5 tests.

- [ ] **Step 7: Run the whole suite to check for regressions**

Run: `cd server && npx jest`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add server/index.js server/index.test.js
git commit -m "feat(server): push subscription endpoints and requireUser"
```

---

### Task 4: Fire push from `dm-send` when the recipient is offline

**Files:**
- Modify: `server/index.js`
- Test: `server/index.test.js`

**Interfaces:**
- Consumes: `buildDmPayload`, `sendPush` (Task 2); `listPushSubscriptions`, `deletePushSubscription` (Task 1).
- Produces: `notifyDm(recipientUid, { fromUid, fromNickname, text })` — fire-and-forget, returns nothing.

- [ ] **Step 1: Write the failing test**

Append to `server/index.test.js`:

```js
jest.mock('web-push');
const webPush = require('web-push');

describe('dm push', () => {
  beforeEach(() => jest.clearAllMocks());

  it('pushes to an offline recipient', async () => {
    const sender = makeUser('pushsender');
    const recipient = makeUser('pushrecip');
    upsertPushSubscription(app._db, {
      uid: recipient.id, endpoint: 'https://push.example/r', p256dh: 'k', auth: 'a',
    });

    const a = await connect(sender.token);
    await a.waitFor('joined'); // connect() resolves before the socket opens
    a.ws.send(JSON.stringify({ type: 'dm-send', to: recipient.nickname, text: 'ping' }));
    await a.waitFor('dm-sent');

    // Fire-and-forget: the send is not awaited by the handler.
    await new Promise((r) => setTimeout(r, 20));
    expect(webPush.sendNotification).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(webPush.sendNotification.mock.calls[0][1]);
    expect(payload.title).toBe(sender.nickname);
    expect(payload.body).toBe('ping');
    // The subscription must be reshaped to web-push's nested `keys` contract —
    // a flat DB row throws inside the library before any network I/O, which
    // the mock cannot catch for us.
    expect(webPush.sendNotification.mock.calls[0][0]).toEqual({
      endpoint: 'https://push.example/r', keys: { p256dh: 'k', auth: 'a' },
    });
    a.ws.close();
  });

  it('does not push to a connected recipient', async () => {
    const sender = makeUser('pushsender2');
    const recipient = makeUser('pushrecip2');
    upsertPushSubscription(app._db, {
      uid: recipient.id, endpoint: 'https://push.example/r2', p256dh: 'k', auth: 'a',
    });

    const a = await connect(sender.token);
    // Note: unlike the other two tests this one has no `await a.waitFor('joined')`
    // — it relies on b's handshake below to give a's socket time to open. That is a
    // latent flake (a WS handshake race on loopback); ledgered as a deferred minor.
    const b = await connect(recipient.token);
    await b.waitFor('chat-state');
    a.ws.send(JSON.stringify({ type: 'dm-send', to: recipient.nickname, text: 'ping' }));
    await a.waitFor('dm-sent');
    await b.waitFor('dm-message');

    await new Promise((r) => setTimeout(r, 20));
    expect(webPush.sendNotification).not.toHaveBeenCalled();
    a.ws.close();
    b.ws.close();
  });

  it('deletes the subscription when the push service reports it gone', async () => {
    const sender = makeUser('pushsender3');
    const recipient = makeUser('pushrecip3');
    upsertPushSubscription(app._db, {
      uid: recipient.id, endpoint: 'https://push.example/dead', p256dh: 'k', auth: 'a',
    });
    webPush.sendNotification.mockRejectedValue({ statusCode: 410 });

    const a = await connect(sender.token);
    await a.waitFor('joined'); // connect() resolves before the socket opens
    a.ws.send(JSON.stringify({ type: 'dm-send', to: recipient.nickname, text: 'ping' }));
    await a.waitFor('dm-sent');

    await new Promise((r) => setTimeout(r, 20));
    expect(listPushSubscriptions(app._db, recipient.id)).toHaveLength(0);
    a.ws.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server && npx jest index.test.js -t "dm push"`
Expected: FAIL — `sendNotification` not called.

- [ ] **Step 3: Add `notifyDm`**

In `server/index.js`, beside `sendToUid` (index.js:196):

```js
// Push a DM to a user's devices, but only when they have no live socket.
// Fire-and-forget: `dm-send` must not wait on a push service.
function notifyDm(recipientUid, { fromUid, fromNickname, text }) {
  const sockets = uidToSockets.get(recipientUid);
  if (sockets && sockets.size > 0) return; // online — they got it over the WS

  const subs = listPushSubscriptions(db, recipientUid);
  if (subs.length === 0) return;

  const payload = buildDmPayload({ fromNickname, text, fromUid });
  for (const sub of subs) {
    // Reshape before sending. The table stores flat columns, but web-push
    // requires a nested `keys` object whenever a payload is present and throws
    // before any network I/O otherwise — which silently disables push for every
    // device while the whole mocked suite stays green.
    sendPush({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload)
      .then((result) => {
        if (result === 'gone') deletePushSubscription(db, sub.endpoint);
      })
      .catch(() => { /* sendPush never throws, but never let this escape */ });
  }
}
```

- [ ] **Step 4: Call it from `dm-send`**

In the `dm-send` case, immediately after the existing `sendToUid(peer.id, {...})` call and before the `dm-sent` reply:

```js
          // Recipient has a live socket? sendToUid handled it. Otherwise push.
          notifyDm(peer.id, { fromUid: uid, fromNickname: nickname, text });
```

Note it deliberately sits before the `dm-sent` reply rather than after: it is synchronous up to the `sendPush` call, so ordering is unaffected, and it reads with the delivery logic.

- [ ] **Step 4b: Log when push is disabled**

The boolean from `configurePush` is currently discarded, so a push misconfiguration is completely silent: the server boots, `GET /api/push/key` returns `null`, and every `sendPush` short-circuits to `'error'` with nothing in the logs. Task 8 verifies VAPID configuration by hand on the VPS and has no server-side signal to check without this.

In `server/index.js`, replace the module-scope `configurePush({...})` call with:

```js
if (!configurePush({
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT,
})) {
  // Push is off: no VAPID keys, or they failed validation. The server runs
  // normally and DMs still deliver over the WebSocket.
  console.warn('[push] disabled — set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT to enable DM notifications');
}
```

The test suite sets valid keys, so this stays quiet there. No test is required for a log line.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd server && npx jest index.test.js -t "dm push"`
Expected: PASS, 3 tests.

- [ ] **Step 6: Run the whole suite**

Run: `cd server && npx jest`
Expected: PASS, no regressions.

- [ ] **Step 7: Commit**

```bash
git add server/index.js server/index.test.js
git commit -m "feat(server): push DMs to offline recipients"
```

---

### Task 5: Service worker

**Files:**
- Create: `client/public/sw.js`
- Modify: `client/src/main.jsx`

**Interfaces:**
- Consumes: nothing.
- Produces: a registered worker at scope `/` that handles `push` and `notificationclick`; on click it posts `{ type: 'open-dm', peerUid }` to an existing window.

There are no client tests in this repo; this task is verified by hand in Task 8.

- [ ] **Step 1: Create the worker**

Create `client/public/sw.js`:

```js
// Push-only service worker. Deliberately registers no 'fetch' handler: this
// app intercepts no network traffic, and a passthrough fetch handler only
// creates caching pitfalls.

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }
  const title = payload.title || 'New message';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body || '',
      tag: payload.tag,
      data: payload.data || {},
      icon: '/icon-192.png',
      badge: '/icon-192.png',
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const peerUid = event.notification.data && event.notification.data.peerUid;
  const target = peerUid != null ? `/?dm=${encodeURIComponent(peerUid)}` : '/';

  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (clientList.length > 0) {
      const client = clientList[0];
      // Deliver BEFORE focusing. focus() is best-effort: the spec lets it
      // reject (non-top-level client; Chromium refuses to surface a
      // backgrounded/frozen window). With postMessage after the await, a
      // rejection swallowed the tap entirely — no window surfaced, no DM
      // opened, no fallback.
      try {
        client.postMessage({ type: 'open-dm', peerUid });
      } catch { /* client went away */ }
      await client.focus().catch(() => { /* window refused to surface */ });
      return;
    }
    await self.clients.openWindow(target);
  })());
});
```

- [ ] **Step 2: Register it**

In `client/src/main.jsx`, after the `render(...)` call:

```js
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Registration fails on insecure origins; push simply stays unavailable.
    });
  });
}
```

- [ ] **Step 3: Verify it is copied into the build**

Run: `cd client && npx vite build && ls dist/sw.js`
Expected: `dist/sw.js` exists.

- [ ] **Step 4: Commit**

```bash
git add client/public/sw.js client/src/main.jsx
git commit -m "feat(client): push-only service worker"
```

---

### Task 6: Subscribe flow and the enable control

**Files:**
- Create: `client/src/push.js`
- Modify: `client/src/Room.jsx` (top-bar control + hint banner)

**Interfaces:**
- Consumes: `GET /api/push/key`, `POST /api/push/subscribe` (Task 3); the worker registration (Task 5).
- Produces: `pushSupport()` → `'ready' | 'ios-install' | 'unsupported' | 'denied'`; `enablePush(token)` → `Promise<boolean>`; `syncExistingSubscription(token)` → `Promise<boolean>` (true when a live subscription exists).

**No `useRoom.js` change is needed.** `Room.jsx` already receives `token` as a prop from `App.jsx`. Do not read `localStorage` inside `client/src/push.js` — keep it a pure function of its arguments.

- [ ] **Step 1: Write `client/src/push.js`**

```js
// Web Push subscription plumbing. Reads no globals except navigator/window
// feature checks, so the caller supplies the token.

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}

// What the UI can offer this visitor.
export function pushSupport() {
  // Guard all three globals, not just the two feature flags. Firefox keeps
  // `PushManager` while dropping the `Notification` global when web
  // notifications are disabled at browser level, so reading
  // `Notification.permission` below would be a ReferenceError — thrown during
  // Room's render, and there is no error boundary in this app.
  if (!('serviceWorker' in navigator)
      || !('PushManager' in window)
      || !('Notification' in window)) {
    // iOS can never push from a Safari tab — it needs the installed PWA.
    if (isIos() && !isStandalone()) return 'ios-install';
    return 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  return 'ready';
}

export async function enablePush(token) {
  if (pushSupport() !== 'ready') return false;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return false;

  const registration = await navigator.serviceWorker.ready;
  const res = await fetch('/api/push/key');
  const { key } = await res.json();
  if (!key) return false;

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key),
  });
  await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(subscription.toJSON()),
  });
  return true;
}

// Called on every launch: if a subscription already exists it is re-POSTed,
// which re-syncs the server after the browser rotates an endpoint. Upsert on
// the server makes this idempotent.
// Returns whether the browser actually holds a live subscription — the UI
// gates its control on that, NOT on Notification.permission, because a
// permission grant can exist with no subscription behind it (a failed enable
// burns the one-shot grant) and gating on permission would hide the control
// permanently with no way back.
export async function syncExistingSubscription(token) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  if (Notification.permission !== 'granted') return false;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return false;
  await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(subscription.toJSON()),
  });
  return true;
}
```

`subscription.toJSON()` yields `{ endpoint, keys: { p256dh, auth } }`, which is exactly the body `/api/push/subscribe` validates.

- [ ] **Step 2: Add the control and hint to `Room.jsx`**

Add the import:

```js
import { pushSupport, enablePush, syncExistingSubscription } from './push';
```

Inside the component, beside the existing `showStats` state:

```js
  const [pushState, setPushState] = useState(() => pushSupport());
  const [pushBusy, setPushBusy] = useState(false);
  // Whether the browser actually holds a subscription. The control is gated on
  // THIS, not on Notification.permission: a granted permission with nothing
  // behind it (a failed enable — e.g. the server has no VAPID key configured
  // yet) must leave the control on screen, because the grant is one-shot and
  // gating on permission would hide the control permanently.
  const [pushSubscribed, setPushSubscribed] = useState(false);
  // Blocked and "install first" both need to say something; a working prompt
  // needs no banner.
  const [showPushHint, setShowPushHint] = useState(() => pushSupport() === 'denied');
  useEffect(() => {
    if (pushState !== 'ready') return;
    syncExistingSubscription(token).then(setPushSubscribed).catch(() => {});
  }, [pushState, token]);

  // Re-derive support state after a tap, so an in-session denial shows its
  // banner at once rather than only after a reload.
  const refreshPushState = useCallback(() => {
    const next = pushSupport();
    setPushState(next);
    setShowPushHint(next === 'denied');
  }, []);

  const handleEnablePush = useCallback(async () => {
    setPushBusy(true);
    try {
      const ok = await enablePush(token);
      setPushSubscribed(ok);
    } catch {
      // Leave the control in place; the user can retry.
    } finally {
      refreshPushState();
      setPushBusy(false);
    }
  }, [token, refreshPushState]);
```

Then in the top bar, beside the 📊 Stats button — all three states from `pushSupport()` are handled, so no state silently renders nothing:

```jsx
          {pushState === 'ready' && !pushSubscribed && (
            <button
              onClick={handleEnablePush}
              disabled={pushBusy}
              className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm hover:border-blaze hover:text-blaze active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100 disabled:opacity-50"
              title="Get notified about DMs when the app is closed"
            >
              🔔 Notify
            </button>
          )}
          {pushState === 'ios-install' && (
            <button
              onClick={() => setShowPushHint(true)}
              className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm hover:border-blaze hover:text-blaze active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
              title="Get notified about DMs on iPhone"
            >
              📲 Enable
            </button>
          )}
```

The `!pushSubscribed` guard keeps the button from lingering once a subscription genuinely exists — after a successful enable *or* on launch for a device that already had one — without hiding it when permission was granted but the subscribe failed.

Then, directly below the top bar `</div>`, the hint banner — reusing the app's existing banner shape rather than inventing a new one:

```jsx
      {showPushHint && (pushState === 'ios-install' || pushState === 'denied') && (
        <div className="flex items-center justify-between gap-3 bg-ink2 border-b-4 border-line px-4 py-2">
          <p className="text-xs font-bold uppercase tracking-wide leading-snug text-paper/70">
            {pushState === 'ios-install'
              ? '📲 iPhone needs SHITCORD on your Home Screen before it can notify you — tap Share, then Add to Home Screen.'
              : '🔕 Notifications are blocked for this site. Enable them in your browser settings, then reload.'}
          </p>
          <button
            onClick={() => setShowPushHint(false)}
            className="shrink-0 w-9 h-9 flex items-center justify-center bg-ink text-paper border-2 border-line shadow-brut-sm active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}
```

- [ ] **Step 3: Verify the build**

Run: `cd client && npx vite build`
Expected: builds with no errors.

- [ ] **Step 4: Commit**

```bash
git add client/src/push.js client/src/Room.jsx
git commit -m "feat(client): notification enable control and subscription sync"
```

---

### Task 7: Deep link into the DM thread

**Files:**
- Modify: `client/src/hooks/useChat.js` (add `openPanel`)
- Modify: `client/src/Room.jsx` (handle `?dm=` and the worker's `open-dm` message)

**Interfaces:**
- Consumes: `openThread(peerUid)` (exists), `panelOpen`/`togglePanel` (exist).
- Produces: `chat.openPanel()` — idempotently opens the DM panel.

- [ ] **Step 1: Add `openPanel` to `useChat`**

In `client/src/hooks/useChat.js`, beside `togglePanel` (useChat.js:216):

```js
  // Distinct from togglePanel: a notification tap must OPEN the panel, never
  // close it because it happened to be open already.
  const openPanel = useCallback(() => {
    if (panelOpenRef.current) return;
    panelOpenRef.current = true;
    setPanelOpen(true);
  }, []);
```

Add `openPanel` to the hook's return object.

- [ ] **Step 2: Handle the deep link in `Room.jsx`**

```js
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const dm = params.get('dm');
    if (!dm) return;
    const peerUid = Number(dm);
    if (!Number.isInteger(peerUid)) return;
    chat.openThread(peerUid);
    chat.openPanel();
    // Strip it so a reload does not reopen the thread.
    params.delete('dm');
    const qs = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''));
  }, [chat.openThread, chat.openPanel]);
```

- [ ] **Step 3: Handle the worker's postMessage**

```js
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    function onMessage(event) {
      const msg = event.data;
      if (!msg || msg.type !== 'open-dm') return;
      if (Number.isInteger(msg.peerUid)) {
        chat.openThread(msg.peerUid);
        chat.openPanel();
      }
    }
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [chat.openThread, chat.openPanel]);
```

`chat.openThread` and `chat.openPanel` are `useCallback`-stable, so these effects run once.

- [ ] **Step 4: Verify the build**

Run: `cd client && npx vite build`
Expected: builds with no errors.

- [ ] **Step 5: Commit**

```bash
git add client/src/hooks/useChat.js client/src/Room.jsx
git commit -m "feat(client): deep link notification taps into the DM thread"
```

---

### Task 8: Deployment configuration and on-device verification

**Files:**
- Modify: `nginx/nginx.conf`

**Interfaces:**
- Consumes: everything above.
- Produces: no code; a verified end-to-end path.

- [ ] **Step 1: Stop Cloudflare and the browser caching `sw.js`**

In `nginx/nginx.conf`, add this as a **sibling** of the existing `location /` block, immediately before it. Placement order is irrelevant: `=` matches before any prefix location.

Keep it a sibling rather than nesting it inside `location /`. Nesting is *legal* in nginx — it rejects only four cases: a parent that is exact-match (`location =`) or named (`@name`), a named child, or a child URI outside the parent's prefix. None of those apply to `/sw.js` under `/`. The real reason to avoid nesting here is inheritance: a nested block would inherit `location /`'s `try_files $uri /index.html;`, so a **missing `sw.js` would be answered with `index.html` as a 200 `text/html`**. The browser would then try to install HTML as a service worker script and fail with a MIME/syntax error instead of getting an honest 404. As a sibling it has no `try_files`, so the static handler returns a clean 404.

```nginx
    location = /sw.js {
        root /usr/share/nginx/html;
        add_header Cache-Control "no-cache";
    }
```

`root` must be repeated inside this block. It is declared *inside* `location /` in this file, so it does not inherit to a sibling. The value must match whatever `location /` uses — verified as `/usr/share/nginx/html`, consistent with `Dockerfile`'s `COPY client/dist/ /usr/share/nginx/html/`.

A cached service worker is served stale by the browser and is painful to debug. Note that this header governs nginx and the browser only — **not Cloudflare's own cache**, which is the next place to look if a stale worker persists on a device.

- [ ] **Step 2: Set the VAPID secrets on the VPS**

Generate the keypair once, locally:

```bash
npx web-push generate-vapid-keys
```

Add to the server's environment (the same place `JWT_SECRET` and `ADMIN_PASSWORD` live — never committed):

```
VAPID_PUBLIC_KEY=<public>
VAPID_PRIVATE_KEY=<private>
VAPID_SUBJECT=mailto:you@example.com
```

Rotating these invalidates every existing subscription. Treat them as permanent.

- [ ] **Step 3: Deploy and verify on Android**

1. Load the app, tap **🔔 Notify**, allow.
2. Confirm a row exists: query `push_subscriptions` for your uid.
3. Close the app entirely (swipe it away, do not just background it).
4. Send yourself a DM from a second account.
5. Expect a notification titled with the sender's nickname and the message text.
6. Tap it — the app opens on that DM thread.
7. **Repeat without swiping the app away**: press Home so the app is backgrounded
   but still alive, then send a DM and tap the notification. This is a *different
   branch* from step 6 — it goes through `focus()` + `postMessage` rather than
   `openWindow`, and `focus()` is the call that can be refused on a backgrounded
   window. The DM must still open. Steps 3–6 alone never exercise it.
8. Note while testing: if a tap lands while the app window is still loading, the
   `postMessage` may arrive before the client has mounted its listener and be
   dropped, leaving the window focused but no thread open. Reloading and tapping
   again works. This is a known limitation, not a regression.

- [ ] **Step 4: Verify the online case does not push**

With the app open and connected, send a DM from the second account. The message should appear instantly and **no** notification should appear.

- [ ] **Step 5: Verify iOS**

- Safari, not installed: the top bar must show **📲 Enable** (not **🔔 Notify**), and tapping it shows the Add-to-Home-Screen hint.
- A browser with notifications blocked: the "notifications are blocked" hint shows on load, with no prompt and no button that silently does nothing.
- Installed to Home Screen on iOS 16.4+: allow, close, DM → notification.

- [ ] **Step 6: Commit**

```bash
git add nginx/nginx.conf
git commit -m "chore(nginx): serve sw.js uncached"
```

---

## Coverage check

| Spec section | Task |
|---|---|
| §4 data model | 1 |
| §5.1 requireUser | 3 |
| §5.2 endpoints | 3 |
| §5.3 send path, payload, 404/410 cleanup | 2, 4 |
| §6.1 service worker | 5 |
| §6.2 registration + subscription sync | 5, 6 |
| §6.3 permission UX (Android/iOS/denied) | 6, 8 |
| §6.4 deep link | 7 |
| §7 failure handling | 2 (transient vs gone), 4 (offline check) |
| §9 configuration | 8 |
| §10 deployment (uncached sw.js) | 8 |
| §11 testing | 1–4 (jest), 8 (manual) |

**Not covered:** nothing outstanding. `'unsupported'` renders no control by design — there is no action available on such a browser.
