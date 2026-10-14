const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { WebSocketServer } = require('ws');
const {
  openDb, createUser, findUserByNickname, findUserById, deleteUser, listUsers,
  setUserAdmin,
  createInvite, consumeInvite, listInvites, revokeInvite,
  insertRoomMessage, insertDmMessage, listRoomMessages, listDmThreads,
  markDmDelivered, setRoomWatermark, getRoomWatermark,
  setDmWatermark, getDmWatermarks,
  upsertPushSubscription, deletePushSubscription, listPushSubscriptions,
} = require('./db');
const {
  hashPassword, verifyPassword, signUserToken, signAdminToken,
  verifyToken, createRateLimiter,
} = require('./auth');
const { configurePush, buildDmPayload, sendPush } = require('./push');

const app = express();
app.use(express.json());
// Behind nginx every request arrives with req.ip=127.0.0.1; trusting the
// loopback proxy lets X-Forwarded-For (set in nginx.conf) restore real IPs
// so the rate limiter stays per-IP instead of one global bucket.
app.set('trust proxy', 'loopback');

const db = openDb(process.env.DB_PATH || path.join(__dirname, 'data.sqlite'));
app._db = db; // exposed for tests

if (!configurePush({
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT,
})) {
  // Push is off: no VAPID keys, or they failed validation. The server runs
  // normally and DMs still deliver over the WebSocket.
  console.warn('[push] disabled — set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT to enable DM notifications');
}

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

  // Check the nickname before doing any work so a taken nickname doesn't
  // burn an invite code.
  if (findUserByNickname(db, nick)) {
    return res.status(409).json({ error: 'nickname taken' });
  }

  const passwordHash = await hashPassword(password);

  let id;
  try {
    // Consume the invite and create the account in one transaction: if the
    // INSERT fails (concurrent same-nickname race hits the UNIQUE constraint),
    // better-sqlite3 rolls the transaction back and the invite code is
    // restored — codes are consumed only when an account actually exists.
    const created = db.transaction(() => {
      if (!consumeInvite(db, code)) return null;
      return createUser(db, { nickname: nick, passwordHash });
    })();
    if (!created) {
      return res.status(401).json({ error: 'invalid invite code' });
    }
    id = created.id;
  } catch (err) {
    // Concurrent same-nickname registrations both pass the pre-check; the
    // second INSERT hits the nickname UNIQUE constraint here. Never let the
    // rejection escape an async handler — that crashes the process.
    if (!err || err.code !== 'SQLITE_CONSTRAINT_UNIQUE') {
      console.error('register: createUser failed', err);
      return res.status(500).json({ error: 'server error' });
    }
    return res.status(409).json({ error: 'nickname taken' });
  }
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
  const uid = Number(req.params.id);
  const deleted = deleteUser(db, uid);
  if (!deleted) return res.status(404).json({ error: 'user not found' });
  // Close every socket of the account, lobby or in-room: `participants` holds
  // in-room entries only, so the old nickname scan left lobby sockets — which
  // are authenticated and can still chat — alive with a deleted account.
  const sockets = uidToSockets.get(uid);
  if (sockets) {
    for (const ws of sockets) {
      if (ws.readyState === 1) ws.close();
    }
  }
  res.json({ ok: true, nickname: deleted.nickname });
});

// Grant or revoke in-room admin powers (kick). Dashboard-only action — the
// power itself is checked against the DB on every use, never from the token.
app.post('/api/admin/users/:id/admin', requireAdmin, (req, res) => {
  const { isAdmin } = req.body || {};
  if (typeof isAdmin !== 'boolean') {
    return res.status(400).json({ error: 'isAdmin must be a boolean' });
  }
  const user = findUserById(db, Number(req.params.id));
  if (!user) return res.status(404).json({ error: 'user not found' });
  setUserAdmin(db, user.id, isAdmin);
  res.json({ ok: true, nickname: user.nickname, isAdmin });
});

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

// GET /api/health — Docker healthcheck
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// POST /api/kick — an in-room admin removes another user from the room.
// Acts on the live WebSocket relay below: the target's in-room sockets get a
// 'kicked' notice and drop back to the lobby, socket still open (not banned).
app.post('/api/kick', requireUser, (req, res) => {
  const caller = findUserById(db, req.uid);
  if (!caller || !caller.is_admin) {
    return res.status(403).json({ error: 'admin only' });
  }
  const targetUid = Number((req.body || {}).uid);
  if (!Number.isInteger(targetUid) || targetUid <= 0) {
    return res.status(400).json({ error: 'uid is required' });
  }
  if (targetUid === req.uid) {
    return res.status(400).json({ error: 'you cannot kick yourself' });
  }
  const target = findUserById(db, targetUid);
  if (!target) return res.status(404).json({ error: 'no such user' });
  if (target.is_admin) {
    return res.status(403).json({ error: 'admins cannot kick admins' });
  }

  const sockets = uidToSockets.get(targetUid);
  let kicked = 0;
  if (sockets) {
    for (const sock of sockets) {
      if (participants.has(sock) && sock.readyState === 1) {
        sock.send(JSON.stringify({ type: 'kicked', by: caller.nickname, reason: 'admin' }));
        participants.delete(sock);
        kicked += 1;
      }
    }
  }
  if (!kicked) {
    return res.status(400).json({ error: 'not in the room' });
  }
  // Everyone (the kicked socket included) sees the roster shrink; the kicked
  // client flips to the lobby from its own 'kicked' message.
  broadcastPresence({ type: 'user-left', nickname: target.nickname });
  res.json({ ok: true, nickname: target.nickname });
});

// ---- WebSocket relay ----
const participants = new Map(); // Map<WebSocket, { nickname, uid, muted, latency, isAdmin }> — in-room only
const uidToSockets = new Map(); // Map<uid, Set<WebSocket>> — every authenticated socket
const authedSockets = new Map(); // Map<WebSocket, { uid, nickname }> — lobby + in-room
let activeScreenShare = null;   // { nickname, hasAudio, codec } or null
const MAX_PARTICIPANTS = 5;

function getParticipantList() {
  return Array.from(participants.values()).map((p) => ({
    nickname: p.nickname,
    uid: p.uid,
    muted: p.muted,
    latency: p.latency || null,
    isAdmin: !!p.isAdmin,
  }));
}

// Every user with at least one authenticated socket, deduped by uid.
function getOnlineList() {
  const byUid = new Map();
  for (const { uid, nickname } of authedSockets.values()) byUid.set(uid, nickname);
  return Array.from(byUid, ([uid, nickname]) => ({ uid, nickname }));
}

// Lobby-wide: presence, online list, room chat, screen-share announcements.
function broadcastPresence(message, excludeWs = null) {
  const data = JSON.stringify(message);
  for (const ws of authedSockets.keys()) {
    if (ws !== excludeWs && ws.readyState === 1) ws.send(data);
  }
}

// In-room only: speaking, latency, screen frames, and the binary audio relay.
function broadcastRoom(message, excludeWs = null) {
  const data = JSON.stringify(message);
  for (const [ws] of participants) {
    if (ws !== excludeWs && ws.readyState === 1) ws.send(data);
  }
}

function sendToUid(uid, message) {
  const set = uidToSockets.get(uid);
  if (!set) return;
  const data = JSON.stringify(message);
  for (const ws of set) {
    if (ws.readyState === 1) ws.send(data);
  }
}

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

function validChatText(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  return t.length >= 1 && t.length <= 1000 ? t : null;
}

function createServer(port) {
  const server = app.listen(port, () => {
    if (require.main === module) {
      console.log(`Auth server listening on port ${port}`);
    }
  });

  const wss = new WebSocketServer({ server });

  // A dropped network (phone sleeps, signal dies) leaves the connection
  // half-open: no FIN arrives, so 'close' never fires and the participant
  // stays in the room forever — holding their nickname and a seat, so every
  // rejoin with that account is rejected. Ping on a fixed beat and let
  // terminate() fire the 'close'.
  //
  // Reaping takes MAX_MISSED_BEATS unanswered beats, and anything the client
  // sends counts as an answer, not just a pong: a phone on a lossy link can
  // stall for a few seconds behind a TCP retransmit, and one missed beat used
  // to end its call. A socket that is really gone sends nothing at all, so
  // the half-open case this exists for is still caught.
  const HEARTBEAT_MS = Number(process.env.WS_HEARTBEAT_MS) || 30_000;
  const MAX_MISSED_BEATS = 3;
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.missedBeats >= MAX_MISSED_BEATS) {
        const who = authedSockets.get(ws);
        console.warn(
          `[ws] heartbeat reaped ${who ? `"${who.nickname}"` : 'an unauthenticated socket'}`
          + ` after ${Date.now() - ws.lastSeenAt}ms silent (${ws.missedBeats} missed beats)`,
        );
        ws.terminate();
        continue;
      }
      ws.missedBeats += 1;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref(); // never keep the process alive by itself
  wss.on('close', () => clearInterval(heartbeat));

  const MAX_BUFFERED_BYTES = (Number(process.env.WS_MAX_BUFFERED_KB) || 512) * 1024;

  wss.on('connection', (ws) => {
    // Browsers answer protocol pings themselves — no client code needed.
    const sawLife = () => {
      ws.missedBeats = 0;
      ws.lastSeenAt = Date.now();
    };
    sawLife();
    ws.on('pong', sawLife);

    let authed = false;
    let nickname = null;
    let uid = null;
    let isAdmin = false;

    ws.on('message', (raw, isBinary) => {
      // Audio arrives ~50 times a second, far more often than a pong, and it
      // proves the same thing.
      sawLife();

      // Binary = audio data. Relay directly with nickname prefix.
      if (isBinary) {
        if (!participants.has(ws)) return;
        const nickBytes = Buffer.from(nickname, 'utf-8');
        const header = Buffer.allocUnsafe(2);
        header.writeUInt16LE(nickBytes.length, 0);
        const packet = Buffer.concat([header, nickBytes, raw]);
        for (const [peer] of participants) {
          if (peer === ws || peer.readyState !== 1) continue;
          // A peer whose send buffer is this deep is not keeping up. Voice is
          // real-time, so the frame is already useless to them by the time it
          // drains — and queueing it makes the next one later still, until the
          // session dies of lag. Skipping costs one frame.
          if (peer.bufferedAmount > MAX_BUFFERED_BYTES) {
            peer.droppedFrames = (peer.droppedFrames || 0) + 1;
            continue;
          }
          if (peer.droppedFrames) {
            console.warn(
              `[ws] dropped ${peer.droppedFrames} relayed frames for`
              + ` "${participants.get(peer).nickname}" while its socket buffer was full`,
            );
            peer.droppedFrames = 0;
          }
          peer.send(packet);
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      switch (msg.type) {
        case 'join': {
          if (authed) return; // one authentication per socket
          if (!msg.token || typeof msg.token !== 'string') {
            ws.send(JSON.stringify({ type: 'error', message: 'token required' }));
            ws.close();
            return;
          }

          try {
            const payload = verifyToken(msg.token);
            const user = payload && payload.uid ? findUserById(db, payload.uid) : null;
            if (!user) {
              throw new Error('invalid or deleted user');
            }
            nickname = payload.nickname;
            uid = payload.uid;
          } catch {
            ws.send(JSON.stringify({ type: 'error', message: 'invalid token' }));
            ws.close();
            return;
          }

          authed = true;
          authedSockets.set(ws, { uid, nickname });
          if (!uidToSockets.has(uid)) uidToSockets.set(uid, new Set());
          uidToSockets.get(uid).add(ws);

          // Session state. Being here does NOT put the socket in the room —
          // that is what enter-room does.
          ws.send(JSON.stringify({
            type: 'joined',
            participants: getParticipantList(),
            online: getOnlineList(),
            screenShare: activeScreenShare,
          }));

          // Text chat: full history + read watermarks (unchanged payload).
          ws.send(
            JSON.stringify({
              type: 'chat-state',
              room: listRoomMessages(db, 200),
              threads: listDmThreads(db, uid, 50).map((t) => ({
                peerUid: t.peerUid,
                nickname: t.nickname,
                messages: t.messages.map((m) => ({
                  id: m.id,
                  from: m.from_uid === uid ? nickname : t.nickname,
                  text: m.text,
                  created_at: m.created_at,
                  delivered_at: m.delivered_at,
                  read_at: m.read_at,
                })),
              })),
              roomWatermark: getRoomWatermark(db, uid),
              dmWatermarks: getDmWatermarks(db, uid),
            }),
          );

          // A user's first socket changes the online list for everyone else.
          if (uidToSockets.get(uid).size === 1) {
            broadcastPresence({ type: 'online', users: getOnlineList() }, ws);
          }
          break;
        }

        case 'enter-room': {
          if (!authed || participants.has(ws)) return;

          // A same-account socket already in the room is a second device (or
          // a stale one the heartbeat has not reaped). The newer enter wins;
          // the older socket goes back to the lobby with a notice — it is
          // not disconnected, and keeps its session and chat.
          const replaced = [];
          let takenByOther = false;
          for (const [peer, p] of participants) {
            if (p.uid === uid) replaced.push(peer);
            else if (p.nickname === nickname) takenByOther = true;
          }
          if (takenByOther) {
            ws.send(JSON.stringify({ type: 'room-error', message: 'nickname taken' }));
            return;
          }
          if (participants.size - replaced.length >= MAX_PARTICIPANTS) {
            ws.send(JSON.stringify({ type: 'room-error', message: 'room full' }));
            return;
          }

          const user = findUserById(db, uid);
          if (!user) { // deleted mid-session
            ws.send(JSON.stringify({ type: 'room-error', message: 'account deleted' }));
            ws.close();
            return;
          }
          isAdmin = !!user.is_admin;

          for (const peer of replaced) {
            peer.send(JSON.stringify({ type: 'kicked', by: null, reason: 'replaced' }));
            participants.delete(peer);
          }

          participants.set(ws, { nickname, uid, muted: false, isAdmin });

          ws.send(JSON.stringify({
            type: 'entered-room',
            participants: getParticipantList(),
            screenShare: activeScreenShare,
          }));
          broadcastPresence({ type: 'user-joined', nickname, uid, isAdmin }, ws);
          break;
        }

        case 'leave-room': {
          if (!authed || !participants.has(ws)) return;
          participants.delete(ws);
          // Exclude the leaver: their client drops itself from the roster.
          broadcastPresence({ type: 'user-left', nickname }, ws);
          break;
        }

        case 'mute': {
          if (!participants.has(ws)) return;
          const p = participants.get(ws);
          if (p) {
            p.muted = !p.muted;
            const eventType = p.muted ? 'user-muted' : 'user-unmuted';
            // Send to all participants (including sender for confirmation)
            broadcastPresence({ type: eventType, nickname });
          }
          break;
        }

        case 'screen-start': {
          if (!participants.has(ws)) return;
          activeScreenShare = { nickname, hasAudio: !!msg.hasAudio, codec: 'h264' };
          broadcastPresence({ type: 'screen-started', nickname, hasAudio: !!msg.hasAudio, codec: 'h264' }, ws);
          break;
        }

        case 'screen-stop': {
          if (!participants.has(ws)) return;
          activeScreenShare = null;
          broadcastPresence({ type: 'screen-stopped', nickname }, ws);
          break;
        }

        case 'screen': {
          if (!participants.has(ws)) return;
          broadcastRoom({ type: 'screen', from: nickname, data: msg.data }, ws);
          break;
        }

        case 'speaking': {
          if (!participants.has(ws)) return;
          broadcastRoom({ type: 'speaking', from: nickname }, ws);
          break;
        }

        case 'ping': {
          ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
          break;
        }

        case 'latency': {
          if (!participants.has(ws)) return;
          const entry = participants.get(ws);
          if (entry) {
            entry.latency = msg.value;
            broadcastRoom({ type: 'latency-update', nickname, value: msg.value });
          }
          break;
        }

        case 'room-chat': {
          if (!authed) return;
          const text = validChatText(msg.text);
          if (!text) {
            ws.send(JSON.stringify({ type: 'chat-error', message: 'message must be 1-1000 characters' }));
            return;
          }
          const row = insertRoomMessage(db, { uid, nickname, text });
          broadcastPresence({ type: 'room-chat-message', id: row.id, uid, nickname, text, created_at: row.created_at });
          break;
        }

        case 'dm-send': {
          if (!authed) return;
          const text = validChatText(msg.text);
          if (!text) {
            ws.send(JSON.stringify({ type: 'chat-error', message: 'message must be 1-1000 characters' }));
            return;
          }
          const peer = typeof msg.to === 'string' ? findUserByNickname(db, msg.to.trim()) : null;
          if (!peer) {
            ws.send(JSON.stringify({ type: 'chat-error', message: 'no such user' }));
            return;
          }
          if (peer.id === uid) {
            ws.send(JSON.stringify({ type: 'chat-error', message: 'you cannot message yourself' }));
            return;
          }
          const row = insertDmMessage(db, { fromUid: uid, toUid: peer.id, text });
          sendToUid(peer.id, {
            type: 'dm-message',
            id: row.id,
            from_uid: uid,
            from: nickname,
            to_uid: peer.id,
            text,
            created_at: row.created_at,
          });
          // Recipient has a live socket? sendToUid handled it. Otherwise push.
          notifyDm(peer.id, { fromUid: uid, fromNickname: nickname, text });
          ws.send(JSON.stringify({
            type: 'dm-sent',
            id: row.id,
            to_uid: peer.id,
            to: peer.nickname,
            text,
            created_at: row.created_at,
          }));
          break;
        }

        case 'dm-delivered': {
          if (!authed) return;
          const ids = Array.isArray(msg.ids) ? msg.ids.filter((x) => Number.isInteger(x)) : [];
          if (!ids.length) return;
          const updated = markDmDelivered(db, ids);
          for (const fromUid of new Set(updated.map((r) => r.fromUid))) {
            sendToUid(fromUid, {
              type: 'dm-delivered',
              ids: updated.filter((r) => r.fromUid === fromUid).map((r) => r.id),
            });
          }
          break;
        }

        case 'dm-read': {
          if (!authed) return;
          const peerUid = Number.isInteger(msg.peer) ? msg.peer : null;
          const lastId = Number.isInteger(msg.lastId) ? msg.lastId : 0;
          if (!peerUid || lastId <= 0) return;
          setDmWatermark(db, uid, peerUid, lastId);
          sendToUid(peerUid, { type: 'dm-read', peer: uid, lastId });
          break;
        }

        case 'room-read': {
          if (!authed) return;
          if (!Number.isInteger(msg.lastId) || msg.lastId <= 0) return;
          setRoomWatermark(db, uid, msg.lastId);
          break;
        }
      }
    });

    ws.on('close', () => {
      if (!authed) return;

      if (participants.delete(ws)) {
        // Departure announced only if nobody else holds the nickname (a
        // reconnect may have taken it over).
        let stillPresent = false;
        for (const [, q] of participants) {
          if (q.nickname === nickname) {
            stillPresent = true;
            break;
          }
        }
        if (!stillPresent) broadcastPresence({ type: 'user-left', nickname });
      }

      authedSockets.delete(ws);
      const set = uidToSockets.get(uid);
      if (set) {
        set.delete(ws);
        if (set.size === 0) uidToSockets.delete(uid);
      }
      // The online list only changes when a user's last socket is gone.
      if (!uidToSockets.has(uid)) {
        broadcastPresence({ type: 'online', users: getOnlineList() });
      }
    });
  });

  return { server, wss, app };
}

app.createServer = createServer;

if (require.main === module) {
  const port = parseInt(process.env.PORT, 10) || 3001;
  createServer(port);
}

module.exports = app;
