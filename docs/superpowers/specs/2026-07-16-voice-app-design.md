# Voice & Screen Sharing App — Design Spec

**Date:** 2026-07-16
**Status:** Draft

---

## Overview

A lightweight, self-hosted browser-based voice chat + screen sharing app for 5 friends. Single room, shared password, no accounts. Packaged as a single Docker container on a VPS behind a port-forwarding proxy. All media (audio + screen) tunnels over a single WebSocket connection on port 443 to bypass NAT/port-mapping issues entirely.

### Constraints

- Max 5 concurrent participants
- Only 3 external ports exposed on VPS (external ports ≠ internal ports)
- VPS sits behind NAT/proxy — internal services cannot see external IP/port mapping
- No account registration — shared password only
- Voice + screen sharing only (no webcam video)
- Browser-based (React)

### Tech Stack

| Component | Technology |
|-----------|------------|
| Media SFU | LiveKit (WebSocket transport mode) |
| Auth server | Node.js (Express, 1 endpoint) |
| Frontend | React + `livekit-client` + `@livekit/components-react` |
| Reverse proxy | nginx (alpine) |
| Styling | Tailwind CSS |
| Deployment | Docker (single container, supervisord) |

---

## 1. Architecture

```
┌──────────────────────────────────────────┐
│           Single Docker container         │
│                                          │
│  supervisord                             │
│    ├── nginx      :443 (TLS)             │
│    ├── node       :3001 (auth endpoint)  │
│    └── livekit    :7880 (SFU, WS)        │
│                                          │
│  All 3 processes share localhost.        │
│  Only nginx listens on host port 443.    │
└──────────────────────────────────────────┘
         │
         │  Port 443
         ▼
   External VPS port

nginx routes:
  /     → React static files
  /api  → localhost:3001 (auth server)
  /ws   → localhost:7880 (LiveKit WebSocket)
```

### How single-port WebSocket transport works

1. Browser loads app from `https://vps.yourdomain.com` (nginx serves React over HTTPS)
2. User submits password + nickname → `POST /api/join`
3. Auth server (Express, same container) validates password, returns LiveKit JWT
4. React app opens `wss://vps.yourdomain.com/ws` (LiveKit WebSocket transport, proxied by nginx to localhost:7880)
5. All audio packets, screen frames, and signaling multiplex over this single WebSocket
6. The browser never discovers internal VPS IPs or ports — it only knows about `vps:443`

No ICE candidates, no TURN/STUN, no UDP ports needed. The WebSocket transport terminates WebRTC tracks server-side inside LiveKit and forwards them over the same WS connection.

### nginx routing

| Path | Proxy target | Purpose |
|------|-------------|---------|
| `/ws` | `localhost:7880` | LiveKit WebSocket transport (with `Upgrade` header support) |
| `/api/*` | `localhost:3001` | Auth endpoint |
| `/*` | Serve React static files | SPA |

---

## 2. Auth & Identity

### Join flow

```
User visits URL
  → Join form: password + nickname
  → POST /api/join  { password, nickname }
  → Server checks password against LIVEKIT_SHARED_PASSWORD env var
      • Wrong → 401 { error: "Wrong password" }
      • Correct → signs LiveKit JWT:
          identity: url-safe-base64(nickname)
          room: "lobby"
          exp: now + 24h
          canPublish: true
          canSubscribe: true
  → Returns { token, participantId }
  → Client stores nickname in localStorage
  → Next visit: nickname pre-filled, if JWT still valid skip password re-entry
```

### Design decisions

- **No database**: Password is an env var. Nickname is encoded in JWT identity. No user table.
- **No sessions**: JWT is the only auth mechanism. Expires after 24h.
- **password change**: Edit `LIVEKIT_SHARED_PASSWORD` in `.env`, rebuild and restart the container. All existing JWTs become invalid.
- **No admin/moderation**: Everyone is equal. Trust model is the shared password.
- **No invite codes**: The URL + password IS the invite.

### Auth server implementation

- Single Express route: `POST /api/join`
- Validates `password` and `nickname` presence → 400 if missing
- Validates password vs env → 401 if wrong
- Signs JWT using `livekit-server-sdk`
- Returns `{ token }`
- Health check at `GET /api/health` for Docker healthcheck

---

## 3. Frontend

### Views/states

| State | Condition | Content |
|-------|-----------|---------|
| Join | No valid JWT in memory/localStorage | Password + nickname form |
| Room | Valid JWT, connected to LiveKit | Voice controls, participants, screen share |
| Error | Connection failure, auth failure | Relevant error message, retry button |

### Join form (`/`)

```
┌──────────────────────────────────┐
│          🎙️ VoxRoom             │
│                                  │
│   Nickname: [_______________]    │  ← pre-filled from localStorage
│   Password: [_______________]    │
│                                  │
│        [ Join Room ]             │
│                                  │
│   ⚠️ Wrong password (if error)  │
└──────────────────────────────────┘
```

### Room (`/room`)

```
┌─────────────────────────────────────────────────────┐
│  🟢 Lobby · 3 connected               [Leave]      │
├───────────────────────┬─────────────────────────────┤
│                       │                             │
│    Screen share       │  Participants               │
│    area               │                             │
│                       │  🟢 You (muted · speaking)  │
│    [No one sharing]   │  🟢 Friend1                 │
│    or                  │  🎤 Friend2 (muted)         │
│    <video>             │                             │
│                       │                             │
├───────────────────────┴─────────────────────────────┤
│   🎤 Mute  ·  📺 Share Screen  ·  🔊 Volume        │
└─────────────────────────────────────────────────────┘
```

### Key interactions

- **Mute toggle**: Local mute via `track.mute()` / `track.unmute()`. Server stops receiving audio. Mute icon shown to others.
- **Speaking indicator**: LiveKit `isSpeaking` → green ring/border on participant. Not push-to-talk.
- **Screen share**: Click "Share Screen" → browser native picker via `getDisplayMedia()` → publish screen track. Button changes to "Stop Sharing".
- **Screen takeover**: When a new participant publishes a screen track, unsubscribe from the old one. Only one screen track active in the room at any time.
- **Leave**: Disconnect from LiveKit, clear JWT from memory (but keep nickname in localStorage), return to join form. JWT remains valid for rejoin within 24h.
- **Reconnection**: On page load, check if stored JWT is still valid → if yes, skip join form and go directly to room.

### Component tree

```
App
├── JoinForm
│   ├── NicknameInput
│   ├── PasswordInput
│   └── JoinButton (with loading/error states)
│
└── Room
    ├── Header (room name, participant count, leave button)
    ├── ScreenShareViewer
    │   ├── ActiveScreenTrack (video element, full-area)
    │   └── NoSharePlaceholder
    ├── ParticipantList
    │   └── ParticipantTile (name, mute icon, speaking ring) × N
    └── Controls
        ├── MuteButton
        ├── ScreenShareButton (toggle publish/stop)
        └── VolumeSlider
```

### LiveKit integration

- Use `livekit-client` for connecting, publishing, subscribing
- Custom hook `useRoom(token)` handles:
  - `connect()` to LiveKit WebSocket URL (`wss://vps/ws`)
  - `createLocalAudioTrack()` + publish to room
  - Subscribe to remote audio tracks → attach to `<audio>` elements
  - Subscribe to remote screen tracks → attach to `<video>` element
  - Track `isSpeaking` events for each participant
  - Handle disconnection, reconnection

### Tailwind CSS

- Utility-first, no component library
- Dark theme by default (similar to Discord)
- Responsive within reason (desktop-focused, but works on mobile browser for quick joins)

---

## 4. Screen Sharing

### Flow

```
Sharer clicks "Share Screen"
  → navigator.mediaDevices.getDisplayMedia({ video: true })
  → Browser shows native screen picker (window/tab/screen)
  → User selects source
  → Track published to LiveKit room as "screen" track
  → SFU forwards to all other participants via WS
  → Subscribers render in <video>
  → User clicks "Stop Sharing" or closes source → track unpublished
```

### Single-stream model

- Only one screen track can be actively shared in the room
- When Participant B starts sharing while Participant A is sharing:
  1. All subscribers unsubscribe from A's screen track
  2. All subscribers subscribe to B's screen track
  3. A's "Share Screen" button reverts to inactive state
- When sharer leaves room (disconnects), screen track auto-removed by LiveKit

### Video constraints

- Resolution: up to 1080p (LiveKit default)
- Codec: VP8 (browser default, good enough for screen content)
- Frame rate: up to 30fps (LiveKit default)
- Bitrate: dynamically managed by LiveKit (~1-2 Mbps typical for 1080p screen)

### Bandwidth estimate

- 1 sharer publishing at ~1.5 Mbps
- 4 viewers receiving at ~1.5 Mbps each = 6 Mbps server egress for screen
- Plus 5 audio streams at ~32-64 kbps each = ~300 kbps server egress for audio
- **Total peak egress: ~6-7 Mbps**

---

## 5. Noise Reduction

### Dual-layer approach

```
Mic → Browser noiseSuppression (Chrome built-in) → Opus encode → WS → LiveKit → RNNoise → Clean audio → Forward
```

### Browser-side (Layer 1)

```js
navigator.mediaDevices.getUserMedia({
  audio: {
    noiseSuppression: true,     // Chrome/V8 denoiser
    echoCancellation: true,     // Speaker echo removal
    autoGainControl: true,      // Level normalization
    sampleRate: 48000,
    channelCount: 1,            // Mono voice
  }
})
```

- Zero server cost, runs before encode
- Chrome's denoiser is production-grade (same tech Discord voice used for years)
- This alone handles 90% of noise for casual use

### Server-side (Layer 2)

LiveKit `livekit.yaml`:

```yaml
audio:
  active_red_encoding: true
processing:
  filters:
    - type: rnnoise
      channels: all
```

- RNNoise is a lightweight neural noise suppressor
- CPU: ~2-5% per stream, negligible with 5 users
- Catches residual noise: keyboard clicks, fan hum, room echo
- If RNNoise plugin doesn't work out of the box, browser-side alone is sufficient

---

## 6. Docker & Configuration

### Single-container approach

All 3 processes (nginx, Node.js auth server, LiveKit SFU) run inside one Alpine-based container managed by supervisord. One image, one `docker run` command, ~80-100MB RAM baseline.

```yaml
# docker-compose.yml
services:
  voxroom:
    build: .
    ports:
      - "443:443"
    volumes:
      - ./ssl:/etc/nginx/ssl:ro     # TLS certs
    env_file:
      - .env
    restart: unless-stopped
```

### Dockerfile

```dockerfile
FROM alpine:3.20

# Install nginx, Node.js, supervisor, and LiveKit binary
RUN apk add --no-cache nginx nodejs npm supervisor curl \
    && curl -sSL https://get.livekit.io | bash

# Auth server
COPY server/ /app/server/
WORKDIR /app/server
RUN npm install

# React SPA (pre-built)
COPY client/dist/ /usr/share/nginx/html/

# Configs
COPY nginx/nginx.conf /etc/nginx/http.d/default.conf
COPY livekit.yaml /etc/livekit.yaml
COPY supervisord.conf /etc/supervisord.conf

EXPOSE 443
CMD ["supervisord", "-c", "/etc/supervisord.conf"]
```

### supervisord.conf

```ini
[supervisord]
nodaemon=true
logfile=/dev/stdout

[program:livekit]
command=livekit-server --config /etc/livekit.yaml
autorestart=true
stdout_logfile=/dev/stdout
stderr_logfile=/dev/stderr

[program:auth]
command=node /app/server/index.js
autorestart=true
stdout_logfile=/dev/stdout
stderr_logfile=/dev/stderr

[program:nginx]
command=nginx -g "daemon off;"
autorestart=true
stdout_logfile=/dev/stdout
stderr_logfile=/dev/stderr
```

### Environment file (`.env`)

```bash
# LiveKit keys — format: "key1:secret1,key2:secret2"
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

### LiveKit config (`livekit.yaml`)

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

Key config points:
- `port_range_start: 0, port_range_end: 0` → disables UDP, forces WebSocket transport
- `node_ip: localhost` → everything communicates within the container
- `max_participants: 5` → hard cap

### nginx config (`nginx/nginx.conf`)

```
server {
    listen 443 ssl;
    ssl_certificate /etc/nginx/ssl/cert.pem;
    ssl_certificate_key /etc/nginx/ssl/key.pem;

    location /ws {
        proxy_pass http://localhost:7880;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }

    location /api/ {
        proxy_pass http://localhost:3001/;
    }

    location / {
        root /usr/share/nginx/html;
        try_files $uri /index.html;
    }
}
```

### SSL

- Generate a self-signed cert on the VPS: `openssl req -x509 -newkey rsa:4096 -keyout ssl/key.pem -out ssl/cert.pem -days 365 -nodes -subj "/CN=vps-ip"`
- Mount `./ssl/` into the container at `/etc/nginx/ssl/`
- Friends accept the browser warning once
- For a real cert later: use Let's Encrypt (certbot) on the VPS and point it at the same `./ssl/` directory
- Or: if the VPS proxy handles TLS already, switch nginx to `listen 80;` without SSL and remove the cert mount

---

## 7. Testing

### Automated

| Test | Method | Cases |
|------|--------|-------|
| POST /api/join | Jest + supertest | Correct password → 200 + token; Wrong password → 401; Missing fields → 400 |

### Manual smoke test checklist

- [ ] **Join flow**: Open browser → see join form → enter wrong password → 401 error → enter correct password → enter room
- [ ] **Nickname persistence**: Join → close tab → reopen → nickname pre-filled
- [ ] **Voice**: Two tabs/participants → both can hear each other → mute toggle works → mute icon shows for others
- [ ] **Speaking indicator**: Green ring when speaking, gone when silent
- [ ] **Screen share**: Share screen → other participant sees it → stop sharing → placeholder shown
- [ ] **Screen takeover**: P1 shares → P2 shares → P2 screen replaces P1
- [ ] **Leave/Rejoin**: Leave room → back at join form → rejoin (skip password if JWT valid) → back in room
- [ ] **External connectivity**: Connect from phone on cellular (off local network) → works via port 443 only
- [ ] **No internal IP leak**: DevTools Network tab → only `wss://vps:443/ws` connection visible
- [ ] **Noise suppression**: Play background noise (fan, typing) → friend confirms cleaner audio
- [ ] **SSL**: HTTPS loads without browser warnings

---

## 8. Project Structure

```
/
├── Dockerfile
├── docker-compose.yml
├── supervisord.conf
├── .env                       # secrets (not committed)
├── livekit.yaml
├── nginx/
│   └── nginx.conf
├── server/
│   ├── package.json
│   └── index.js               # Express app, POST /api/join
├── client/
│   ├── package.json
│   ├── vite.config.js
│   ├── tailwind.config.js
│   ├── index.html
│   └── src/
│       ├── main.jsx
│       ├── App.jsx
│       ├── JoinForm.jsx
│       ├── Room.jsx
│       ├── ScreenShareViewer.jsx
│       ├── ParticipantList.jsx
│       ├── Controls.jsx
│       └── hooks/
│           └── useRoom.js
├── ssl/                        # generated on VPS, not committed
│   ├── cert.pem
│   └── key.pem
└── docs/
    └── superpowers/
        └── specs/
            └── 2026-07-16-voice-app-design.md
```

---

## 9. Open Questions / Future

| Item | Decision | Rationale |
|------|----------|-----------|
| Domain name | Use VPS IP or buy a cheap domain | Domain makes SSL easier (Let's Encrypt) |
| SSL termination | At VPS proxy layer if it handles TLS; otherwise nginx with self-signed or Let's Encrypt cert | Proxy-dependent |
| Recording | Not in scope (v1) | Adds storage, complexity |
| Text chat | Not in scope (v1) | Use another tool (Signal, WhatsApp, etc.) for text |
| Multiple rooms | Not in scope (v1) | Explicitly scoped to single room |
| Push-to-talk | Not in scope (v1) | Always-on mic with toggle mute |
| Video/webcam | Not in scope (v1) | Voice + screen only |
