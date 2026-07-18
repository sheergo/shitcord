const express = require('express');
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');

const app = express();
app.use(express.json());

const SHARED_PASSWORD = process.env.LIVEKIT_SHARED_PASSWORD;

// POST /api/join — validate password, issue simple JWT
app.post('/api/join', (req, res) => {
  const { password, nickname } = req.body;

  if (!password || typeof password !== 'string') {
    return res.status(400).json({ error: 'password is required' });
  }
  if (!nickname || typeof nickname !== 'string' || nickname.trim().length === 0) {
    return res.status(400).json({ error: 'nickname is required' });
  }

  if (password !== SHARED_PASSWORD) {
    return res.status(401).json({ error: 'wrong password' });
  }

  const token = jwt.sign(
    { nickname: nickname.trim(), room: 'lobby' },
    SHARED_PASSWORD,
    { expiresIn: '24h' }
  );

  res.json({ token });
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
            const payload = jwt.verify(msg.token, SHARED_PASSWORD);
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
