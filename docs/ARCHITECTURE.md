# Architecture

Shitcord is one Node process, one SQLite file, and a static React bundle behind nginx. The Node process serves the REST API under `/api` and the WebSocket relay at `/ws`; the browser does all media encoding and decoding.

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

- **Client:** React 18 + Vite 5 + Tailwind 3. Media capture/playback lives in `client/src/hooks/useRoom.js`; codecs in `client/src/opus.js` and `client/src/h264.js`.
- **Server:** Express 4 and `ws` share one HTTP server on `PORT` (default `3001`). SQLite is opened at `DB_PATH` (default `server/data.sqlite`).
- **Edge:** nginx listens on `9600` with TLS, serves `client/dist`, proxies `/api/` and upgrades `/ws` to the Node process, and serves `sw.js` with `Cache-Control: no-cache`.
- **Push:** `web-push` sends VAPID notifications directly to browser push services when a DM recipient is offline.

## Runtime state

The relay keeps three socket maps in memory:

| State | Shape | Meaning |
| --- | --- | --- |
| `authedSockets` | `Map<WebSocket, { uid, nickname }>` | Every authenticated socket, whether in the lobby or the room |
| `uidToSockets` | `Map<uid, Set<WebSocket>>` | All sockets for an account (multi-device delivery) |
| `participants` | `Map<WebSocket, { nickname, uid, muted, latency, isAdmin }>` | In-room sockets only |

`activeScreenShare` holds `{ nickname, hasAudio, codec: 'h264' }` for the one active share, or `null`. `MAX_PARTICIPANTS` is **5**.

Broadcast scopes:

- `broadcastPresence` — every authenticated socket (presence, online list, room chat, screen announcements, mute events).
- `broadcastRoom` — only in-room sockets (speaking, latency, binary media).
- `sendToUid` — every socket belonging to one account (DMs, receipts, kicks).

## Connection lifecycle

1. **WebSocket opens.** Nothing is authorized yet.
2. **`join`** carries the JWT. The server verifies the token, reloads the user from SQLite (deleted accounts are rejected), records the socket in `authedSockets` and `uidToSockets`, and replies with:
   - `joined` — participant roster, online users, current screen share.
   - `chat-state` — latest 200 room messages, DM threads (latest 50 messages each), and the user's room/DM read watermarks.
   - If this is the account's first socket, an `online` event goes to everyone else.
3. **`enter-room`** moves the socket from the lobby into `participants`. The server rejects a full room, a nickname already in the room, or an account that no longer exists. If the same account already has a socket in the room (second device, or a half-open connection the heartbeat has not reaped), the newer socket wins and the older one receives `kicked` with `reason: "replaced"` — it returns to the lobby without being disconnected. Success sends `entered-room` and broadcasts `user-joined`.
4. **`leave-room`** removes the participant and broadcasts `user-left`. The session and chat stay alive in the lobby.
5. **Heartbeat.** Every `WS_HEARTBEAT_MS` (default 30 s) the server marks each socket not alive and sends a protocol ping. A socket that has not ponged by the next tick is terminated, which fires the normal close cleanup. This is what frees a nickname and a seat after a connection dies without a FIN.
6. **Close.** The socket is removed from the room and both maps. `user-left` is broadcast only if no other socket holds the nickname; `online` changes only when the account's last socket is gone.

## Media pipeline

### Microphone

1. `getUserMedia` requests audio with `echoCancellation`, `noiseSuppression`, `autoGainControl`, and `suppressLocalAudioPlayback` where supported.
2. The stream feeds a 48 kHz `AudioContext`. `public/opus-worklet.js` collects **960 samples (20 ms)** and posts `Float32Array` frames to the main thread.
3. RNNoise WASM removes background noise, then an adaptive gate suppresses residual noise.
4. `libopus-wasm` encodes mono 48 kHz Opus at 64 kbps, `Application.Voip`, complexity 10, FEC on, DTX off, VBR on, configured for 10% packet loss.
5. The encoder output is prefixed with stream type `0` and sent as a binary WebSocket frame.

The server prefixes the frame with the sender's nickname and relays it to the other room participants without inspecting or transcoding the payload.

On receive:

- Stream type `0` is an Opus packet. If the listener has deafened, muted that user, or set their volume to zero, the packet is counted in stats but not decoded.
- Each remote nickname has its own Opus decoder. A decode failure synthesizes a concealment frame for that speaker instead of leaving a gap.
- PCM is queued per speaker and paced by a playback pump into Web Audio. RMS from the decoded samples drives speaking indicators and audio levels.

### Screen sharing

1. `getDisplayMedia` requests video plus optional system audio.
2. `screen-start` (JSON) tells the server to record and announce the share; the server broadcasts `screen-started` with `hasAudio` and `codec: "h264"`.
3. **Video:** WebCodecs `VideoEncoder` at `avc1.4d0028` (H.264 Constrained Baseline, Level 4.0), 1280×720, 30 fps, 2 Mbps variable bitrate, keyframe every 90 frames (3 s).
   - The AVC decoder description is sent as stream type `3` on the first frame and again at every keyframe so late joiners can configure their decoder.
   - Access units are sent as stream type `2`.
   - When `WebSocket.bufferedAmount` exceeds 64 KB, non-key video frames are dropped until the buffer drains; keyframes still pass so the stream remains decodable.
4. **Screen audio:** a dedicated Opus encoder produces stream type `1`. Receivers decode it only while viewing the share, using a separate decoder so it cannot contaminate voice codec state.
5. On the receiver, stream type `3` creates a WebCodecs `VideoDecoder` with the AVC description; stream type `2` payloads become `EncodedVideoChunk`s (`key`/`delta` inferred from the NAL type) and are rendered to a canvas.
6. `screen-stop` clears the active share and broadcasts `screen-stopped`; the sender closes the capture tracks and resets the encoder/decoder.

### Why each stream has its own codec state

Opus encoders and decoders are stateful across packets. Interleaving two voices, or voice and system audio, through one codec corrupts its prediction and FEC/PLC state — the audible result is crackle and dropouts. Shitcord therefore keeps:

- one encoder for the microphone,
- one encoder for screen audio,
- one decoder per remote speaker,
- one decoder for screen audio.

Voice and screen-audio playback also have separate gain/queue paths, so per-user volume and the share volume do not interfere.

## Wire protocol

### Client → server (JSON)

| Type | Payload | Notes |
| --- | --- | --- |
| `join` | `{ token }` | First message on a socket; invalid tokens get `error` and a close |
| `enter-room` | `{}` | Lobby → in-room |
| `leave-room` | `{}` | In-room → lobby |
| `mute` | `{}` | Toggles the sender's mute flag server-side |
| `speaking` | `{}` | Sender is currently speaking |
| `latency` | `{ value }` | Sender's measured round-trip time |
| `ping` | `{ timestamp }` | Application-level RTT probe; answered with `pong` |
| `room-chat` | `{ text }` | 1–1000 characters after trimming |
| `room-read` | `{ lastId }` | Advances the room read watermark |
| `dm-send` | `{ to, text }` | `to` is the recipient nickname; 1–1000 characters |
| `dm-delivered` | `{ ids: number[] }` | Marks received DMs delivered |
| `dm-read` | `{ peer, lastId }` | Advances a DM read watermark and notifies the peer |
| `screen-start` | `{ hasAudio }` | Announces the active share |
| `screen-stop` | `{}` | Ends the active share |
| `screen` | `{ data }` | Legacy JSON video path; current clients send binary stream type `2` |

### Server → client (JSON)

| Type | Payload | Notes |
| --- | --- | --- |
| `joined` | `{ participants, online, screenShare }` | Reply to `join` |
| `chat-state` | `{ room, threads, roomWatermark, dmWatermarks }` | Chat history after `join` |
| `entered-room` | `{ participants, screenShare }` | Reply to `enter-room` |
| `room-error` | `{ message }` | `nickname taken`, `room full`, or `account deleted` |
| `error` | `{ message }` | Invalid/missing token; socket is closed |
| `online` | `{ users }` | Online-list change; excludes the recipient |
| `user-joined` | `{ nickname, uid, isAdmin }` | In-room roster change |
| `user-left` | `{ nickname }` | In-room roster change |
| `kicked` | `{ by, reason }` | `reason` is `admin` or `replaced`; client returns to the lobby |
| `user-muted` / `user-unmuted` | `{ nickname }` | Server-confirmed mute state |
| `room-chat-message` | `{ id, uid, nickname, text, created_at }` | Broadcast to authenticated clients |
| `chat-error` | `{ message }` | Invalid text, unknown recipient, or self-DM |
| `dm-message` | `{ id, from_uid, from, to_uid, text, created_at }` | Delivered to all recipient sockets |
| `dm-sent` | `{ id, to_uid, to, text, created_at }` | Confirmation to the sender |
| `dm-delivered` | `{ ids }` | Delivery receipt |
| `dm-read` | `{ peer, lastId }` | Read receipt |
| `screen-started` | `{ nickname, hasAudio, codec }` | Excludes the sharer |
| `screen-stopped` | `{ nickname }` | Excludes the sharer |
| `speaking` | `{ from }` | In-room only |
| `latency-update` | `{ nickname, value }` | In-room only |
| `pong` | `{ timestamp }` | Echoes the probe timestamp |

### Binary frames

Every binary frame is relayed only to in-room peers. The relay prepends:

```text
[ 2-byte nickname length, little-endian ][ nickname UTF-8 ][ 1-byte stream type ][ payload ]
```

| Stream type | Payload | Produced by |
| --- | --- | --- |
| `0` | Opus packet | Microphone encoder |
| `1` | Opus packet | Screen-audio encoder |
| `2` | H.264 access unit | WebCodecs `VideoEncoder` |
| `3` | AVC decoder description | WebCodecs encoder metadata (first frame and keyframes) |

The nickname header lets clients attribute packets without a per-packet JSON envelope. The relay never parses the media payload.

## HTTP API

All authenticated routes expect `Authorization: Bearer <token>`.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/register` | Invite code | Consume a one-time code and create an account |
| `POST /api/login` | — | Nickname + password → 24 h user JWT |
| `POST /api/admin/login` | — | Admin password → 15 min admin JWT |
| `GET /api/admin/invites` | Admin JWT | List outstanding invite codes |
| `POST /api/admin/invites` | Admin JWT | Create a code and return an invite link |
| `DELETE /api/admin/invites/:code` | Admin JWT | Revoke a code |
| `GET /api/admin/users` | Admin JWT | List accounts and admin flags |
| `DELETE /api/admin/users/:id` | Admin JWT | Delete an account and drop its sockets |
| `POST /api/admin/users/:id/admin` | Admin JWT | Grant or revoke the admin flag |
| `GET /api/push/key` | — | Public VAPID key (empty when push is off) |
| `POST /api/push/subscribe` | User JWT | Upsert a browser push subscription |
| `POST /api/push/unsubscribe` | User JWT | Remove a subscription by endpoint |
| `GET /api/health` | — | Container health check |
| `POST /api/kick` | User JWT | In-room admin removes a non-admin user from the room |

Rate limits are in-memory, per IP: login and registration share 5 attempts per 5 minutes; admin login allows 5 per 15 minutes. `RATE_LIMIT_MAX` overrides the ceiling. `trust proxy` is set to `loopback` so nginx's `X-Forwarded-For` restores the real client IP.

## Persistence

SQLite runs in WAL mode. `openDb` creates the schema if missing and backfills `users.is_admin` on databases created before admin roles existed.

| Table | Purpose | Retention |
| --- | --- | --- |
| `users` | Account, argon2id hash, admin flag | Until deleted |
| `invite_codes` | One-time registration codes | Deleted when consumed or revoked |
| `room_messages` | Shared room chat | Newest 200; older rows deleted on insert |
| `dm_messages` | Direct messages with `delivered_at` / `read_at` | Kept; each thread returns the newest 50 |
| `room_watermarks` | Last-read room message per user | Latest value only |
| `dm_watermarks` | Last-read message per user/peer pair | Latest value only |
| `push_subscriptions` | Endpoint, `p256dh`, `auth` per device | Removed on unsubscribe or a 404/410 from the push service |

## Push notifications

Direct messages are WebSocket-first. `dm-send` writes the message to SQLite and `sendToUid` fans it out to every live socket the recipient has — lobby or room, one device or several. Web Push is a fallback nudge for recipients with **no** live socket, not a second transport: the message is already persisted, and the thread updates when the app next connects. Room chat is never pushed; only DMs invoke `notifyDm`.

```mermaid
sequenceDiagram
  participant A as Sender
  participant S as Node relay
  participant DB as SQLite
  participant B as Recipient sockets
  participant P as Push service
  participant SW as Service worker

  A->>S: dm-send { to, text }
  S->>DB: INSERT dm_messages
  S->>B: dm-message (every live device)
  alt recipient has no live socket
    S->>DB: list push_subscriptions
    S->>P: web-push (VAPID, encrypted payload)
    P->>SW: push event
    SW->>SW: showNotification()
  end
  S->>A: dm-sent
  B->>S: dm-delivered / dm-read
```

`notifyDm` is fire-and-forget: the `dm-send` handler does not await the push service. Delivery and read receipts continue over the normal WebSocket path; a notification tap only opens the thread, and the client then sends `dm-delivered` (and `dm-read` once the thread is open).

### Components

| Piece | Where | Responsibility |
| --- | --- | --- |
| VAPID bootstrap | `server/index.js` → `server/push.js` | Validate the three VAPID values once at boot; all-or-nothing |
| Send wrapper | `server/push.js` | Build the DM payload, call `web-push`, classify failures |
| Subscription routes | `server/index.js` | Serve the public key; upsert/delete subscriptions with a user JWT |
| Subscription store | `server/db.js` | `push_subscriptions`, unique by endpoint |
| Capability and opt-in | `client/src/push.js` | Feature detection, permission request, subscribe, launch re-sync |
| Service worker | `client/public/sw.js` | Render notifications, route clicks; no `fetch` handler |
| Click and UI wiring | `client/src/Room.jsx`, `client/src/components/SettingsMenu.jsx` | Enable button, iOS/denied hints, deep-link handling |

### Subscription lifecycle

1. **Register the worker.** `client/src/main.jsx` registers `/sw.js` on `load`. Service workers, and therefore push, require a secure context (HTTPS, or `localhost` during development).
2. **Check support.** `pushSupport()` returns `ready`, `denied`, `ios-install`, or `unsupported`. It checks `serviceWorker`, `PushManager`, and `Notification` separately: Firefox can expose `PushManager` while omitting the `Notification` global, and reading `Notification.permission` would otherwise throw during render.
3. **Opt in.** Settings shows **Enable notifications** while `pushSupport() === 'ready'` and the browser holds no subscription. `enablePush(token)` requests permission, fetches the VAPID public key from `GET /api/push/key`, calls `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`, and POSTs `subscription.toJSON()` to `POST /api/push/subscribe`.
4. **Upsert.** `endpoint` is unique. Re-subscribing updates `uid`, `p256dh`, and `auth`, so retries and browser endpoint rotation are idempotent.
5. **Re-sync on launch.** Every Room mount calls `syncExistingSubscription(token)`: if permission is already granted and a subscription exists, it re-POSTs the subscription. This repairs the server row after the browser rotates an endpoint without asking the user again.
6. **Revoke.** `POST /api/push/unsubscribe` deletes one endpoint; deleting an account deletes all of its subscriptions. The UI exposes enable, not disable.
7. **Multiple devices.** Every stored endpoint for an account receives a push when the account is offline, so one user can be notified on several devices.

### Payload

`buildDmPayload` emits JSON with a deliberately small contract:

| Field | Value | Purpose |
| --- | --- | --- |
| `title` | Sender nickname | Identifies the conversation on the lock screen |
| `body` | Message text, truncated to 120 characters | Preview without dumping a long message |
| `tag` | `dm-<senderUid>` | Rapid messages from one sender replace instead of stacking |
| `data.peer` | Sender nickname | Used by the service worker for routing |
| `data.peerUid` | Sender account id | Deep link target: `/?dm=<peerUid>` |

`web-push` encrypts the payload for the subscription, so the push service only handles ciphertext and routing metadata. The notification preview can still be visible on the device, so message text should be treated as exposed on the lock screen.

### Click handling

`client/public/sw.js` is push-only: it registers `push` and `notificationclick` and deliberately no `fetch` handler, because the app intercepts no network traffic and a passthrough handler only creates caching pitfalls.

- `push` parses the payload defensively (malformed JSON becomes `{}`), defaults the title to `New message`, and calls `showNotification` with the app icon and badge.
- `notificationclick` closes the notification and computes `/?dm=<peerUid>`. If a window client exists it posts `{ type: 'open-dm', peerUid }` **before** attempting `focus()` — focus is best-effort and may reject for a backgrounded window, and posting first means a rejected focus cannot swallow the tap. With no window it calls `clients.openWindow(target)`.
- `Room` handles both paths: it reads the `?dm=` query on mount, opens that thread, and strips the parameter with `history.replaceState`; a `serviceWorker` message listener handles `open-dm` from an existing window. Both call `chat.openThread(peerUid)` and open the chat panel.

### Failure handling

Push must never take down the app or the message path:

| Condition | Behavior |
| --- | --- |
| VAPID values missing or invalid | `configurePush` returns `false`; the server boots with `[push] disabled`; `/api/push/key` returns `{ key: null }`; the client keeps the enable control so a later deployment can succeed |
| Push service returns 404/410 | Subscription is dead; `notifyDm` deletes the row |
| Any other push error | Logged as `[push] send failed`; the row is kept for a later retry |
| Browser rotates the endpoint | The next launch's `syncExistingSubscription` upserts the new endpoint |
| Permission denied | `pushSupport()` returns `denied`; a banner points at browser settings |
| iOS Safari tab (not installed) | `pushSupport()` returns `ios-install`; the banner explains Add to Home Screen |
| Insecure origin | Service worker registration fails; push stays unavailable |

### Operational notes

- Push is optional. Without all three VAPID values the server starts normally, and DMs between online users are unaffected. `/api/push/key` is unauthenticated by design — the VAPID public key is public — while subscribe and unsubscribe require the user JWT.
- Rotating VAPID keys invalidates existing subscriptions: browsers subscribed against the old application server key must subscribe again. Generate a pair with `npx web-push generate-vapid-keys`.
- nginx serves `/sw.js` with `Cache-Control: no-cache`, so a changed worker is picked up promptly. Because the worker has no `fetch` handler, it does not participate in asset caching.
- iOS Web Push requires iOS 16.4+ and the app installed on the Home Screen; a Safari tab cannot subscribe. Desktop Chromium/Firefox and Android Chrome support Web Push directly.
- Tests: `server/push.test.js` covers VAPID validation, the payload contract, and the `ok`/`gone`/`error` classification. `server/index.test.js` covers the key, subscribe, and unsubscribe routes.

## Authentication and roles

- Registration requires an unredeemed invite code. Nicknames are 1–24 characters and unique; passwords are at least 8 characters and hashed with argon2id.
- User JWTs carry `{ uid, nickname }` and expire in 24 hours. Authorization always reloads the user from SQLite, so deleting an account invalidates its live sockets and future joins.
- Admin JWTs carry `{ role: "admin" }` and expire in 15 minutes. The admin password is a single shared secret from `ADMIN_PASSWORD`; there are no named admin accounts.
- The in-room `isAdmin` flag is read from the database when the user enters the room. In-room admins can kick non-admin users through `POST /api/kick`; admins cannot kick admins or themselves.
- The browser stores the user JWT in `localStorage` — a deliberate demo simplification, not a production session design.
- Browser storage uses the `shitcord_` prefix. Values saved under the pre-rename `voxroom_` keys are migrated on first read, so existing sessions and audio settings survive.

## Deployment

### Local development

- Node API/relay on `:3001`.
- Vite dev server on `:5173`, proxying `/api` and `/ws` to `:3001`.

### Docker

- Alpine image with nginx, Node, npm, and supervisor.
- `server/` is installed with production dependencies and copied to `/app/server`; `client/dist` is copied to `/usr/share/nginx/html`.
- nginx listens on `9600` with TLS and needs `/etc/nginx/ssl/cert.pem` and `key.pem`; both compose files mount `./ssl`.
- SQLite lives at `/app/server/data/data.sqlite`; the compose files mount `./data` there.
- supervisor runs `node /app/server/index.js` and `nginx -g "daemon off;"`.
- The image health check calls `curl -sf http://localhost:3001/api/health`.

### GitLab CI/CD (self-hosted GitLab CE)

`.gitlab-ci.yml` has two stages:

1. **build** — installs client dependencies, runs `vite build` with `VITE_APP_VERSION`, builds `shitcord:latest` with the runtime build args, and saves `shitcord.tar.gz` as a one-hour artifact.
2. **deploy** — copies the image tarball and `docker-compose.vps.yml` to the VPS over SSH, loads the image, then runs `docker-compose down --remove-orphans` and `up -d --remove-orphans`.

Required CI/CD variables: `ADMIN_PASSWORD`, `JWT_SECRET`, `APP_ORIGIN`, `VPS_SSH_KEY`, `VPS_HOST`, `VPS_USER`. The pipeline currently targets SSH port 2459 and `~/shitcord/`.

## Constraints and non-goals

- **One room per deployment, five participants.** There is no room directory, lobby list, or multi-room routing.
- **The relay is on the critical path.** Every media packet crosses one Node process. Bandwidth is O(n) in room size, and the slowest TCP connection can delay everyone behind it. Voice packets and video share the same socket; the client's backpressure rule protects audio but cannot eliminate head-of-line blocking.
- **No WebRTC, TURN, simulcast, or adaptive video bitrate.** Screen video is fixed at 720p30/2 Mbps with frame dropping under pressure.
- **Screen sharing requires Chromium desktop.** WebCodecs `VideoEncoder` and `MediaStreamTrackProcessor` are not available in all browsers.
- **Mobile background behavior is OS-controlled.** Android PiP keep-alive helps while the app is backgrounded; screen lock may still suspend the microphone depending on the OEM. iOS push requires the app to be installed on the Home Screen.
- **Demo-grade security.** Invite-only registration, argon2id, expiring JWTs, per-IP rate limits, and TLS are in place, but JWTs live in `localStorage`, the admin password is shared, and there is no CSRF/XSS hardening beyond React's defaults. Do not expose this to the public internet without a review.
- **No recording, no message editing/deletion, no attachments.** Chat is text only.
