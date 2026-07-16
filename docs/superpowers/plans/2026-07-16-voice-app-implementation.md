# Voice & Screen Sharing App — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a single-Docker-container voice chat + screen sharing app using LiveKit WebSocket transport, React frontend, and Node.js auth server.

**Architecture:** Single Alpine container running 3 processes via supervisord — nginx (TLS proxy + static file serving), Node.js Express auth server (1 endpoint), and LiveKit SFU (WebSocket-only). All media tunnels over port 443 via a single WebSocket connection. No UDP ports needed.

**Tech Stack:** React 18 + Vite + Tailwind CSS + livekit-client, Node.js + Express + livekit-server-sdk, LiveKit server binary, nginx, supervisord, Docker

## Global Constraints

- Max 5 concurrent participants (enforced by LiveKit config)
- Single port 443 exposed — all traffic (HTTPS, WS, API) over it
- WebSocket transport only — no UDP, no ICE, no TURN/STUN
- No database — shared password via env var, nickname in JWT identity
- Single room ("lobby"), hardcoded
- Voice + screen sharing only — no webcam video
- No user accounts — shared password only

---

## File Structure

```
/
├── Dockerfile                      # Single-container image
├── docker-compose.yml              # One service, port 443
├── supervisord.conf                # Manages nginx, node, livekit
├── .env.example                    # Template for secrets
├── livekit.yaml                    # LiveKit SFU config (WS-only)
├── nginx/
│   └── nginx.conf                  # TLS + routing (/ws, /api, /)
├── server/
│   ├── package.json
│   ├── index.js                    # Express: POST /api/join
│   └── index.test.js               # Jest + supertest
├── client/
│   ├── package.json
│   ├── vite.config.js
│   ├── tailwind.config.js
│   ├── postcss.config.js
│   ├── index.html
│   └── src/
│       ├── main.jsx                # React entry
│       ├── index.css               # Tailwind directives
│       ├── App.jsx                 # State router: join vs room
│       ├── JoinForm.jsx            # Password + nickname form
│       ├── Room.jsx                # Main room shell
│       ├── ScreenShareViewer.jsx   # Screen video + placeholder
│       ├── ParticipantList.jsx     # Participant tiles
│       ├── Controls.jsx            # Mute, share, leave buttons
│       └── hooks/
│           └── useRoom.js          # LiveKit connection + state
└── docs/
    └── superpowers/
        ├── specs/
        │   └── 2026-07-16-voice-app-design.md
        └── plans/
            └── 2026-07-16-voice-app-implementation.md
```

---

### Task 1: Project scaffolding — config files

**Files:**
- Create: `Dockerfile`
- Create: `docker-compose.yml`
- Create: `supervisord.conf`
- Create: `.env.example`
- Create: `livekit.yaml`
- Create: `nginx/nginx.conf`

**Interfaces:**
- Consumes: nothing (first task)
- Produces: all config files other tasks build against
  - `nginx/nginx.conf` — routes `/ws` → `localhost:7880`, `/api` → `localhost:3001`, `/*` → static files
  - `livekit.yaml` — `port: 7880`, `port_range_start: 0`, `port_range_end: 0`, `node_ip: localhost`
  - `Dockerfile` — Alpine 3.20, installs nginx + node + supervisor + livekit, copies configs and built assets
  - `supervisord.conf` — 3 programs: livekit, auth, nginx
  - `docker-compose.yml` — single service, port 443, mounts `./ssl` and `.env`
  - `.env.example` — documents required env vars

- [ ] **Step 1: Create `nginx/nginx.conf`**

```bash
mkdir -p nginx
```

```nginx
server {
    listen 443 ssl;
    ssl_certificate /etc/nginx/ssl/cert.pem;
    ssl_certificate_key /etc/nginx/ssl/key.pem;

    location /ws {
        proxy_pass http://localhost:7880;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 86400s;
    }

    location /api/ {
        proxy_pass http://localhost:3001/;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location / {
        root /usr/share/nginx/html;
        try_files $uri /index.html;
    }
}
```

- [ ] **Step 2: Create `livekit.yaml`**

```yaml
port: 7880
rtc:
  port_range_start: 0
  port_range_end: 0
  node_ip: localhost
audio:
  active_red_encoding: true
processing:
  filters:
    - type: rnnoise
      channels: all
room:
  enabled: true
  max_participants: 5
```

- [ ] **Step 3: Create `supervisord.conf`**

```ini
[supervisord]
nodaemon=true
logfile=/dev/stdout
pidfile=/tmp/supervisord.pid

[program:livekit]
command=livekit-server --config /etc/livekit.yaml
autorestart=true
stdout_logfile=/dev/stdout
stderr_logfile=/dev/stderr
priority=10

[program:auth]
command=node /app/server/index.js
autorestart=true
stdout_logfile=/dev/stdout
stderr_logfile=/dev/stderr
priority=20

[program:nginx]
command=nginx -g "daemon off;"
autorestart=true
stdout_logfile=/dev/stdout
stderr_logfile=/dev/stderr
priority=30
```

- [ ] **Step 4: Create `Dockerfile`**

```dockerfile
FROM alpine:3.20

RUN apk add --no-cache \
    nginx \
    nodejs \
    npm \
    supervisor \
    curl \
    && curl -sSL https://get.livekit.io | bash

# Auth server
COPY server/ /app/server/
WORKDIR /app/server
RUN npm install --production

# React SPA (pre-built — expects client/dist/ to exist)
COPY client/dist/ /usr/share/nginx/html/

# Configs
COPY nginx/nginx.conf /etc/nginx/http.d/default.conf
COPY livekit.yaml /etc/livekit.yaml
COPY supervisord.conf /etc/supervisord.conf

EXPOSE 443
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
```

- [ ] **Step 5: Create `docker-compose.yml`**

```yaml
services:
  voxroom:
    build: .
    ports:
      - "443:443"
    volumes:
      - ./ssl:/etc/nginx/ssl:ro
    env_file:
      - .env
    restart: unless-stopped
```

- [ ] **Step 6: Create `.env.example`**

```bash
# LiveKit keys — format: "key1:secret1"
# Generate with: livekit-server generate-keys
LIVEKIT_KEYS=devkey:secretsecretsecretsecretsecret

# Auth server uses these to sign JWTs
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secretsecretsecretsecretsecret
LIVEKIT_URL=http://localhost:7880

# Shared password anyone can use to join
LIVEKIT_SHARED_PASSWORD=myroompassword123
PORT=3001
```

- [ ] **Step 7: Verify directory structure**

Run: `find . -type f | sort`
Expected output includes all 7 new files.

- [ ] **Step 8: Commit**

```bash
git add Dockerfile docker-compose.yml supervisord.conf .env.example livekit.yaml nginx/
git commit -m "feat: add project scaffolding (Docker, LiveKit, nginx, supervisor configs)"
```

---

### Task 2: Auth server

**Files:**
- Create: `server/package.json`
- Create: `server/index.js`
- Create: `server/index.test.js`

**Interfaces:**
- Consumes: `.env` vars: `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL`, `LIVEKIT_SHARED_PASSWORD`, `PORT`
- Produces:
  - `POST /api/join` — body `{ password: string, nickname: string }` → `{ token: string }` | `{ error: string }` (401/400)
  - `GET /api/health` → `{ status: "ok" }`

- [ ] **Step 1: Write the auth server tests**

Create `server/package.json`:

```json
{
  "name": "voxroom-auth",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "test": "jest --forceExit",
    "start": "node index.js"
  },
  "dependencies": {
    "express": "^4.21.0",
    "livekit-server-sdk": "^2.8.0"
  },
  "devDependencies": {
    "jest": "^29.7.0",
    "supertest": "^7.0.0"
  }
}
```

Create `server/index.test.js`:

```js
const request = require('supertest');

// Set env before requiring the server
process.env.LIVEKIT_API_KEY = 'testkey';
process.env.LIVEKIT_API_SECRET = 'testsecrettestsecret12'; // >= 16 chars
process.env.LIVEKIT_URL = 'http://localhost:7880';
process.env.LIVEKIT_SHARED_PASSWORD = 'roompass';

let app;

beforeAll(() => {
  app = require('./index.js');
});

describe('POST /api/join', () => {
  it('returns 400 when password is missing', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ nickname: 'alice' })
      .expect(400);

    expect(res.body.error).toMatch(/password/);
  });

  it('returns 400 when nickname is missing', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ password: 'roompass' })
      .expect(400);

    expect(res.body.error).toMatch(/nickname/);
  });

  it('returns 401 for wrong password', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ password: 'wrongpass', nickname: 'alice' })
      .expect(401);

    expect(res.body.error).toMatch(/password/);
  });

  it('returns 200 with token for correct password', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ password: 'roompass', nickname: 'alice' })
      .expect(200);

    expect(res.body.token).toBeDefined();
    expect(typeof res.body.token).toBe('string');
    expect(res.body.token.split('.').length).toBe(3); // JWT has 3 parts
  });
});

describe('GET /api/health', () => {
  it('returns ok', async () => {
    const res = await request(app)
      .get('/api/health')
      .expect(200);

    expect(res.body.status).toBe('ok');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd server && npm install && npm test`
Expected: All tests FAIL (server not implemented yet)

- [ ] **Step 3: Implement the auth server**

Create `server/index.js`:

```js
const express = require('express');
const { AccessToken } = require('livekit-server-sdk');

const app = express();
app.use(express.json());

const SHARED_PASSWORD = process.env.LIVEKIT_SHARED_PASSWORD;
const API_KEY = process.env.LIVEKIT_API_KEY;
const API_SECRET = process.env.LIVEKIT_API_SECRET;

// POST /api/join — validate password, issue LiveKit JWT
app.post('/api/join', (req, res) => {
  const { password, nickname } = req.body;

  if (!password || typeof password !== 'string') {
    return res.status(400).json({ error: 'Password is required' });
  }
  if (!nickname || typeof nickname !== 'string' || nickname.trim().length === 0) {
    return res.status(400).json({ error: 'Nickname is required' });
  }

  if (password !== SHARED_PASSWORD) {
    return res.status(401).json({ error: 'Wrong password' });
  }

  const identity = Buffer.from(nickname.trim()).toString('base64url');

  const at = new AccessToken(API_KEY, API_SECRET, {
    identity,
    ttl: '24h',
  });

  at.addGrant({
    room: 'lobby',
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
  });

  const token = at.toJwt();
  res.json({ token });
});

// GET /api/health — Docker healthcheck
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// Export for testing; listen only when run directly
if (require.main === module) {
  const port = parseInt(process.env.PORT, 10) || 3001;
  app.listen(port, () => {
    console.log(`Auth server listening on port ${port}`);
  });
}

module.exports = app;
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd server && npm test`
Expected: All 6 tests PASS

- [ ] **Step 5: Commit**

```bash
git add server/
git commit -m "feat: add auth server (POST /api/join with LiveKit JWT)"
```

---

### Task 3: React project setup (Vite + Tailwind)

**Files:**
- Create: `client/package.json`
- Create: `client/vite.config.js`
- Create: `client/tailwind.config.js`
- Create: `client/postcss.config.js`
- Create: `client/index.html`
- Create: `client/src/main.jsx`
- Create: `client/src/index.css`
- Create: `client/src/App.jsx`

**Interfaces:**
- Consumes: nothing (only depends on configs from Task 1)
- Produces:
  - Vite dev server at `localhost:5173`
  - `App.jsx` renders either `<JoinForm>` or `<Room>` based on whether a token exists
  - `App.jsx` manages `token` state (string | null), persisted to `localStorage('voxroom_token')`
  - Exports: App component with `token` / `setToken` / `clearToken` pattern

- [ ] **Step 1: Create `client/package.json`**

```json
{
  "name": "voxroom-client",
  "private": true,
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "livekit-client": "^2.7.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@vitejs/plugin-react": "^4.3.0",
    "autoprefixer": "^10.4.20",
    "postcss": "^8.4.47",
    "tailwindcss": "^3.4.13",
    "vite": "^5.4.0"
  }
}
```

- [ ] **Step 2: Create `client/vite.config.js`**

```js
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
```

- [ ] **Step 3: Create `client/tailwind.config.js`**

```js
/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {},
  },
  plugins: [],
};
```

- [ ] **Step 4: Create `client/postcss.config.js`**

```js
export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
```

- [ ] **Step 5: Create `client/index.html`**

```html
<!DOCTYPE html>
<html lang="en" class="h-full bg-gray-950 text-white">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>VoxRoom</title>
  </head>
  <body class="h-full">
    <div id="root" class="h-full"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
```

- [ ] **Step 6: Create `client/src/index.css`**

```css
@tailwind base;
@tailwind components;
@tailwind utilities;
```

- [ ] **Step 7: Create `client/src/main.jsx`**

```jsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

- [ ] **Step 8: Create `client/src/App.jsx`**

```jsx
import { useState, useCallback } from 'react';

function getStoredToken() {
  const stored = localStorage.getItem('voxroom_token');
  if (!stored) return null;
  try {
    // Check if JWT is expired (decode payload, check exp)
    const payload = JSON.parse(atob(stored.split('.')[1]));
    if (payload.exp && payload.exp * 1000 < Date.now()) {
      localStorage.removeItem('voxroom_token');
      return null;
    }
    return stored;
  } catch {
    localStorage.removeItem('voxroom_token');
    return null;
  }
}

// Placeholder components — will be replaced in Tasks 4 and 5
function JoinForm({ onJoin }) {
  return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center text-gray-400">JoinForm — Task 4</div>
    </div>
  );
}

function Room({ token, onLeave }) {
  return (
    <div className="flex items-center justify-center h-full">
      <div className="text-center text-gray-400">Room — Task 5</div>
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState(getStoredToken);

  const handleJoin = useCallback((newToken) => {
    localStorage.setItem('voxroom_token', newToken);
    setToken(newToken);
  }, []);

  const handleLeave = useCallback(() => {
    localStorage.removeItem('voxroom_token');
    setToken(null);
  }, []);

  if (!token) {
    return <JoinForm onJoin={handleJoin} />;
  }

  return <Room token={token} onLeave={handleLeave} />;
}
```

- [ ] **Step 9: Install dependencies and verify dev server starts**

Run: `cd client && npm install && npm run build`
Expected: Build succeeds, `client/dist/` created with `index.html` and assets.

- [ ] **Step 10: Commit**

```bash
git add client/
git commit -m "feat: scaffold React project with Vite + Tailwind + App shell"
```

---

### Task 4: Join form

**Files:**
- Modify: `client/src/App.jsx` (replace placeholder JoinForm with real import)
- Create: `client/src/JoinForm.jsx`

**Interfaces:**
- Consumes: `App.jsx` passes `onJoin(token: string): void` prop
- Produces: `JoinForm` component
  - Calls `POST /api/join` with `{ password, nickname }`
  - On success: calls `onJoin(token)`
  - On 401: shows "Wrong password" error
  - On error: shows "Connection error" message
  - Nickname persisted to `localStorage('voxroom_nickname')`, pre-filled on next visit
  - Loading state on button during request

- [ ] **Step 1: Create `client/src/JoinForm.jsx`**

```jsx
import { useState } from 'react';

function getStoredNickname() {
  return localStorage.getItem('voxroom_nickname') || '';
}

export default function JoinForm({ onJoin }) {
  const [nickname, setNickname] = useState(getStoredNickname);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const res = await fetch('/api/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, nickname: nickname.trim() || 'Anonymous' }),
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
    <div className="flex items-center justify-center h-full bg-gray-950">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm bg-gray-900 rounded-xl p-8 space-y-5 shadow-lg border border-gray-800"
      >
        <h1 className="text-2xl font-bold text-center">🎙️ VoxRoom</h1>

        <div>
          <label className="block text-sm text-gray-400 mb-1" htmlFor="nickname">
            Nickname
          </label>
          <input
            id="nickname"
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-white"
            placeholder="How others see you"
            autoComplete="off"
          />
        </div>

        <div>
          <label className="block text-sm text-gray-400 mb-1" htmlFor="password">
            Room password
          </label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 text-white"
            placeholder="Shared room password"
          />
        </div>

        {error && (
          <p className="text-red-400 text-sm text-center bg-red-950/50 py-2 rounded">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg font-semibold transition-colors"
        >
          {loading ? 'Joining...' : 'Join Room'}
        </button>
      </form>
    </div>
  );
}
```

- [ ] **Step 2: Update `client/src/App.jsx` to use real JoinForm**

Replace the placeholder JoinForm function with the import:

At the top of `App.jsx`, replace:
```jsx
function getStoredToken() {
```
with:
```jsx
import JoinForm from './JoinForm';

function getStoredToken() {
```

And delete the placeholder JoinForm function (the 5-line stub).

- [ ] **Step 3: Start auth server and verify join flow**

Terminal 1:
```bash
cd server && LIVEKIT_API_KEY=testkey LIVEKIT_API_SECRET=testsecrettestsecret12 LIVEKIT_SHARED_PASSWORD=roompass npm start
```

Terminal 2:
```bash
curl -s -X POST http://localhost:3001/api/join \
  -H 'Content-Type: application/json' \
  -d '{"password":"roompass","nickname":"alice"}' | python3 -m json.tool
```
Expected: JSON with `token` field (a JWT string).

```bash
curl -s -X POST http://localhost:3001/api/join \
  -H 'Content-Type: application/json' \
  -d '{"password":"wrong","nickname":"alice"}'
```
Expected: `{"error":"Wrong password"}`

- [ ] **Step 4: Verify Vite dev server proxies API correctly**

Terminal 1: auth server still running on 3001
Terminal 2:
```bash
cd client && npm run dev
```

Visit `http://localhost:5173` — the join form should render. Open DevTools Network tab, submit the form with correct password (roompass), verify POST to `/api/join` returns 200 with a token, and the view transitions.

- [ ] **Step 5: Commit**

```bash
git add client/src/JoinForm.jsx client/src/App.jsx
git commit -m "feat: add join form with password auth and nickname persistence"
```

---

### Task 5: Room — LiveKit connection + audio + participants

**Files:**
- Create: `client/src/hooks/useRoom.js`
- Create: `client/src/Room.jsx`
- Create: `client/src/ParticipantList.jsx`
- Create: `client/src/Controls.jsx`
- Modify: `client/src/App.jsx` (replace placeholder Room with real import)

**Interfaces:**
- Consumes:
  - `token` (string) — LiveKit JWT from auth
  - `onLeave` (function) — called when user clicks Leave
- Produces:
  - `useRoom(token)` — custom hook returning:
    - `participants: Array<{ identity: string, isSpeaking: boolean, isMuted: boolean, isLocal: boolean }>`
    - `isMuted: boolean`
    - `toggleMute(): void`
    - `connectionState: 'connecting' | 'connected' | 'disconnected' | 'error'`
    - `connectionError: string | null`
    - `leaveRoom(): void`
  - `Room` component — renders ParticipantList + Controls
  - `ParticipantList` — tile per participant with speak glow + mute icon
  - `Controls` — mute button + placeholder for screen share (Task 6) + leave button

- [ ] **Step 1: Create `client/src/hooks/useRoom.js`**

```js
import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Room,
  RoomEvent,
  ConnectionState,
  Track,
} from 'livekit-client';

export default function useRoom(token) {
  const [participants, setParticipants] = useState([]);
  const [isMuted, setIsMuted] = useState(false);
  const [connectionState, setConnectionState] = useState('connecting');
  const [connectionError, setConnectionError] = useState(null);
  const roomRef = useRef(null);
  const audioTrackRef = useRef(null);

  // Build participant list from room state
  const buildParticipants = useCallback((room) => {
    const list = [];

    // Local participant
    const local = room.localParticipant;
    const localAudioPub = local.getTrackPublication('microphone');
    list.push({
      identity: local.identity
        ? Buffer.from(local.identity, 'base64url').toString('utf-8')
        : 'You',
      isSpeaking: local.isSpeaking,
      isMuted: localAudioPub ? localAudioPub.isMuted : false,
      isLocal: true,
    });

    // Remote participants
    room.remoteParticipants.forEach((participant) => {
      const audioPub = participant.getTrackPublication('microphone');
      list.push({
        identity: participant.identity
          ? Buffer.from(participant.identity, 'base64url').toString('utf-8')
          : 'Unknown',
        isSpeaking: participant.isSpeaking,
        isMuted: audioPub ? audioPub.isMuted : true,
        isLocal: false,
      });
    });

    setParticipants(list);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const room = new Room({
      adaptiveStream: true,
      dynacast: false,
    });
    roomRef.current = room;

    async function connect() {
      try {
        setConnectionState('connecting');

        // Connect via WebSocket transport through nginx proxy
        const wsUrl = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`;
        await room.connect(wsUrl, token);

        if (cancelled) return;

        // Publish microphone with browser noise suppression
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            noiseSuppression: true,
            echoCancellation: true,
            autoGainControl: true,
            sampleRate: 48000,
            channelCount: 1,
          },
        });

        // Create and publish audio track
        const track = stream.getAudioTracks()[0];
        const publication = await room.localParticipant.publishTrack(track, {
          name: 'microphone',
        });
        audioTrackRef.current = publication;

        if (cancelled) return;
        setConnectionState('connected');
        buildParticipants(room);
      } catch (err) {
        if (!cancelled) {
          setConnectionState('error');
          setConnectionError(err.message || 'Connection failed');
        }
      }
    }

    connect();

    // Event listeners
    const onStateChange = () => buildParticipants(room);
    const onDisconnected = () => {
      if (!cancelled) setConnectionState('disconnected');
    };

    room
      .on(RoomEvent.ParticipantConnected, onStateChange)
      .on(RoomEvent.ParticipantDisconnected, onStateChange)
      .on(RoomEvent.TrackPublished, onStateChange)
      .on(RoomEvent.TrackUnpublished, onStateChange)
      .on(RoomEvent.TrackMuted, onStateChange)
      .on(RoomEvent.TrackUnmuted, onStateChange)
      .on(RoomEvent.LocalTrackPublished, onStateChange)
      .on(RoomEvent.ActiveSpeakersChanged, onStateChange)
      .on(RoomEvent.Disconnected, onDisconnected);

    // Poll for speaking indicators (Room.isSpeaking updates frequently)
    const interval = setInterval(() => {
      if (!cancelled && room.state === ConnectionState.Connected) {
        buildParticipants(room);
      }
    }, 500);

    return () => {
      cancelled = true;
      clearInterval(interval);
      room.disconnect(true);
    };
  }, [token, buildParticipants]);

  const toggleMute = useCallback(() => {
    if (audioTrackRef.current) {
      if (audioTrackRef.current.isMuted) {
        audioTrackRef.current.track.unmute();
        audioTrackRef.current.setMuted(false);
        setIsMuted(false);
      } else {
        audioTrackRef.current.track.mute();
        audioTrackRef.current.setMuted(true);
        setIsMuted(true);
      }
    }
  }, []);

  const leaveRoom = useCallback(() => {
    if (roomRef.current) {
      roomRef.current.disconnect(true);
    }
  }, []);

  return {
    participants,
    isMuted,
    toggleMute,
    connectionState,
    connectionError,
    leaveRoom,
    roomRef,
  };
}
```

- [ ] **Step 2: Create `client/src/ParticipantList.jsx`**

```jsx
export default function ParticipantList({ participants }) {
  if (participants.length === 0) {
    return (
      <div className="text-gray-500 text-sm text-center py-4">
        No one here yet
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
        Connected · {participants.length}
      </h3>
      {participants.map((p) => (
        <div
          key={p.identity}
          className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${
            p.isSpeaking
              ? 'bg-green-950/50 ring-1 ring-green-500/50'
              : 'bg-gray-800/50'
          }`}
        >
          <span className="text-lg">
            {p.isMuted ? '🔇' : p.isSpeaking ? '🟢' : '🎤'}
          </span>
          <span className="flex-1 truncate">
            {p.identity}
            {p.isLocal ? ' (you)' : ''}
          </span>
          {p.isMuted && (
            <span className="text-xs text-gray-500">muted</span>
          )}
        </div>
      ))}
    </div>
  );
}
```

- [ ] **Step 3: Create `client/src/Controls.jsx`**

```jsx
export default function Controls({ isMuted, onToggleMute, onShareScreen, isSharing, onLeave }) {
  return (
    <div className="flex items-center justify-center gap-4 py-4 px-4 bg-gray-900 border-t border-gray-800">
      <button
        onClick={onToggleMute}
        className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
          isMuted
            ? 'bg-red-600 hover:bg-red-500'
            : 'bg-gray-700 hover:bg-gray-600'
        }`}
        title={isMuted ? 'Unmute' : 'Mute'}
      >
        {isMuted ? '🔇' : '🎤'} {isMuted ? 'Unmute' : 'Mute'}
      </button>

      <button
        onClick={onShareScreen}
        className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
          isSharing
            ? 'bg-green-700 hover:bg-green-600'
            : 'bg-gray-700 hover:bg-gray-600'
        }`}
        title={isSharing ? 'Stop Sharing' : 'Share Screen'}
      >
        📺 {isSharing ? 'Stop' : 'Share Screen'}
      </button>

      <button
        onClick={onLeave}
        className="flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-gray-700 hover:bg-red-600 transition-colors"
        title="Leave room"
      >
        🚪 Leave
      </button>
    </div>
  );
}
```

- [ ] **Step 4: Create `client/src/Room.jsx`**

```jsx
import { useState, useCallback } from 'react';
import useRoom from './hooks/useRoom';
import ParticipantList from './ParticipantList';
import Controls from './Controls';

// Placeholder — replaced in Task 6
function ScreenShareViewer() {
  return (
    <div className="flex-1 flex items-center justify-center bg-gray-900 rounded-lg m-4 border border-gray-800">
      <p className="text-gray-500 text-sm">Screen sharing will appear here</p>
    </div>
  );
}

export default function Room({ token, onLeave }) {
  const {
    participants,
    isMuted,
    toggleMute,
    connectionState,
    connectionError,
    leaveRoom,
    roomRef,
  } = useRoom(token);

  // Screen share state (placeholder — Task 6)
  const [isSharing, setIsSharing] = useState(false);
  const handleShareScreen = useCallback(() => {
    setIsSharing((prev) => !prev);
  }, []);

  const handleLeave = useCallback(() => {
    leaveRoom();
    onLeave();
  }, [leaveRoom, onLeave]);

  if (connectionState === 'connecting') {
    return (
      <div className="flex items-center justify-center h-full bg-gray-950">
        <div className="text-center">
          <div className="animate-spin text-4xl mb-4">⏳</div>
          <p className="text-gray-400">Connecting to room...</p>
        </div>
      </div>
    );
  }

  if (connectionState === 'error') {
    return (
      <div className="flex items-center justify-center h-full bg-gray-950">
        <div className="text-center max-w-sm">
          <p className="text-red-400 text-lg mb-2">Connection failed</p>
          <p className="text-gray-500 text-sm mb-4">{connectionError}</p>
          <button
            onClick={handleLeave}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 rounded-lg"
          >
            Back to login
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-gray-950">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-gray-900 border-b border-gray-800">
        <div className="flex items-center gap-2">
          <span className="text-green-400 text-lg">🟢</span>
          <span className="font-semibold">Lobby</span>
          <span className="text-gray-500 text-sm">· {participants.length} connected</span>
        </div>
      </div>

      {/* Main area: screen share + sidebar */}
      <div className="flex-1 flex overflow-hidden">
        {/* Screen share area */}
        <ScreenShareViewer />

        {/* Sidebar */}
        <div className="w-56 p-3 border-l border-gray-800 overflow-y-auto flex-shrink-0">
          <ParticipantList participants={participants} />
        </div>
      </div>

      {/* Controls bar */}
      <Controls
        isMuted={isMuted}
        onToggleMute={toggleMute}
        onShareScreen={handleShareScreen}
        isSharing={isSharing}
        onLeave={handleLeave}
      />
    </div>
  );
}
```

- [ ] **Step 5: Update `client/src/App.jsx` to use real Room**

Replace the placeholder Room function with the import at the top:
```jsx
import Room from './Room';
```

Delete the placeholder Room function (the 5-line stub).

- [ ] **Step 6: Build and verify**

```bash
cd client && npm run build
```

Expected: Build succeeds with no errors.

- [ ] **Step 7: Commit**

```bash
git add client/src/hooks/useRoom.js client/src/Room.jsx client/src/ParticipantList.jsx client/src/Controls.jsx client/src/App.jsx
git commit -m "feat: add room with LiveKit audio connection, participants, and controls"
```

---

### Task 6: Screen sharing

**Files:**
- Create: `client/src/ScreenShareViewer.jsx`
- Modify: `client/src/hooks/useRoom.js` (add screen sharing state + methods)
- Modify: `client/src/Room.jsx` (wire up screen sharing, replace placeholder)
- Modify: `client/src/Controls.jsx` (already has screen share button — no changes needed)

**Interfaces:**
- Consumes: `roomRef` from useRoom, `isSharing` / `setIsSharing` from Room
- Produces:
  - `useRoom` gains:
    - `screenTrack: MediaStreamTrack | null` — active screen track being viewed (from any participant)
    - `isSharingScreen: boolean` — local user is sharing
    - `startScreenShare(): Promise<void>` — publish display media
    - `stopScreenShare(): void` — unpublish screen track
  - `ScreenShareViewer` — renders `<video>` with screen track, or placeholder

- [ ] **Step 1: Add screen sharing to `client/src/hooks/useRoom.js`**

Add these state declarations after the existing `useState` calls at the top of the hook (after `const audioTrackRef = useRef(null);`):

```js
const [screenTrack, setScreenTrack] = useState(null);
const [isSharingScreen, setIsSharingScreen] = useState(false);
const screenTrackRef = useRef(null);
const screenStreamRef = useRef(null);
```

Add these callbacks before the `return` statement (after `leaveRoom`):

```js
const startScreenShare = useCallback(async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
    });
    screenStreamRef.current = stream;

    const track = stream.getVideoTracks()[0];

    // Stop sharing when user clicks browser's "Stop sharing" button
    track.addEventListener('ended', () => {
      stopScreenShare();
    });

    const publication = await roomRef.current.localParticipant.publishTrack(
      track,
      { name: 'screen', source: Track.Source.ScreenShare }
    );
    screenTrackRef.current = publication;
    setIsSharingScreen(true);
  } catch (err) {
    // User cancelled the screen picker — not an error
    if (err.name !== 'AbortError') {
      console.error('Screen share failed:', err);
    }
  }
}, []);

const stopScreenShare = useCallback(() => {
  if (screenTrackRef.current) {
    screenTrackRef.current.track?.stop();
    roomRef.current.localParticipant.unpublishTrack(screenTrackRef.current.track);
    screenTrackRef.current = null;
  }
  if (screenStreamRef.current) {
    screenStreamRef.current.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
  }
  setIsSharingScreen(false);
}, []);
```

Add screen track subscription — inside the `useEffect`, after the `connect()` call, in the event listener setup section (after the `on(RoomEvent.ActiveSpeakersChanged, ...)` line), add:

```js
// Subscribe to remote screen tracks (single active stream — last one wins)
const handleTrackSubscribed = (track, publication, _participant) => {
  if (track.kind === 'video' && publication.source === Track.Source.ScreenShare) {
    setScreenTrack(track);
  }
};
const handleTrackUnsubscribed = (track, publication) => {
  if (track.kind === 'video' && publication.source === Track.Source.ScreenShare) {
    setScreenTrack(null);
  }
};
room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
room.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
```

Add cleanup in the effect's return function — after `room.disconnect(true)`:

```js
if (screenStreamRef.current) {
  screenStreamRef.current.getTracks().forEach((t) => t.stop());
}
```

Update the return object to include the new fields:

```js
return {
  participants,
  isMuted,
  toggleMute,
  connectionState,
  connectionError,
  leaveRoom,
  roomRef,
  screenTrack,
  isSharingScreen,
  startScreenShare,
  stopScreenShare,
};
```

- [ ] **Step 2: Create `client/src/ScreenShareViewer.jsx`**

```jsx
import { useEffect, useRef } from 'react';

export default function ScreenShareViewer({ screenTrack }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (screenTrack && videoEl) {
      screenTrack.attach(videoEl);
      return () => {
        screenTrack.detach(videoEl);
      };
    }
  }, [screenTrack]);

  if (!screenTrack) {
    return (
      <div className="flex-1 flex items-center justify-center bg-gray-900 rounded-lg m-4 border border-gray-800">
        <div className="text-center">
          <p className="text-5xl mb-3">📺</p>
          <p className="text-gray-500 text-sm">No one is sharing their screen</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 m-4 rounded-lg overflow-hidden bg-black border border-gray-800">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        className="w-full h-full object-contain"
      />
    </div>
  );
}
```

- [ ] **Step 3: Update `client/src/Room.jsx` to wire screen sharing**

Replace the placeholder `ScreenShareViewer` function with the import:

```jsx
import ScreenShareViewer from './ScreenShareViewer';
```

Destructure the new values from `useRoom(token)`:

```js
const {
  participants,
  isMuted,
  toggleMute,
  connectionState,
  connectionError,
  leaveRoom,
  screenTrack,
  isSharingScreen,
  startScreenShare,
  stopScreenShare,
} = useRoom(token);
```

Replace the placeholder `handleShareScreen` and `isSharing` state with:

```jsx
const handleShareScreen = useCallback(() => {
  if (isSharingScreen) {
    stopScreenShare();
  } else {
    startScreenShare();
  }
}, [isSharingScreen, startScreenShare, stopScreenShare]);
```

Update the `ScreenShareViewer` usage to pass the prop:

```jsx
<ScreenShareViewer screenTrack={screenTrack} />
```

Update the `Controls` usage to pass `isSharing={isSharingScreen}`:

```jsx
<Controls
  isMuted={isMuted}
  onToggleMute={toggleMute}
  onShareScreen={handleShareScreen}
  isSharing={isSharingScreen}
  onLeave={handleLeave}
/>
```

Remove the unused `useState` import if `isSharing` was the only state (React is still imported, that's fine).

- [ ] **Step 4: Build and verify**

```bash
cd client && npm run build
```

Expected: Build succeeds with no errors.

- [ ] **Step 5: Commit**

```bash
git add client/src/ScreenShareViewer.jsx client/src/hooks/useRoom.js client/src/Room.jsx
git commit -m "feat: add screen sharing with single-stream takeover"
```

---

### Task 7: Polish — error handling, styling, reconnect

**Files:**
- Modify: `client/src/App.jsx` (auto-rejoin if stored JWT valid)
- Modify: `client/src/JoinForm.jsx` (trim whitespace)
- Modify: `client/src/Room.jsx` (handle disconnection gracefully)
- Modify: `client/src/hooks/useRoom.js` (add disconnected state handling)
- Modify: `client/src/index.css` (scrollbar, smooth transitions)

**Interfaces:**
- Consumes: everything from Tasks 4-6
- Produces: polished UX — disconnection auto-redirect, loading transitions, dark scrollbars

- [ ] **Step 1: Update `client/src/App.jsx` — handle disconnection**

In the `App` component, the `Room` component's `onLeave` already handles going back to join form. But we also need to handle the case where `useRoom` detects an unexpected disconnection (not user-initiated). We expose `connectionState` from the Room — let's pass it up.

Update `Room` to accept an `onDisconnected` callback, and call it when the connection drops. First, update the `App.jsx` `Room` usage:

```jsx
return <Room token={token} onLeave={handleLeave} />;
```

The `Room` component already shows connection errors inline and has a "Back to login" button on error state — that's sufficient. The `handleLeave` from `App` clears the token. When the user clicks "Back to login" or "Leave", it calls `onLeave()` which removes the token and returns to JoinForm.

No changes needed to App.jsx — the existing error/disconnected states in Room handle this.

- [ ] **Step 2: Update `client/src/JoinForm.jsx` — trim nickname whitespace**

The trim is already done in the submit handler (`nickname.trim() || 'Anonymous'`). The input value itself isn't trimmed on blur though. Add an `onBlur` handler to the nickname input:

In the `div` after the nickname input element, find:
```jsx
onChange={(e) => setNickname(e.target.value)}
```

Replace with:
```jsx
onChange={(e) => setNickname(e.target.value)}
onBlur={(e) => setNickname(e.target.value.trim())}
```

- [ ] **Step 3: Update `client/src/index.css` — add scrollbar and transition styles**

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

/* Dark scrollbar */
::-webkit-scrollbar {
  width: 6px;
}
::-webkit-scrollbar-track {
  background: #1f2937;
}
::-webkit-scrollbar-thumb {
  background: #4b5563;
  border-radius: 3px;
}

/* Smooth transitions */
* {
  transition-property: background-color, border-color, opacity;
  transition-duration: 150ms;
}
```

- [ ] **Step 4: Add room leave confirmation (optional safety)**

In `Room.jsx`, update the `handleLeave` to be straightforward — no confirmation dialog needed for a 5-friend app. The existing implementation is fine.

- [ ] **Step 5: Build final client bundle**

```bash
cd client && npm run build
```

Expected: Clean build, no warnings.

- [ ] **Step 6: Commit**

```bash
git add client/src/JoinForm.jsx client/src/index.css
git commit -m "polish: trim nickname on blur, dark scrollbar, smooth transitions"
```

---

### Task 8: End-to-end Docker build & smoke test

**Files:**
- Modify: `.gitignore` (ensure `ssl/`, `.env`, `node_modules/`, `client/dist/` are excluded)
- No new source files — this task is build + verify

- [ ] **Step 1: Update `.gitignore`**

Ensure `.gitignore` has:
```
node_modules/
dist/
.env
ssl/
```

- [ ] **Step 2: Build the React app for production**

```bash
cd client && npm run build
```

Expected: `client/dist/` created with `index.html` + JS/CSS assets.

- [ ] **Step 3: Copy `.env.example` to `.env` for local testing**

```bash
cp .env.example .env
```

- [ ] **Step 4: Generate SSL cert for local testing**

```bash
mkdir -p ssl
openssl req -x509 -newkey rsa:4096 -keyout ssl/key.pem -out ssl/cert.pem -days 365 -nodes -subj "/CN=localhost"
```

Expected: `ssl/cert.pem` and `ssl/key.pem` created.

- [ ] **Step 5: Build Docker image**

```bash
docker compose build
```

Expected: Image builds successfully. If `livekit-server` binary install fails (the `https://get.livekit.io` script), check the LiveKit install docs for the current URL.

- [ ] **Step 6: Start the container**

```bash
docker compose up -d
```

Expected: Container starts. Check logs:
```bash
docker compose logs -f
```
All 3 supervisord programs should show as RUNNING.

- [ ] **Step 7: Smoke test**

With the container running on localhost:443:

1. Open `https://localhost` in browser — accept the self-signed cert warning
2. Should see the VoxRoom join form
3. Enter nickname `testuser`, password `myroompassword123` (from .env)
4. Click "Join Room" — should transition to room view
5. Open a second tab, repeat with nickname `friend`
6. Both tabs should show 2 participants
7. Speak — green speaking indicator should appear on the speaking participant
8. Click "Share Screen" in one tab — share a window → other tab should see it
9. Click "Stop" → screen share should end
10. Click "Mute" → mute icon should appear on participant tile
11. Click "Leave" → should return to join form

- [ ] **Step 8: Clean up local test**

```bash
docker compose down
```

- [ ] **Step 9: Commit**

```bash
git add .gitignore
git commit -m "chore: finalize .gitignore, verify Docker build"
```

---

## Verification Checkpoints

After implementing all tasks, verify against the spec:

1. **Auth**: Wrong password returns 401, correct returns valid JWT, missing fields return 400 ✓
2. **Single port**: Only port 443 exposed, all media via WebSocket ✓
3. **No accounts**: Password only, nickname in localStorage ✓
4. **Voice**: Audio publish/subscribe with mute toggle + speaking indicators ✓
5. **Screen sharing**: Single active stream, takeover on new share ✓
6. **Noise reduction**: Browser `noiseSuppression: true` + LiveKit RNNoise config ✓
7. **Docker**: Single container, `docker compose up` to deploy ✓
8. **SSL**: Self-signed cert mounted into nginx ✓
