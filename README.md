# 💩 Shitcord

**Self-hosted voice chat, screen sharing, and messaging over plain WebSockets — no WebRTC, no SFU.**

Shitcord is a small Discord-style demo built around one constraint: every real-time byte goes through a normal WebSocket. The browser captures the mic, denoises it with RNNoise, encodes Opus in WASM, and sends 20 ms packets to Node. Screen sharing uses WebCodecs H.264. Chat, DMs, presence, and push subscriptions ride the same connection. There is no `RTCPeerConnection`, no TURN server, and no media server doing fan-out beyond the Node relay.

![Shitcord room](docs/screenshots/room.png)

> The name is a joke. Not affiliated with Discord.

## Features

- **Voice room** — up to five participants, 48 kHz mono Opus at 64 kbps with FEC, RNNoise denoise plus an adaptive gate, one decoder per remote speaker, live speaking indicators, per-user volume/mute, deafen.
- **Screen sharing** — H.264 720p30 at 2 Mbps through WebCodecs, optional system audio on a second Opus stream, fullscreen viewer, frame dropping when the socket backs up.
- **Text chat** — shared room channel and direct messages, delivery/read receipts, unread badges, SQLite persistence (latest 200 room messages, 50 per DM thread).
- **Push notifications** — VAPID Web Push for DMs when the recipient has no live socket; tapping opens the thread. iOS gets an Add-to-Home-Screen hint.
- **Accounts and admin** — invite-only registration, argon2id password hashes, 24-hour JWTs, admin panel for invites/users, and in-room admins who can kick.
- **Lobby and presence** — sign in once, join or leave the call without logging out; the online list feeds the DM picker.
- **Deployment** — one Alpine image with nginx + Node under supervisor, TLS, health check, WebSocket heartbeat, per-IP rate limits, installable PWA.

| Sign in | Lobby | Admin panel |
| --- | --- | --- |
| ![Sign in](docs/screenshots/login.png) | ![Lobby](docs/screenshots/lobby.png) | ![Admin panel](docs/screenshots/admin.png) |

| Room chat | Screen share viewer |
| --- | --- |
| ![Room chat](docs/screenshots/chat.png) | ![Screen share viewer](docs/screenshots/screen-share.png) |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React UI"]
    Mic["Mic → AudioWorklet → Opus WASM"]
    Screen["Screen → WebCodecs H.264"]
    Player["Opus WASM → Web Audio"]
  end
  UI -- "JSON control" --> WS["WebSocket relay<br/>Express + ws"]
  Mic -- "binary frames" --> WS
  Screen -- "binary frames" --> WS
  WS -- "binary frames" --> Player
  WS <--> Peers["Other participants"]
  UI -- "REST: auth, invites, push" --> API["Express API"]
  API --> DB[("SQLite")]
  WS --> DB
  API --> Push["Web Push / VAPID"]
```

The media path is deliberately dumb. Frames are prefixed with the sender's nickname and relayed untouched to the other room members:

```text
┌─────────────┬──────────────────┬────────────┬──────────────┐
│ nickLen LE  │ nickname (UTF-8) │ streamType │ payload      │
│ 2 bytes     │ nickLen bytes    │ 1 byte     │ ...          │
└─────────────┴──────────────────┴────────────┴──────────────┘
```

| streamType | Payload |
| --- | --- |
| `0` | Opus packet — microphone |
| `1` | Opus packet — screen/system audio |
| `2` | H.264 access unit — screen video |
| `3` | H.264 decoder configuration (AVC description) |

Control traffic (auth, presence, chat, read receipts, screen-share announcements) stays JSON on the same socket. The full message table, connection lifecycle, and schema are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tech stack

| Layer | Choices |
| --- | --- |
| Client | React 18, Vite 5, Tailwind CSS 3, `libopus-wasm`, `@shiguredo/rnnoise-wasm`, WebCodecs, Web Audio / AudioWorklet |
| Server | Node.js, Express 4, `ws`, better-sqlite3, `argon2` (argon2id), `jsonwebtoken`, `web-push` |
| Infrastructure | nginx (TLS, static files, WebSocket upgrade), supervisor, Docker, Alpine |
| Tests | Jest + Supertest (57 tests), a Playwright end-to-end smoke test |

## Quick start

### Local development

Prerequisites: Node.js 20+ and npm. A microphone and a Chromium-based browser are needed for a real call; `localhost` counts as a secure context.

```bash
# Terminal 1 — API + WebSocket relay on :3001
cd server
npm install
ADMIN_PASSWORD=adminpass JWT_SECRET=devsecret APP_ORIGIN=http://localhost:5173 npm start

# Terminal 2 — Vite dev server on :5173
cd client
npm install
npm run dev
```

The Vite config proxies `/api` and `/ws` to `localhost:3001`. The server does not read `.env` in local mode; pass the variables in the shell. `APP_ORIGIN` makes generated invite links point at the Vite dev server.

Open <http://localhost:5173> and create the first account:

1. Click **Admin**, enter `ADMIN_PASSWORD`, and click **+ New invite**.
2. Copy the invite link and open it.
3. Choose a nickname and password → **Create account & join**.
4. Click **Join room** and allow the microphone.

Use a second browser profile (or an incognito window) to register another user and test a real two-way call. Room capacity is five.

### Docker

nginx terminates TLS on port 9600, so provide a certificate pair first. For local use:

```bash
mkdir -p ssl data
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout ssl/key.pem -out ssl/cert.pem -subj '/CN=localhost'

cp .env.example .env   # fill ADMIN_PASSWORD, JWT_SECRET, APP_ORIGIN=https://localhost:9600
cd client && npm ci && npm run build && cd ..
docker compose up --build
```

Open <https://localhost:9600> and accept the self-signed certificate. `./build.sh` performs the client build and `docker compose up --build -d` in one step.

The Docker image does not build the client; it copies `client/dist`. Run the client build before `docker compose up --build`.

## Configuration

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `ADMIN_PASSWORD` | Yes (admin access) | — | Password for the admin panel |
| `JWT_SECRET` | Yes | — | Signs user and admin tokens; the server refuses to boot without it |
| `APP_ORIGIN` | No | `https://<request host>` | Base for generated invite links |
| `PORT` | No | `3001` | HTTP and WebSocket port |
| `DB_PATH` | No | `server/data.sqlite` | SQLite database path |
| `RATE_LIMIT_MAX` | No | `5` | Per-IP attempts per login/admin window |
| `WS_HEARTBEAT_MS` | No | `30000` | WebSocket liveness ping interval |
| `VAPID_PUBLIC_KEY` | No | — | Web Push public key |
| `VAPID_PRIVATE_KEY` | No | — | Web Push private key |
| `VAPID_SUBJECT` | No | — | Push contact, e.g. `mailto:you@example.com` |

Push is optional. Without VAPID keys the server starts normally and DMs are delivered only to live sockets. Generate a pair with:

```bash
npx web-push generate-vapid-keys
```

The subscription lifecycle, offline delivery path, and failure handling are documented in [Push notifications](docs/ARCHITECTURE.md#push-notifications).

## Tests

```bash
cd server && npm test        # 57 unit/integration tests
```

The end-to-end smoke test drives a real Chrome through invite → register → room → reload → account deletion. Run the server and client first, then from the repo root:

```bash
ADMIN_PASSWORD=adminpass npm run e2e
```

Set `CHROME_PATH` if Google Chrome is not in Playwright's default location.

## GitLab CI/CD

`.gitlab-ci.yml` builds the client, builds the `shitcord:latest` image, and ships it to a VPS over SSH. Configure these CI/CD variables:

| Variable | Purpose |
| --- | --- |
| `ADMIN_PASSWORD`, `JWT_SECRET`, `APP_ORIGIN` | Server configuration used for the image build |
| `VPS_SSH_KEY`, `VPS_HOST`, `VPS_USER` | SSH deployment target |

On the VPS, `~/shitcord/` holds `docker-compose.vps.yml`, `.env`, `ssl/`, and `data/`. The deploy stage runs `docker-compose down --remove-orphans` and `up -d --remove-orphans`, so a renamed service does not leave the old container behind.

## Project layout

```text
client/                 React + Vite client
  public/               AudioWorklet, service worker, sounds, icons
  src/components/       Room, lobby, chat dock, admin, user grid
  src/hooks/            useRoom (media + socket), useChat (messages)
  src/opus.js           libopus-wasm encoders/decoders
  src/h264.js           WebCodecs H.264 encoder/decoder
server/                 Express API + WebSocket relay
  auth.js               argon2id, JWTs, rate limiter
  db.js                 SQLite schema and queries
  push.js               VAPID Web Push
scripts/e2e-smoke.js    Playwright end-to-end smoke test
nginx/                  TLS, static assets, /ws upgrade proxy
docs/ARCHITECTURE.md    Protocol, lifecycle, schema, deployment notes
Dockerfile              Alpine image: nginx + Node + supervisor
docker-compose.yml      Local/Docker run
docker-compose.vps.yml  Image-only variant used by the GitLab deploy
```

## Design notes and limits

**Why raw WebSockets?** A WebSocket is already a reliable, ordered, full-duplex channel that survives proxies and NAT. For a five-person room, relaying Opus packets in Node is far simpler than running an SFU, and it avoids TURN entirely. The cost is fan-out: every packet goes through one Node process, so upload bandwidth and room size are bounded by the server and the slowest link.

**Audio correctness details.** Opus decoders are stateful per stream, so each remote speaker gets a dedicated decoder; interleaving packets through one decoder corrupts its prediction state. Screen audio gets its own encoder and decoder for the same reason. Decode failures synthesize a concealment frame instead of dropping to silence. Playback is queued and paced rather than scheduled per packet, which removes the buffer-starvation crackle under main-thread contention.

**Backpressure.** Voice and video share one TCP socket, so a large H.264 frame can delay audio behind it. While `WebSocket.bufferedAmount` stays above 64 KB, the sender drops non-key video frames; keyframes still go through so late joiners can start decoding.

**Platform limits.** Screen capture needs WebCodecs and `MediaStreamTrackProcessor`, which today means Chromium on desktop. Voice works anywhere AudioWorklet and WASM do. Mobile browsers may suspend the microphone when the tab is hidden or the screen locks; the Android PiP keep-alive helps while the app is backgrounded, but screen-lock behavior is OEM-dependent. iOS Web Push only works from an installed Home Screen app.

**Security posture.** This is a demo, not a hardened multi-tenant service. Registration is invite-only, passwords use argon2id, tokens expire, logins are rate-limited, and nginx terminates TLS. JWTs live in `localStorage`, the admin panel uses a single shared password, and there is one room per deployment. Add proper sessions, CSRF/XSS hardening, and per-user authorization before exposing it to the internet.

---

The app is one room, five seats, and a deliberately small surface. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the message table, connection lifecycle, and database schema.
