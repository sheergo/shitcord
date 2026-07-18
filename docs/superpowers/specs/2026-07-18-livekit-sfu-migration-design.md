# Screen Sharing Overhaul + UI Redesign

**Date:** 2026-07-18
**Status:** Spec

## Overview

Fix screen sharing delay and stuttering by replacing JPEG canvas capture with WebCodecs H.264 hardware encoding. Redesign the UI to a single-plane layout with user circles, icon-only controls, and an inline expandable screen share view. Infrastructure and deployment remain unchanged — single port 9600, same WebSocket relay, same Docker/nginx/supervisor stack.

## Motivation

- **Screen sharing stutters and delays** because JPEG frames (canvas.toDataURL → base64 → JSON → WebSocket) at 720p/30fps produce 40-100KB per frame → 3+ MB/s over the shared WebSocket, clogging audio packets
- **Canvas JPEG is CPU-intensive** on the main thread — competes with audio RNNoise + React rendering
- **Base64 adds 33% overhead** to already-large JPEG frames
- **MJPEG has no inter-frame compression** — every frame is a keyframe, wasting bandwidth
- **Infrastructure constraint**: single port 9600, no extra ports or services allowed — WebSocket relay stays

## Architecture

### Before
```
getDisplayMedia → <video> → canvas.drawImage → toDataURL('image/jpeg', 0.4)
→ base64 string (40-100KB) → JSON → WebSocket → relay → peers
```

### After
```
getDisplayMedia → MediaStreamTrackProcessor → VideoEncoder (H.264, hardware)
→ encoded NAL units (~3-15KB per frame) → WebSocket binary → relay → peers
→ VideoDecoder (receiver) → <canvas> or direct <video> playback
```

- **Audio**: unchanged — Opus over WebSocket relay with RNNoise (our delay fix stays)
- **Screen video**: WebCodecs H.264 replaces MJPEG canvas — 70-80% bandwidth reduction, hardware-accelerated encoding, inter-frame compression (I/P frames)
- **Screen audio**: unchanged — Opus AudioWorklet over WebSocket
- **Deployment**: zero changes to docker-compose, nginx, supervisor, CI pipeline
- **Port**: 9600 only, unchanged

### WebSocket Binary Protocol Update

Current screen frame format (JSON text):
```
{ type: 'screen', data: '<base64 JPEG>' }
```

New screen frame format (binary, same encoding as audio):
```
[2B nickLen LE][nickname UTF-8][streamType 1B = 2][H.264 NAL unit bytes]
```

streamType values:
- 0 = mic audio (unchanged)
- 1 = screen audio (unchanged)
- 2 = screen video (new)

This reuses the existing server relay code — server just broadcasts binary packets, no changes needed.

## Client Architecture

### Dependencies

- **No new npm dependencies** — WebCodecs is a browser API (Chrome 94+, Edge 94+, no Firefox yet)
- Keep: `libopus-wasm`, `@shiguredo/rnnoise-wasm`, `react`, `react-dom`, `tailwindcss`, `vite`
- Consider: `mp4-muxer` or `mux.js` for H.264 container if needed for decoder side (TBD during implementation)

### WebCodecs H.264 Pipeline

**Encoder (sender):**
```js
const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
const track = stream.getVideoTracks()[0];

const processor = new MediaStreamTrackProcessor({ track });
const reader = processor.readable.getReader();

const encoder = new VideoEncoder({
  output: (chunk) => {
    // Send encoded chunk over WebSocket as binary
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    ws.send(prependHeader(data, streamType: 2));
  },
  error: (e) => console.error('H.264 encode error:', e),
});

encoder.configure({
  codec: 'avc1.4d0028',  // H.264 Constrained Baseline, Level 4.0
  width: 1280,
  height: 720,
  bitrate: 1_000_000,    // 1 Mbps at 720p30 — looks clean for screen content
  framerate: 30,
  bitrateMode: 'constant',
});

// Read raw frames and encode
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  encoder.encode(value, { keyFrame: frameCount % 90 === 0 }); // keyframe every 3s
  value.close();
  frameCount++;
}
```

**Decoder (receiver):**
```js
const decoder = new VideoDecoder({
  output: (frame) => {
    // Render to canvas or video element
    renderFrame(frame);
    frame.close();
  },
  error: (e) => console.error('H.264 decode error:', e),
});

decoder.configure({ codec: 'avc1.4d0028' });

// On receiving H.264 chunk from WebSocket:
const chunk = new EncodedVideoChunk({
  type: isKeyFrame ? 'key' : 'delta',
  data: receivedBuffer,
  timestamp: timestamp,
});
decoder.decode(chunk);
```

### Fallback Strategy

WebCodecs requires Chrome/Edge (not Firefox). Fallback:
- Detect `window.VideoEncoder` availability
- If available → WebCodecs H.264 (new path)
- If not → canvas JPEG (current path, works everywhere)
- Firefox users get the current JPEG path (acceptable since they're likely a minority)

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

`UserGrid` and `ScreenView` are mutually exclusive — one renders based on whether any participant has an active screen share.

### State Shape (useRoom hook)

Refactored but keeps WebSocket foundation — removes manual audio pipeline refs that are no longer needed:

```js
{
  participants: [{ nickname, isLocal, isSpeaking, isMuted, isSharing, audioLevel }],
  roomState: 'disconnected' | 'connecting' | 'connected' | 'error',
  error: string | null,
  isMuted: boolean,
  isDeafened: boolean,
  screenTrack: { from, hasAudio, stream?: MediaStream } | null,
  screenVideoTrack: MediaStreamTrack | null,  // receiver side: decoded video
}
```

### UserBadge Component

Single component, two variants via `variant` prop:
- `circle`: large circular avatar, mute/deafen icons overlayed at corners
- `squircle`: rounded rectangle, same icon placement, left sidebar in screen share mode

**Color scheme (per user):**
Deterministic color from nickname hash → hue. Speaking adds colored ring/pulse animation.

**Icons on badge:**
- 🎤 Mic muted indicator (your own badge = you're muted; others' = they're muted)
- 🔊 Deafen indicator (your own badge only)
- 🟢 Screen sharing indicator (on the sharer's badge)

**Hover:** shows nickname + connection quality dot

### Screen Share Behavior

1. User clicks 🖥️ in BottomBar → browser `getDisplayMedia({ video: true, audio: true })`
2. Video track → WebCodecs encoder → H.264 chunks → WebSocket binary (streamType: 2)
3. Audio track → Opus AudioWorklet → WebSocket binary (streamType: 1, unchanged)
4. Server relays to peers (same relay code, no changes)
5. All peers receive `screen-started` JSON message → UI transitions to `ScreenView`
6. Receiver decodes H.264 chunks via WebCodecs `VideoDecoder` → renders to `StreamPane`
7. Sharer stops → `screen-stopped` JSON message → UI transitions back to `UserGrid`
8. Fullscreen: `[⛶]` in StreamPane → `element.requestFullscreen()`, escape to exit

### BottomBar (always visible, icon-only)

| Button | Icon | Action |
|--------|------|--------|
| Screen Share | 🖥️ (green when active) | startScreenShare() / stopScreenShare() |
| Volume | 🔊 (popover slider) | Master output volume |
| Leave | 📞 (red) | leaveRoom() |

Per-user local mute/unmute: click your own badge's mic icon.
Per-user remote mute: click another user's badge to toggle hearing them.

### Audio (unchanged from current)

- RNNoise WASM denoiser on mic capture
- Opus encode/decode via libopus-wasm
- WebSocket binary relay (streamType: 0 for mic, 1 for screen audio)
- Jitter buffer with the clamp fix already applied
- Screen audio capture: same AudioWorklet pipeline, streamType: 1

## Server Changes

**None.** The WebSocket relay in `server/index.js` broadcasts binary packets unchanged. The new streamType value (2) passes through without modification. JSON messages for `screen-started` and `screen-stopped` remain the same.

The only addition: add a `hasVideoCodec` field to the `screen-started` message so receivers know to expect H.264 binary packets (streamType 2) vs the old base64 JSON format:

```json
{ "type": "screen-started", "nickname": "Alice", "hasAudio": true, "codec": "h264" }
```

## Deployment

**No changes.** Dockerfile, docker-compose.yml, nginx/nginx.conf, supervisord.conf, .gitlab-ci.yml remain identical. Single port 9600. No new services. No new ports.

## What Changes

| File | Change |
|------|--------|
| `client/src/hooks/useRoom.js` | Refactor: remove canvas JPEG capture loop, add WebCodecs H.264 encoder/decoder, UI state for ScreenView mode |
| `client/public/opus-worklet.js` | Unchanged (audio capture) |
| `client/src/opus.js` | Unchanged (audio encode/decode) |
| `client/src/rnnoise.js` | Unchanged (noise suppression) |
| `server/index.js` | Add `codec` field to `screen-started` message (1 line) |
| New: `client/src/h264.js` | WebCodecs H.264 encoder + decoder wrapper |
| New: `client/src/components/UserBadge.jsx` | User badge component (circle/squircle variants) |
| New: `client/src/components/UserGrid.jsx` | Centered grid of UserBadge circles |
| New: `client/src/components/ScreenView.jsx` | Screen share layout (sidebar + stream) |
| New: `client/src/components/StreamPane.jsx` | H.264 video renderer + fullscreen |
| New: `client/src/components/BottomBar.jsx` | Icon-only control bar |
| Rewrite: `client/src/components/Room.jsx` | Wire new components |
| Rewrite: `client/src/components/Join.jsx` | May stay similar, review during plan |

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
StreamPane fills entire viewport. Toggle back with `[⛶]` or Escape.

## Error Handling

- **WebCodecs not supported**: Fall back to canvas JPEG path (Firefox)
- **encoder.configure() fails**: Try fallback codec `avc1.42001E` (Baseline), then fall back to JPEG
- **Decoder fails on a chunk**: Request keyframe from sender via JSON message, skip corrupted chunk
- **getDisplayMedia denied**: Silently cancel (user chose not to)
- **getUserMedia denied**: Show permission error
- **WebSocket disconnect**: Show "Reconnecting..." overlay, reconnect with exponential backoff

## Testing

- **Server**: existing tests unchanged (no server code changes)
- **Client**: manual testing in Chrome (WebCodecs primary path) + Firefox (JPEG fallback)
- **Screen quality**: verify H.264 at 720p/30fps with screen content (text remains sharp)
- **Bandwidth**: verify H.264 uses ~0.5-1 Mbps vs ~3+ Mbps for JPEG
