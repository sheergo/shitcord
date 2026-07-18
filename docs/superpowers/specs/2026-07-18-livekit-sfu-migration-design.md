# LiveKit SFU Migration + UI Redesign

**Date:** 2026-07-18
**Status:** Spec

## Overview

Replace the custom WebSocket relay architecture with LiveKit SFU for all media (audio + screen sharing). Redesign the UI to a single-plane layout with user circles, icon-only controls, and an inline expandable screen share view.

## Motivation

- **Audio delay grows unbounded** due to manual jitter buffer drift (separate capture/playback AudioContext clocks) — partially fixed with clamp, but fundamentally fragile
- **Screen sharing stutters** because JPEG frames (canvas.toDataURL → base64 → JSON → WebSocket) compete with audio on a shared transport and clog the main thread
- **LiveKit config already exists** in the repo (livekit.yaml, env vars) but was never integrated
- Custom protocol maintenance burden: manual Opus pipeline, binary packet format, jitter buffer, ping/latency tracking — all things LiveKit handles

## Architecture

### Before
```
Client ──WebSocket──┐
Client ──WebSocket──┤─ Node.js (auth + relay + broadcast)
Client ──WebSocket──┘
```
- Single WebSocket per client carries: Opus audio (binary) + screen JPEG (base64 JSON)
- Server copies every packet to every peer (no selectivity)
- All encoding/decoding is manual (Opus WASM, canvas JPEG)

### After
```
Client ──WebRTC──┐
Client ──WebRTC──┤─ LiveKit SFU (forwards only)
Client ──WebRTC──┘
                │
         POST /api/join
                │
         Node.js (auth only, issues LiveKit tokens)
```
- Node.js no longer touches media — issues LiveKit access tokens on join
- LiveKit handles: Opus encoding/decoding, H.264 video encoding, jitter buffering, packet loss concealment, simulcast, bandwidth estimation
- RNNoise WASM retained: runs on the captured audio track before handing to LiveKit

### Infrastructure

- **docker-compose.yml** adds `livekit-server` service
- LiveKit exposes port 7880 (internal, not exposed to internet — nginx proxies WebRTC doesn't need HTTP proxy)
- LiveKit UDP port range 7881-7882 for WebRTC media (exposed directly)
- Node.js container shrinks: removes WebSocket server code, keeps only auth endpoint

### VPS Resource Budget (Alpine, 512MB RAM)

| Process | RAM |
|---------|-----|
| OS (Alpine) | ~80-100MB |
| nginx | ~10-15MB |
| Node.js (auth only) | ~25-30MB |
| LiveKit Server (Go, 2-3 peers) | ~40-60MB |
| **Total** | **~155-205MB** |

CPU: Near-zero server-side. All encoding/decoding is client-side (browser hardware H.264 encoder). LiveKit in SFU mode does no transcoding — packet forwarding only.

## Client Architecture

### Dependencies

- Add: `livekit-client` (~80KB gzipped)
- Keep: `@shiguredo/rnnoise-wasm`, `react`, `react-dom`, `tailwindcss`, `vite`
- Keep: `libopus-wasm` until migration verified (fallback), then remove

### Component Tree

```
App
├── JoinScreen          (password + nickname form)
│
└── RoomScreen
    ├── UserGrid        (normal mode — circular avatars, centered)
    │   └── UserBadge   (×N — avatar circle, nickname, mute/deafen icons)
    │
    ├── ScreenView      (screen share mode — shown when someone is sharing)
    │   ├── UserList    (left sidebar — rounded squares, stacked)
    │   │   └── UserBadge (×N — same component, squircle variant)
    │   ├── StreamPane  (the video stream, fills remaining space)
    │   │   └── FullscreenToggle
    │   └── ScreenAudioSlider
    │
    └── BottomBar       (always visible)
        ├── ScreenShareButton   (🖥️ icon, green when active)
        ├── VolumeSlider        (🔊 popover slider)
        └── LeaveButton         (📞 icon, red)
```

`UserGrid` and `ScreenView` are mutually exclusive — one renders at a time based on whether any participant has an active screen share track.

### State Shape (useRoom hook)

```js
{
  participants: Map<sid, {
    sid: string,
    nickname: string,
    isLocal: boolean,
    isSpeaking: boolean,
    isMuted: boolean,
    isDeafened: boolean,    // local-only
    isSharing: boolean,
    audioLevel: number,     // 0-100
    connectionQuality: 'excellent' | 'good' | 'poor' | 'lost',
    audioTrack: LocalAudioTrack | RemoteAudioTrack | null,
    videoTrack: RemoteVideoTrack | null,
  }>,
  roomState: 'disconnected' | 'connecting' | 'connected' | 'error',
  error: string | null,
}
```

### RNNoise Integration

RNNoise runs client-side before audio enters LiveKit:

```
getUserMedia({audio}) → AudioWorklet (accumulate 20ms frames) →
  RNNoise WASM (denoiseFloat) → processed MediaStreamTrack →
  LiveKit LocalAudioTrack → WebRTC to SFU
```

LiveKit accepts a pre-processed `MediaStreamTrack`, so the existing worklet + RNNoise pipeline feeds into LiveKit instead of the old `encodeOpus → ws.send`.

### UserBadge Component

Single component, two variants via `variant` prop:
- `circle`: large circular avatar, muted/deafened icons overlayed at corners
- `squircle`: rounded rectangle, same icon placement, used in left sidebar during screen share

**Color scheme (per user):**
Each user gets a deterministic color derived from their nickname (hash → hue). Speaking state adds a colored ring/pulse animation.

**Icons (replacing button+text):**
- 🎤 Mic muted indicator (red slash through mic)
- 🔊 Deafened indicator (speaker with X)
- 🟢 Screen sharing indicator (on the sharer's badge)
- All other controls move to BottomBar as icon-only buttons

### Screen Share Behavior

1. User clicks 🖥️ in BottomBar → browser `getDisplayMedia` → LiveKit `publishScreenTrack()`
2. All peers receive `TrackSubscribed` event with screen video track
3. Each peer's UI transitions: `UserGrid` → `ScreenView`
   - User circles → squares, stacked left
   - Stream fills remaining space
4. Sharer's badge shows 🟢 indicator
5. Clicking another user's sharer badge → expands their stream (only one stream at a time, 5-user room)
6. Fullscreen button `[⛶]` in StreamPane corner → `element.requestFullscreen()`
7. Sharer stops → `unpublishScreenTrack()` → UI transitions back to `UserGrid`

### BottomBar (always visible, icon-only)

| Button | Icon | Action |
|--------|------|--------|
| Screen Share | 🖥️ (green when active) | `publishScreenTrack()` / `unpublishScreenTrack()` |
| Volume | 🔊 (popover slider) | Master output volume |
| Leave | 📞 (red) | `room.disconnect()` |

Per-user mute: click on a user's badge to toggle (or icon on the badge itself).

## Server Changes

### Node.js (server/index.js)

**Remove:** Entire WebSocket server (~80 lines), participant tracking, binary relay, mute/screen/speaking broadcast logic.

**Keep:** Express app, `/api/join`, `/api/health`.

**Modify `/api/join`:** Instead of issuing a custom JWT for WebSocket auth, issue a LiveKit access token:

```js
const { AccessToken } = require('livekit-server-sdk');

app.post('/api/join', (req, res) => {
  // validate password + nickname (same as before)
  const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
    identity: nickname.trim(),
    name: nickname.trim(),
  });
  at.addGrant({ roomJoin: true, room: 'lobby' });
  res.json({ token: at.toJwt(), url: process.env.LIVEKIT_URL });
});
```

**Dependencies:** Add `livekit-server-sdk`, remove `ws`.

### docker-compose.yml

Add LiveKit service:

```yaml
services:
  voxroom:
    # ... same as before, minus WebSocket proxy needs

  livekit:
    image: livekit/livekit-server:v1.7
    command: --config /etc/livekit.yaml
    volumes:
      - ./livekit.yaml:/etc/livekit.yaml:ro
    network_mode: host  # or expose specific ports
    restart: unless-stopped
```

### livekit.yaml (existing, verify)

Already configured with:
- Port 7880, UDP 7881-7882
- Room max 5 participants
- Dev key for auth

## What Gets Deleted

| File | Action | Reason |
|------|--------|--------|
| `server/index.js` WebSocket code | Remove ~80 lines | Replaced by LiveKit |
| `client/src/opus.js` | Remove | LiveKit handles Opus internally |
| `client/public/opus-worklet.js` | Remove | Only RNNoise worklet stays |
| `client/src/hooks/useRoom.js` manual audio pipeline | Remove ~400 lines | Replaced by LiveKit SDK calls |
| Canvas JPEG screen capture loop | Remove | Replaced by `publishScreenTrack()` |
| Manual jitter buffer (`flushQueue`, `nextStartTime`) | Remove | LiveKit's built-in jitter buffer |
| `ws` npm dependency (server) | Remove | No more WebSocket server |
| `libopus-wasm` npm dependency (client) | Remove (after verify) | No more manual Opus |

## What Stays

| File/Feature | Action |
|--------------|--------|
| `client/src/rnnoise.js` | Keep — feeds into LiveKit track |
| RNNoise AudioWorklet | Keep — accumulates 20ms frames, denoises, passes to LiveKit |
| User volume controls | Keep — gain nodes on remote audio tracks |
| `server/index.js` auth endpoints | Keep — modified to issue LiveKit tokens |
| nginx reverse proxy | Keep — serves static client + proxies `/api/` |
| TailwindCSS + Vite | Keep |
| Docker + CI pipeline | Keep — add LiveKit container |

## UI Layouts

### Normal Mode (no screen share)
```
┌─────────────────────────────────────────────┐
│                                             │
│          ┌──────┐  ┌──────┐  ┌──────┐      │
│          │ You  │  │ Bob  │  │Alice │      │
│          │ 🎤🔇  │  │  🔊  │  │ 🔊 🟢│      │
│          └──────┘  └──────┘  └──────┘      │
│                                             │
│          🖥️ share    🔊 vol    📞 leave      │
└─────────────────────────────────────────────┘
```

### Screen Share Mode (Alice sharing)
```
┌─────────────────────────────────────────────┐
│ ┌────────┐  ┌─────────────────────────┐ [⛶]│
│ │  You   │  │                         │    │
│ │  🎤🔇   │  │   Alice's Screen       │    │
│ └────────┘  │                         │    │
│ ┌────────┐  │                         │    │
│ │  Bob   │  │                         │    │
│ │  🔊    │  │                         │    │
│ └────────┘  │                         │    │
│ ┌────────┐  │                         │    │
│ │ Alice  │  └─────────────────────────┘    │
│ │ 🔊 🟢  │                                 │
│ └────────┘                                 │
│          🖥️ share    🔊 vol    📞 leave     │
└─────────────────────────────────────────────┘
```

### Fullscreen
StreamPane fills the entire viewport. `[⛶]` toggles back. Escape key also exits fullscreen (browser default).

## Error Handling

- **LiveKit connection failure**: Show "Reconnecting..." overlay, auto-retry
- **Token expired**: Redirect to JoinScreen with error message
- **Room full**: Show "Room full (max 5)" on JoinScreen
- **getUserMedia denied**: Show permission error with instructions
- **getDisplayMedia denied/cancelled**: Silently cancel (user chose not to share)
- **Track publish failure**: Toast notification, retry button

## Testing

- Server: existing `/api/join` and `/api/health` tests updated for LiveKit token format
- Client: Manual testing (browser-based media APIs not easily automatable in CI)
- LiveKit: Can test locally with `livekit-server --dev` before deploying
