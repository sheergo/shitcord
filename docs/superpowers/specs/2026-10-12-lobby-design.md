# Lobby and join-on-demand — design

Logging in no longer drops you into the call, mic live, at whatever the
others are doing. You land in a **lobby**: the room's occupants are visible,
the app works as usual minus voice, and joining the call is a deliberate tap.
The same change lets admins remove someone from the call without throwing
them off the app — kick stops being a disconnect.

## 1. Goal

- After login (and after a reload) you are connected but **not in the room**.
- The lobby shows who *is* in the room (up to `MAX_PARTICIPANTS` = 5), with
  enough state to decide whether to join (muted, sharing a screen).
- The chat dock — room chat and DMs — works fully from the lobby. A lobby
  user is *online*: DMs arrive live, push stays suppressed as today.
- Mic permission, the audio graph and the call UI are all created by the
  **Join** tap, and torn down again on **Leave room**.
- **Kick** moves the target back to the lobby instead of closing the socket.

## 2. Non-goals

- No multiple rooms, room creation, or membership/assignment. (Considered and
  deliberately dropped: one room, one lobby.)
- No bans or cooldowns — a kicked user can re-enter immediately.
- No auto-reconnect after a dropped connection or server restart; the
  existing interrupted/disconnected screens stay.
- No change to push delivery, DM routing, the heartbeat, room capacity,
  watermarks or the codec/audio pipeline itself.
- No new dependencies, no server-rendered lobby.

## 3. Server model (`server/index.js`)

A socket now has two states: **lobby** (authenticated — receives presence and
chat) and **in-room** (additionally sends and receives call data). The
existing maps are kept, with one addition:

- `authedSockets: Set<WebSocket>` — every authenticated socket, lobby or
  in-room. Added on `join`, removed on `close`.
- `participants: Map<WebSocket, …>` — unchanged meaning: **in-room only**.
- `uidToSockets` — unchanged: any authenticated socket. DM routing and push
  suppression therefore treat a lobby user as online, which is the point.

Two broadcast scopes replace today's single `broadcast()`:

- `broadcastPresence(msg)` → `authedSockets`: roster changes (`user-joined`,
  `user-left`, `user-muted`, `user-unmuted`) and screen-share announcements
  (`screen-started`, `screen-stopped`) and `room-chat-message` — the lobby
  reads and writes the room chat.
- `broadcastRoom(msg)` → `participants`: `speaking`, `latency-update`,
  `screen` frames, and the binary audio relay. Call data never leaves the
  room.

### Protocol

Client → server:

| message | meaning |
|---|---|
| `join {token}` | authenticate. Reply: `joined`, then `chat-state` (as today). Socket is in the **lobby**. |
| `enter-room` | enter the voice room. Reply: `entered-room` or `room-error`. |
| `leave-room` | leave the voice room, stay connected. |
| everything else | unchanged (`mute`, `screen-*`, `speaking`, `ping`, `latency`, `room-chat`, `dm-*`, `room-read`). Call/chat messages that require the room are ignored unless in-room. |

Server → client:

| message | sent to | meaning |
|---|---|---|
| `joined` | joiner | roster + active screen share; **you are in the lobby** |
| `chat-state` | joiner | unchanged payload |
| `entered-room` | joiner | roster + screen share; you are in the room, start audio |
| `room-error {message}` | joiner | non-fatal enter refusal — `room full` |
| `kicked {by, reason}` | target | removed from the room — `reason: 'admin' \| 'replaced'`; socket stays open |
| presence + chat events | all authed | see scopes above |

### Rules

- Capacity (`participants.size >= MAX_PARTICIPANTS`) and the duplicate
  nickname / same-account takeover checks move from `join` to `enter-room`.
- Takeover (same account enters from a second socket) now sends the **old**
  socket `kicked {reason:'replaced'}` and moves it to the lobby — it no
  longer terminates it; the old device keeps its session and chat.
- `leave-room`: remove from `participants` (keep in `authedSockets` and
  `uidToSockets`), `broadcastPresence(user-left)`.
- `enter-room` while already in the room, and `leave-room` while not in it,
  are no-ops.
- `close`: remove from `authedSockets` and `uidToSockets` **always**;
  `user-left` only if the socket was in the room.
- `POST /api/kick` (piece-1 route) changes target handling: the target must
  have an in-room socket (else `400 'not in the room'`); on success it gets
  `kicked {by: <admin nickname>, reason: 'admin'}` and is removed from
  `participants` — the socket is **not** closed. Admin/self checks unchanged.

## 4. Client model

`useRoom` keeps ownership of the single socket. New state and actions:

- `inRoom` (boolean), `enterRoom()`, `leaveVoice()`, `roomError` (string,
  cleared on the next attempt). The existing full-teardown path is renamed
  in meaning: today's `leaveRoom()` (socket + token) becomes `endSession()`
  and is only used for log out.
- `joined` → connected, `inRoom = false`. `entered-room` → `inRoom = true`.
  `room-error` → `inRoom` unchanged, message surfaced in the lobby.
  `kicked` → `inRoom = false`, banner text derived from
  `by`/`reason` ("Removed by alice" / "Signed in from another device").

**Audio lifecycle.** The mount effect today sets up the socket *and* the
whole audio stack. It splits: mount keeps the socket + chat; `enter-room`
runs today's audio setup (Opus/RNNoise init, `getUserMedia`, playback
context, remote-player wiring, Android PiP element) — shaped exactly like
today's mount path so the autoplay/PiP activation behaves the same, now with
a **fresh tap** instead of the stale one the code comments complain about.
`leave-room` runs the audio half of today's cleanup (mic tracks, contexts,
remote players, decoders) and keeps the socket, chat and participant state.

**Components.** `Room.jsx` becomes a shell: when `inRoom` it renders today's
call UI unchanged; otherwise it renders a new **`Lobby`**
(`client/src/components/Lobby.jsx`):

```
┌─ LOBBY ───────────────────┐
│ In the room (2/5)         │
│   ● alice  ● bob 🔇       │
│   🖥 alice is sharing      │
│        [ JOIN ROOM ]      │
│  (banner: kicked/room full)│
└───────────────────────────┘
```

- Occupants listed with muted/sharing flags; Join disabled with a note at
  5/5.
- The chat dock renders in both states (unchanged component).
- The top bar (title + `SettingsMenu`) renders in both; **Log out** moves
  into `SettingsMenu` (a new `onLogOut` prop; the stats toggle stays
  call-only). The call's bottom-bar **Leave** becomes **Leave room**
  (→ lobby). The kicked full-screen is removed — kicks land in the lobby
  with a banner.
- Drop/disconnect screens keep today's copy and behaviour.

## 5. Files

- `server/index.js` — states, broadcast scopes, protocol, kick rework.
- `client/src/hooks/useRoom.js` — state machine, audio split, new actions.
- `client/src/Room.jsx` — shell + lobby branch; leave/log-out split.
- `client/src/components/Lobby.jsx` — new.
- `client/src/components/SettingsMenu.jsx` — log-out entry.
- `client/src/components/BottomBar.jsx` — Leave room label/wiring.
- No `server/db.js` changes; no dependency changes.

## 6. Edge cases & risks

- **Room fills while you sit in the lobby** — `enter-room` → `room-error`,
  shown inline; retry when someone leaves.
- **Reload while in the room** — you land in the lobby (the token persists;
  the call is not auto-rejoined). This is the intended consequence of the
  goal, worth a banner-free plain lobby.
- **Same account, two devices** — the newer `enter-room` replaces the older
  (older socket → lobby, banner "Signed in from another device").
- **The risky refactor is the audio split** (PiP/autoplay activation on
  Android). Mitigation: the enter path is the same sequence as today's mount
  path, only re-triggered.
- `scripts/e2e-smoke.js` still finds no login form after reload (assertion
  holds), but its flow now needs a Join tap after login if it is ever run.
  Not modified here.

## 7. Verification

Project-owner preference: no new automated tests. Verification is a live
script against the real server (join → lobby state, presence visible to a
lobby socket, enter/leave cycles, full-room refusal, kick-to-lobby, DM
delivery to a lobby socket) plus a manual pass of the app (login → lobby →
join → leave → kick, on desktop and one mobile browser). The existing jest
suite is untouched by the server changes it does not exercise.
