# Push notifications for DMs — design

Phase 2 of the text-chat work. The text-chat spec listed push as an explicit
non-goal ("Chat now, push after"); this is the "after".

## 1. Goal

When someone sends you a DM and you have **no live connection**, your device
gets a system notification. Tapping it opens the app on that conversation.

## 2. Non-goals

- **Room chat pushes.** Decided against: room chat is high-volume and would
  blast every offline member. A DM arriving while you are in the room *does*
  still push.
- **Per-device presence.** See §8 — "offline" is per user, not per device.
- **Incoming-call ringing.** The web platform has no CallKit equivalent. Calls
  are covered by the PiP keepalive, not by push.
- **Notification preferences / per-conversation mute.** Every DM pushes.
- Message editing, reactions, attachments, presence indicators.

## 3. Approach

Web Push with VAPID, via the `web-push` npm package.

There is no serious alternative to weigh: FCM-direct means a Firebase project
and a Google dependency for a self-hosted app, and native push means a native
wrapper. One VAPID keypair identifies this server to the browser push
services; no third-party account is involved.

**This adds the first server dependency in a while, against the "no new
dependencies anywhere" constraint the text-chat phase worked under.** That
constraint was scoped to that phase; `web-push` is a deliberate exception and
is the only one.

## 4. Data model

One new table, following the `CREATE TABLE IF NOT EXISTS` block in `db.js`:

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

One row per device. `endpoint` is unique because re-subscribing on the same
device returns the same endpoint — the register path upserts rather than
appending duplicates.

Helper functions in `db.js`, exported alongside the existing ones:

- `upsertPushSubscription(db, { uid, endpoint, p256dh, auth })`
- `deletePushSubscription(db, endpoint)`
- `listPushSubscriptions(db, uid)`

`deleteUser` (db.js:66) must also delete that user's `push_subscriptions`
rows, so the existing admin delete-user flow does not leave orphans.

## 5. Server

### 5.1 Auth middleware

`index.js` currently has only `requireAdmin` (index.js:112), which parses a
`Bearer` token and rejects non-admins. Push endpoints need any valid user, so
add `requireUser`: same Bearer parsing, `jwt.verify`, attach `req.uid`, 401 on
failure. `requireAdmin` stays as-is.

### 5.2 Endpoints

| Method | Path | Body | Behaviour |
|---|---|---|---|
| GET | `/api/push/key` | — | `{ key }` — the VAPID public key. Unauthenticated: it is public by design, and the client needs it before it can subscribe. |
| POST | `/api/push/subscribe` | `{ endpoint, keys: { p256dh, auth } }` | `requireUser`. Upsert for `req.uid`. 400 on malformed body. Returns `{ ok: true }`. |
| POST | `/api/push/unsubscribe` | `{ endpoint }` | `requireUser`. Delete that endpoint. Returns `{ ok: true }` whether or not it existed. |

The public key is served from the server rather than baked into the client
build, so the keypair lives in exactly one place (server env) and rotating it
does not require rebuilding the client.

### 5.3 Send path

A `notifyDm(recipientUid, { fromNickname, text })` helper, called from the
`dm-send` case (index.js:391) **after** `insertDmMessage`.

The offline test is a lookup against the existing registry:

```js
const sockets = uidToSockets.get(recipientUid);
const online = sockets && sockets.size > 0;
if (online) return;            // they have a live socket; no push
```

`uidToSockets` (index.js:174) already maps one user to many devices, and
`sendToUid` (index.js:196) already handles fan-out — neither needs changing.

Then, for each subscription row, **reshape it before sending**:

```js
sendPush({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload);
```

This reshape is not optional. The table stores `p256dh` and `auth` as flat columns, but
`web-push` requires a nested `keys` object whenever a payload is present — it throws
`"To send a message with a payload, the subscription must have 'auth' and 'p256dh' keys."`
otherwise. Passing the raw row compiles, passes every mocked test, and silently disables push
entirely: the throw happens before any network I/O and is swallowed by the error handling below.
Reshape at the call site rather than changing the table, so the stored columns stay flat.

- **Fire-and-forget.** Do not `await` in the `dm-send` handler: a slow push
  service must not delay the sender's `dm-sent` ack. Log rejections.
- Use `Promise.allSettled` across a user's subscriptions so one dead device
  does not suppress the others.
- **On rejection with `statusCode` 404 or 410**, the subscription is dead —
  delete the row via `deletePushSubscription`. This is the only cleanup path;
  endpoints rotate and expire routinely.

Payload:

```json
{
  "title": "Ana",
  "body": "hey, are you around?",
  "tag": "dm-<fromUid>",
  "data": { "peer": "Ana" }
}
```

`body` is the message text truncated to 120 characters. `tag` collapses
repeated notifications from the same sender into one, so a rapid back-and-forth
replaces rather than stacks.

> **Privacy note, worth confirming:** the payload carries the message text, so
> it is visible on the lock screen whenever notification previews are enabled.
> The alternative — a generic "New message from Ana" — is a one-line change to
> the payload if that is preferred.

## 6. Client

### 6.1 Service worker

`client/public/sw.js` → copied by Vite to `dist/sw.js`, served at `/sw.js`
with scope `/`. It handles exactly two events:

- `push` → parse the payload, `self.registration.showNotification(title, { body, tag, data, icon })`.
- `notificationclick` → close the notification, then `clients.matchAll({ type: 'window', includeUncontrolled: true })`:
  - existing window → `focus()` and `postMessage({ type: 'open-dm', peer })`,
  - otherwise → `clients.openWindow('/?dm=' + encodeURIComponent(peer))`.

**No `fetch` handler.** The worker does not intercept network traffic at all;
a no-op passthrough fetch handler only creates caching pitfalls.

### 6.2 Registration and subscription

In `main.jsx`, register the worker after load. Then, on **every app launch**:

1. If `Notification.permission !== 'granted'`, stop.
2. `const sub = await registration.pushManager.getSubscription()`.
3. If a subscription exists, `POST /api/push/subscribe` with it (upsert is
   idempotent).

Step 3 on every launch is deliberate: it re-syncs after the browser rotates an
endpoint, without needing `pushsubscriptionchange` handling inside the worker —
where the JWT is unreachable anyway (no DOM, no `localStorage`).

Subscribing needs `applicationServerKey` as a `Uint8Array`. The VAPID key from
`GET /api/push/key` is base64url and must be converted:

```js
function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
```

### 6.3 Permission UX

This is the part most likely to go wrong: **a denial is permanent** — the app
can never re-prompt, on either platform. So:

On tap, the control runs this sequence, and it is the only place a
subscription is ever created:

1. `Notification.requestPermission()`
2. if granted: `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`
3. `POST /api/push/subscribe` with the result

If the device already has a subscription from a previous session, `subscribe()`
returns that one rather than creating a second — which is why §6.2's
launch-time re-POST is safe to run alongside it.

- **Never prompt on load.** `requestPermission()` is called only from a tap on
  an explicit "Enable notifications" control.
- **Android:** that control prompts directly.
- **iOS in a Safari tab:** push is impossible and the control must not pretend
  otherwise. Detect iOS + not-standalone and show Add-to-Home-Screen
  instructions (Share → Add to Home Screen) instead.
- **iOS installed to Home Screen:** normal prompt, iOS 16.4+ only.
- **Already denied:** show a short "notifications are blocked — enable them in
  browser settings" line rather than a button that silently does nothing.

The manifest already has `display: standalone`, which is the iOS prerequisite.

### 6.4 Deep link

The app has no URL-driven navigation today. Add minimal handling: on mount,
read `?dm=<peer>` and call the existing `useChat.openThread` for that peer,
then strip the parameter with `history.replaceState` so a reload does not
re-open it.

The same path serves the `open-dm` postMessage from the worker when a window is
already open.

## 7. Failure handling

| Case | Behaviour |
|---|---|
| Permission denied or unsupported | No push. Everything else works unchanged; messages still arrive via `chat-state` on next connect. |
| No subscriptions for the recipient | Nothing to send; silently skip. |
| Push service rejects 404/410 | Delete that subscription row. |
| Push service times out / 5xx | Log and drop. The DM is already stored, so it is delivered on next connect. Push is best-effort throughout — it is never the source of truth. |
| Multiple devices | All subscriptions for the user are pushed. |

## 8. Known limitations

**"Offline" is per user, not per device.** If the recipient has *any* live
socket — a desktop tab, or a phone held awake by the PiP keepalive — no push is
sent to *any* of their devices. A DM that arrives while you are at your desk
will not buzz your phone. Matching Discord here would need per-device presence,
which is a later refinement, not part of this phase.

**Room chat never pushes** (§2), so an active room is silent while the app is
closed.

## 9. Configuration

Three environment variables on the server, populated on the VPS alongside the
existing secrets and never committed:

- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `VAPID_SUBJECT` — a `mailto:` address or the site origin, e.g.
  `mailto:you@example.com`. Push services use it to contact the sender if this
  server misbehaves.

Generate the keypair once with `npx web-push generate-vapid-keys`. Rotating it
invalidates every existing subscription, so treat it as permanent.

## 10. Deployment

**Cloudflare must not cache `sw.js`.** A stale service worker is served from
cache by the browser and is painful to debug. Serve it with
`Cache-Control: no-cache`, matching the existing nginx static config.

TLS is already satisfied: Cloudflare's edge certificate is publicly trusted, so
the origin is a secure context and service worker registration succeeds. The
self-signed `CN=localhost` certificate in `ssl/` sits behind Cloudflare's
"Full" mode and never reaches the browser.

Push itself does not traverse Cloudflare — the browser talks to the push
service (FCM/APNs) directly, and only the subscribe/unsubscribe calls hit our
API.

## 11. Testing

**Server (jest + supertest already present in `server/`):**

- A DM to a user with no entry in `uidToSockets` triggers a push send.
- A DM to a user with a live socket triggers **no** push.
- A 410 from `web-push` deletes the subscription row; a 500 does not.
- `/api/push/subscribe` upserts: posting the same endpoint twice leaves one row.
- `/api/push/subscribe` without a valid token is 401.
- `web-push` is mocked throughout — no real push service is contacted in tests.

**Client:** no test setup exists in `client/`, so the worker and the permission
flow are verified by hand on both platforms:

- Android Chrome: tap enable → allow → close the app → DM from another account
  → notification appears → tap opens that thread.
- iOS Safari (not installed): the control shows install instructions, not a
  prompt.
- iOS installed to Home Screen: allow → close → DM → notification.

## 12. Open inputs

The public hostname is not recorded anywhere in the repo (nginx has no
`server_name`, the VPS compose has none). It is needed for `VAPID_SUBJECT` and
to confirm the push `icon` URL is absolute. Everything else in this spec is
independent of it.
