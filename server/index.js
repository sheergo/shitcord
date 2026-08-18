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
// Behind nginx every request arrives with req.ip=127.0.0.1; trusting the
// loopback proxy lets X-Forwarded-For (set in nginx.conf) restore real IPs
// so the rate limiter stays per-IP instead of one global bucket.
app.set('trust proxy', 'loopback');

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

// ---- WebSocket relay ----
const participants = new Map(); // Map<WebSocket, { nickname, muted, latency }>
let activeScreenShare = null;   // { nickname, hasAudio, codec } or null
const MAX_PARTICIPANTS = 5;

function getParticipantList() {
  return Array.from(participants.values()).map((p) => ({
    nickname: p.nickname,
    muted: p.muted,
    latency: p.latency || null,
  }));
}

function broadcast(message, excludeWs = null) {
  const data = JSON.stringify(message);
  for (const [ws] of participants) {
    if (ws !== excludeWs && ws.readyState === 1) {
      ws.send(data);
    }
  }
}

function createServer(port) {
  const server = app.listen(port, () => {
    if (require.main === module) {
      console.log(`Auth server listening on port ${port}`);
    }
  });

  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    let joined = false;
    let nickname = null;

    ws.on('message', (raw, isBinary) => {
      // Binary = audio data. Relay directly with nickname prefix.
      if (isBinary) {
        if (!joined) return;
        const nickBytes = Buffer.from(nickname, 'utf-8');
        const header = Buffer.allocUnsafe(2);
        header.writeUInt16LE(nickBytes.length, 0);
        const packet = Buffer.concat([header, nickBytes, raw]);
        for (const [peer] of participants) {
          if (peer !== ws && peer.readyState === 1) {
            peer.send(packet);
          }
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
          if (!msg.token || typeof msg.token !== 'string') {
            ws.send(JSON.stringify({ type: 'error', message: 'token required' }));
            ws.close();
            return;
          }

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

          if (participants.size >= MAX_PARTICIPANTS) {
            ws.send(JSON.stringify({ type: 'error', message: 'room full' }));
            ws.close();
            return;
          }

          // Reject duplicate nicknames
          for (const [, p] of participants) {
            if (p.nickname === nickname) {
              ws.send(
                JSON.stringify({ type: 'error', message: 'nickname taken' }),
              );
              ws.close();
              return;
            }
          }

          participants.set(ws, { nickname, muted: false });
          joined = true;

          // Send current participant list to the joiner
          ws.send(
            JSON.stringify({
              type: 'joined',
              participants: getParticipantList(),
              screenShare: activeScreenShare, // tell late joiner about active share
            }),
          );

          // Broadcast new participant to others
          broadcast({ type: 'user-joined', nickname }, ws);
          break;
        }

        case 'mute': {
          if (!joined) return;
          const p = participants.get(ws);
          if (p) {
            p.muted = !p.muted;
            const eventType = p.muted ? 'user-muted' : 'user-unmuted';
            // Send to all participants (including sender for confirmation)
            broadcast({ type: eventType, nickname });
          }
          break;
        }

        case 'screen-start': {
          if (!joined) return;
          activeScreenShare = { nickname, hasAudio: !!msg.hasAudio, codec: 'h264' };
          broadcast({ type: 'screen-started', nickname, hasAudio: !!msg.hasAudio, codec: 'h264' }, ws);
          break;
        }

        case 'screen-stop': {
          if (!joined) return;
          activeScreenShare = null;
          broadcast({ type: 'screen-stopped', nickname }, ws);
          break;
        }

        case 'screen': {
          if (!joined) return;
          broadcast({ type: 'screen', from: nickname, data: msg.data }, ws);
          break;
        }

        case 'speaking': {
          if (!joined) return;
          broadcast({ type: 'speaking', from: nickname }, ws);
          break;
        }

        case 'ping': {
          ws.send(JSON.stringify({ type: 'pong', timestamp: msg.timestamp }));
          break;
        }

        case 'latency': {
          if (!joined) return;
          const entry = participants.get(ws);
          if (entry) {
            entry.latency = msg.value;
            broadcast({ type: 'latency-update', nickname, value: msg.value });
          }
          break;
        }
      }
    });

    ws.on('close', () => {
      if (joined && nickname) {
        participants.delete(ws);
        broadcast({ type: 'user-left', nickname });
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
