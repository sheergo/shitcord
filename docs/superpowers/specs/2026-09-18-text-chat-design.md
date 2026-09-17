# Text Chat Design — SHITCORD

Date: 2026-09-18
Status: approved for implementation planning

## 1. Overview

Add text chat to the single-room voice app, on top of the existing
authenticated WebSocket and SQLite stack:

- **Room chat**: a shared text channel for everyone in the room, rendered as a
  collapsible box between the user grid and the bottom bar. Messages are
  colored per sender using a deterministic, cross-device color derived from
  the nickname.
- **Private DMs**: 1:1 conversations, listed in a collapsible right-side panel
  with per-user unread badges. WhatsApp-style delivery state on the sender's
  side: 1 tick = delivered to the recipient's device, 2 ticks = read (the
  recipient opened the thread).
- **Sounds**: `msg_received.mp3` plays for room-chat messages,
  `msg_received_DM.mp3` for DM messages, only when the relevant conversation
  is not currently open and only for other people's messages.
- **Persistence**: SQLite via the existing `better-sqlite3` `db.js`.

A separate, preceding commit removes the `bgdiag` instrumentation from
`useRoom.js`.

## 2. Non-goals (phase 2)

- **Push notifications** (message when the app is closed). Requires a service
  worker, VAPID keys, the `web-push` server dependency, a subscription table,
  and a permission prompt; iOS only as an installed PWA (16.4+). Deferred by
  decision of the user ("Chat now, push after").
- Message editing/deletion, reactions, attachments, typing indicators,
  scrollback beyond the history windows below, presence/online indicators.

## 3. Decisions

| Topic | Decision |
|---|---|
| Transport | New message types on the existing WebSocket (approach A). No new REST endpoints, no new dependencies. |
| Chat model | Both: shared room channel + private DMs. |
| User identity | JWT `uid` (already verified on join) is the stable identity for DMs and watermarks. Nicknames are globally unique and immutable in this app. |
| User colors | Deterministic hash of nickname → the existing 12-color palette. Same color for a given user on every device; replaces the per-client random `pickColor`. |
| DM ticks | 1 tick = recipient device ACKed receipt; 2 ticks = recipient opened the thread (watermark advanced past the message). Ticks are sender-side only; room chat has no ticks. |
| History | Room chat: last 200 messages, pruned on insert. DMs: kept forever; each thread loads its last 50 messages on join. |
| Unread model | Server-side watermarks (last-read message id per user, per DM thread). Unread = messages with id above the watermark. Survives restarts and works across the same account on phone + PC. |
| Sound files | `/assets/msg_received.mp3` (room), `/assets/msg_received_DM.mp3` (DM). Both already exist in `client/public/assets`. Referenced via `import.meta.env.BASE_URL`. |
| Sending UX | No optimistic send; wait for the server echo (`dm-sent`). LAN latency makes this invisible. |

## 4. Data model (`server/db.js`)

Three new tables, created in `openDb` alongside the existing ones:

```sql
CREATE TABLE IF NOT EXISTS room_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  uid        INTEGER NOT NULL,          -- author (users.id)
  nickname   TEXT NOT NULL,             -- snapshot for cheap display
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS dm_messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  from_uid     INTEGER NOT NULL,
  to_uid       INTEGER NOT NULL,
  text         TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at TEXT,                    -- NULL until recipient ACKs
  read_at      TEXT                     -- NULL until recipient opens thread
);

CREATE TABLE IF NOT EXISTS room_watermarks (
  uid         INTEGER PRIMARY KEY,
  last_msg_id INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS dm_watermarks (
  uid         INTEGER NOT NULL,
  peer_uid    INTEGER NOT NULL,
  last_msg_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, peer_uid)
);
```

Helper functions (all sync, matching `db.js` style):

- `insertRoomMessage(db, {uid, nickname, text})` — insert, then prune: delete
  room messages below the newest 200.
- `insertDmMessage(db, {fromUid, toUid, text})`
- `listRoomMessages(db, limit)` — ordered newest-first by id; the client
  renders the reversed order (oldest at top).
- `listDmThreads(db, uid, perThreadLimit)` — for each peer (either direction,
  resolved through `users` for the nickname), the last `perThreadLimit`
  messages.
- `markDmDelivered(db, ids)` — set `delivered_at` where still NULL.
- `setDmWatermark(db, uid, peerUid, lastId)` / `setRoomWatermark(db, uid, lastId)`
- `getWatermarks(db, uid)` — the user's room watermark + per-peer DM watermarks.

DM display names resolve from `users.nickname` at fetch time (stable in this
app); no snapshot needed in `dm_messages`.

## 5. Server protocol (`server/index.js`)

### State changes

- `participants` entries gain `uid` (from the verified JWT payload; already
  available in the `join` case).
- New `const uidToSockets = new Map(); // uid -> Set<WebSocket>` maintained on
  join and close, so messages reach **all** devices of a user (the same
  account is regularly used on phone + PC simultaneously).

### Message types (all JSON, all require `joined`)

| Direction | Type | Payload | Behavior |
|---|---|---|---|
| C→S | `room-chat` | `{text}` | Validate (1–1000 chars after trim). Insert, broadcast `room-chat-message` to everyone. |
| S→C | `room-chat-message` | `{id, uid, nickname, text, created_at}` | |
| C→S | `dm-send` | `{to, text}` — `to` is a nickname | Resolve nickname → uid via `users` (recipient need not be online). Insert; deliver `dm-message` to all recipient sockets (if any); echo `dm-sent` to sender. Unknown nickname or invalid text → `chat-error` to sender. |
| S→C | `dm-message` | `{id, from_uid, from, to_uid, text, created_at}` | To recipient devices. |
| S→C | `dm-sent` | `{id, to_uid, to, text, created_at}` | Echo to sender; carries the id used for tick tracking. |
| C→S | `dm-delivered` | `{ids: [..]}` | Set `delivered_at` where NULL; forward `dm-delivered {ids}` to the message sender(s). |
| C→S | `dm-read` | `{peer, lastId}` | Advance the caller's DM watermark for `peer`; forward `dm-read {peer, lastId}` to `peer`'s devices so the sender can tick messages with id ≤ lastId. |
| C→S | `room-read` | `{lastId}` | Advance the caller's room watermark. No notification to others (room chat has no ticks). |
| S→C | `chat-error` | `{message}` | Validation/rejection feedback to the sender. |
| S→C | `chat-state` | `{room: [...], threads: [...], roomWatermark, dmWatermarks}` | Sent to a client right after its `joined` message: last 200 room messages, last 50 messages per DM thread, and the user's watermarks. Client computes unread counts from watermarks vs message ids. |

### ACK notes

- On receiving `chat-state` after join, a client ACKs `dm-delivered` for every
  incoming DM id in the state. Read is never auto-ACKed — only opening the
  thread does that.
- Duplicate ACKs from multiple devices of the same account are idempotent
  (`delivered_at` set only when NULL; watermarks take the max).
- Self-DM is rejected (no talking to yourself).

## 6. Client architecture

### 6.1 `useRoom` bridge (minimal changes, keeps one WS owner)

- Export `sendJson(obj)` — stable `useCallback` wrapping
  `wsRef.current.send(JSON.stringify(obj))` (open-state guarded).
- Export `setChatHandler(cb)` — stores `cb` in a ref; the existing
  `ws.onmessage` switch gains explicit cases (`chat-state`,
  `room-chat-message`, `dm-message`, `dm-sent`, `dm-delivered`, `dm-read`,
  `chat-error`) that forward to `chatHandlerRef.current?.(msg)`. ~20 lines
  total.

### 6.2 `useChat` hook (new `client/src/hooks/useChat.js`)

Keeps `useRoom` from growing further. Takes `{sendJson, setChatHandler, me}`
and returns:

- State: `roomMessages`, `threads` (peer_uid → {nickname, messages}), unread
  counts (`room`, `byPeer`), `panelOpen`, `roomChatOpen`, `activePeer`.
- Actions: `sendRoomChat(text)`, `sendDm(peer, text)`, `openThread(peer)`,
  `togglePanel()`, `toggleRoomChat()`, `startNewDm(nickname)`.
- Incoming handling:
  - `chat-state` → hydrate; ACK delivered for all incoming DM ids.
  - `room-chat-message` → append; if room chat is open, ACK `room-read`
    (latest id), else unread +1 and play `msg_received.mp3`.
  - `dm-message` → append to thread; ACK `dm-delivered`; if that thread is the
    open one, ACK `dm-read` + no sound, else unread +1 and play
    `msg_received_DM.mp3`.
  - `dm-sent` → append to thread (mine, 0 ticks).
  - `dm-delivered {ids}` → set 1 tick ✓ on those messages.
  - `dm-read {peer, lastId}` → set 2 ticks ✓✓ on my messages to that peer
    with id ≤ lastId.
- Opening a thread / the room box clears that unread counter and ACKs the
  corresponding read watermark.
- Never plays sounds or increments unread for own messages.

### 6.3 Shared color util (new `client/src/utils/userColor.js`)

- Move the 12-color `USER_COLORS` palette here; `userColor(nickname)` = simple
  string hash (e.g. djb2) → palette index. Deterministic across devices.
- `Room.jsx` drops `pickColor`/`colorMapRef` and uses `userColor` for the
  grid. Room chat, DM list, and bubbles use the same util so everyone sees
  every user in the same color everywhere.

### 6.4 Components

- **`components/RoomChat.jsx`** — collapsible strip between the grid and the
  bottom bar. Header row: chevron (rotates), "Room Chat", red circle with
  unread count. Body when open: scrollable bubble list (own messages right,
  others left, each with name + colored accent via `userColor`), composer
  with text input + send button at the bottom. Enter submits; empty input
  disabled.
- **`components/ChatPanel.jsx`** — right-side panel. Collapsed: a slim
  right-edge tab with a chevron and a red total-unread badge. Open, two views:
  1. Thread list: DM partners sorted by most recent activity, each row with
     their color dot, nickname, and a red unread circle. A "+" button opens a
     picker listing **current room participants** to start a new DM. (v1
     limitation: a brand-new DM with someone who is neither in the room nor an
     existing thread partner is not possible; replying to an existing thread
     works regardless of the peer's online status.)
  2. Thread view: bubbles (left/right by sender), my messages show ✓/✓✓
     ticks, composer at the bottom. Back button returns to the list.
- **`components/ChatMessage.jsx`** — shared presentational bubble:
  `{nickname, text, mine, color, ticks}` used by both RoomChat and ChatPanel.

### 6.5 Layout (`Room.jsx`)

- Wrap the middle section (grid / ScreenView) in
  `<div className="relative flex-1 min-h-0 overflow-hidden">`. The BottomBar
  remains the last normal-flow child of the room's flex column, so anything
  absolutely positioned inside the wrapper can never overlap the bar — no
  hardcoded heights.
- `RoomChat` sits in the flex column between the wrapper and the BottomBar.
- `ChatPanel` is absolutely positioned inside the wrapper:
  - **Desktop**: `right-0 top-0 bottom-0`, ~20% width, min 260px, max ~340px;
    floats over the grid's right edge so the video layout doesn't reflow.
  - **Mobile**: `inset-0` (full width and height of the wrapper), above the
    grid, ending exactly at the bottom bar; the chevron/back controls stay
    reachable to close it.
- `me` (own nickname) comes from `participants.find(p => p.isLocal)`.

### 6.6 Sound

Single lazily-created `Audio` element per kind
(`${import.meta.env.BASE_URL}assets/msg_received.mp3` /
`.../msg_received_DM.mp3`), `.play().catch(() => {})`. Autoplay is satisfied
because users must click Join (user activation) before any chat can arrive.
Rules: play only for others' messages, only when the relevant conversation is
not the one currently open. (Foreground-only; background/closed-app
notification sound belongs to phase 2 push.)

## 7. Error handling & edge cases

- `chat-error` renders inline in the composer area of the relevant
  conversation (e.g. "no such user"), does not clear the draft text.
- Text: trim; reject empty and > 1000 chars (server is authoritative, client
  enforces the same limit with `maxLength`).
- Sending a DM to an offline user: stored; they get it (and unread counts) via
  `chat-state` on next join.
- Nickname deleted mid-conversation: DM messages resolve the nickname at fetch
  time; deleted users render as "unknown user" and DMs to them are rejected.
- Same account on two devices: both receive DMs; ticks and watermarks are
  shared (idempotent server updates).
- WS drops between send and echo: no optimistic state exists, so nothing to
  roll back; the sender simply resends after reconnect.
- Multi-user spam: server caps 1000 chars and stores every message; no
  rate limit in v1 (small trusted invite-only server) — revisit if abused.

## 8. Testing

Server (jest, following the existing `index.test.js` WS harness):

- `room-chat` stores in SQLite and broadcasts `room-chat-message` to all
  joined clients.
- Room history prunes at 200.
- `dm-send` to an offline user stores the message; their `chat-state` on join
  contains it and the watermark yields the right unread count.
- `dm-send` to an unknown nickname → `chat-error`, nothing stored.
- `dm-delivered` → `delivered_at` set, sender notified, duplicate ACK is
  idempotent.
- `dm-read` advances the watermark and notifies the sender; sender's view of
  ticks = ids ≤ lastId.
- `room-read` advances the room watermark.
- Empty/overlong text rejected.

Client: manual on the deployed server using the usual phone + PC setup —
sound per kind, badges (chevron total, per-user, room), ticks, collapse/open
on mobile and desktop widths, DM with a third user.

## 9. Rollout

1. Commit 1 — **diag removal** (isolated): strip all TEMP-DIAG from
   `client/src/hooks/useRoom.js` (`?bgdiag=1`/localStorage block, on-screen
   panel + sampler, every `bgLog`/`bgAttachTrack` call site, and the
   `diagLagInterval`, `diagStateInterval`, `longTaskObserver`, pump-interval
   extras). Keep the PiP keep-alive feature, its banner, and the Stats panel.
2. Commit 2 — **chat feature** per this spec (server first, then client).
3. Deploy; user tests on phone + PC against the LAN server as usual.
