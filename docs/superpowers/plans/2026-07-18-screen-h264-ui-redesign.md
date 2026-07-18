# Screen Sharing Overhaul + UI Redesign — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace canvas JPEG screen capture with WebCodecs H.264 hardware encoding, and redesign the UI to a single-plane layout with user circles, icon-only controls, and an inline expandable screen share view.

**Architecture:** Keep the existing WebSocket relay for both audio and screen video. Add a WebCodecs H.264 encoder (sender) and decoder (receiver) pipeline. New UI components replace the old sidebar+controls+viewer layout. No infrastructure changes — single port 9600, same deployment.

**Tech Stack:** React 18, TailwindCSS 3, Vite 5, WebCodecs API (Chrome/Edge), libopus-wasm, RNNoise WASM

## Global Constraints

- Single port 9600 only — no new ports, no new services, no deployment changes
- WebSocket relay stays — server broadcasts binary packets unchanged
- Audio pipeline unchanged — RNNoise WASM, libopus-wasm, Opus encode/decode all stay
- WebCodecs is Chrome/Edge only — Firefox falls back to current JPEG path
- 720p 30fps screen share target
- No new npm dependencies

---

### Task 1: H.264 WebCodecs Pipeline Module

**Files:**
- Create: `client/src/h264.js`

**Interfaces:**
- Produces: `createH264Encoder(track, onChunk)` → `{ stop(): void }` — starts encoding a MediaStreamTrack, calls `onChunk(encodedChunk: EncodedVideoChunk)` for each encoded frame
- Produces: `createH264Decoder(onFrame)` → `{ decode(chunk: EncodedVideoChunk): void, close(): void }` — decoder that calls `onFrame(frame: VideoFrame)` for each decoded frame
- Produces: `isH264Supported(): boolean` — checks `window.VideoEncoder` availability
- Produces: `SCREEN_CODEC` — `'avc1.4d0028'` (H.264 Constrained Baseline, Level 4.0)

- [ ] **Step 1: Write the module**

```js
// client/src/h264.js — WebCodecs H.264 encoder + decoder for screen sharing

export const SCREEN_CODEC = 'avc1.4d0028'; // H.264 Constrained Baseline, Level 4.0
const WIDTH = 1280;
const HEIGHT = 720;
const BITRATE = 1_000_000; // 1 Mbps
const FRAMERATE = 30;
const KEYFRAME_INTERVAL = 90; // keyframe every 3 seconds at 30fps

/** Check if WebCodecs API is available in this browser. */
export function isH264Supported() {
  return typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
}

/**
 * Start encoding a MediaStreamTrack as H.264.
 * Calls onChunk(EncodedVideoChunk) for each encoded frame.
 * Returns { stop } to stop encoding.
 */
export function createH264Encoder(track, onChunk) {
  let frameCount = 0;
  let stopped = false;

  const processor = new MediaStreamTrackProcessor({ track });
  const reader = processor.readable.getReader();

  const encoder = new VideoEncoder({
    output: (chunk) => {
      if (stopped) return;
      onChunk(chunk);
    },
    error: (e) => {
      console.error('H.264 encoder error:', e);
    },
  });

  encoder.configure({
    codec: SCREEN_CODEC,
    width: WIDTH,
    height: HEIGHT,
    bitrate: BITRATE,
    framerate: FRAMERATE,
    bitrateMode: 'constant',
  });

  // Read raw VideoFrame from track and pump into encoder
  async function pump() {
    try {
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done || stopped) break;

        const isKey = frameCount % KEYFRAME_INTERVAL === 0;
        encoder.encode(value, { keyFrame: isKey });
        value.close();
        frameCount++;
      }
    } catch (e) {
      if (!stopped) console.error('H.264 encoder pump error:', e);
    }
  }

  pump();

  return {
    stop() {
      stopped = true;
      try { reader.cancel(); } catch { /* ignore */ }
      try { encoder.close(); } catch { /* ignore */ }
    },
  };
}

/**
 * Create an H.264 decoder.
 * Calls onFrame(VideoFrame) for each decoded frame.
 * Returns { decode, close }.
 */
export function createH264Decoder(onFrame) {
  let configured = false;

  const decoder = new VideoDecoder({
    output: (frame) => {
      onFrame(frame);
    },
    error: (e) => {
      console.error('H.264 decoder error:', e);
    },
  });

  return {
    decode(chunk) {
      if (!configured) {
        decoder.configure({ codec: SCREEN_CODEC });
        configured = true;
      }
      try {
        decoder.decode(chunk);
      } catch (e) {
        console.error('H.264 decode error:', e);
      }
    },
    close() {
      try { decoder.close(); } catch { /* ignore */ }
    },
  };
}
```

- [ ] **Step 2: Verify syntax**

```bash
cd client && node -e "try { new Function(require('fs').readFileSync('src/h264.js','utf8')); console.log('Syntax OK'); } catch(e) { console.log('FAIL:', e.message); }"
```

Expected: `Syntax OK`

- [ ] **Step 3: Commit**

```bash
git add client/src/h264.js
git commit -m "feat: add WebCodecs H.264 encoder/decoder module"
```

---

### Task 2: Server — Signal H.264 codec in screen-started message

**Files:**
- Modify: `server/index.js:159` (inside `screen-start` case)

**Interfaces:**
- Produces: `screen-started` JSON now includes `"codec": "h264"` — receivers check this to know screen video comes as binary H.264 (streamType 2) instead of base64 JPEG JSON

- [ ] **Step 1: Add codec field**

In `server/index.js`, inside the `case 'screen-start':` block, change the broadcast line from:

```js
broadcast({ type: 'screen-started', nickname }, ws);
```

to:

```js
broadcast({ type: 'screen-started', nickname, hasAudio: !!msg.hasAudio, codec: 'h264' }, ws);
```

- [ ] **Step 2: Run server tests**

```bash
cd server && npx jest --passWithNoTests
```

Expected: 5 passed

- [ ] **Step 3: Commit**

```bash
git add server/index.js
git commit -m "feat: signal H.264 codec in screen-started message"
```

---

### Task 3: UserBadge Component

**Files:**
- Create: `client/src/components/UserBadge.jsx`

**Interfaces:**
- Consumes: `participant` object `{ nickname, isLocal, isSpeaking, isMuted, isDeafened, isSharing, audioLevel, connectionQuality }`
- Consumes: `variant` — `'circle' | 'squircle'`
- Consumes: `onToggleMute(nickname)` — called when mic icon clicked
- Consumes: `onToggleDeafen()` — called when deafen icon clicked (local only)
- Produces: Rendered user badge

- [ ] **Step 1: Create UserBadge component**

```jsx
// client/src/components/UserBadge.jsx
import { useMemo } from 'react';

/**
 * Deterministic color from nickname hash.
 * Returns { bg, ring } Tailwind classes and a CSS hue value.
 */
function userColor(nickname) {
  let hash = 0;
  for (let i = 0; i < (nickname || '').length; i++) {
    hash = nickname.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return {
    hue,
    bg: `hsl(${hue}, 60%, 25%)`,
    ring: `hsl(${hue}, 70%, 55%)`,
    dim: `hsl(${hue}, 30%, 18%)`,
  };
}

export default function UserBadge({ participant, variant = 'circle', onToggleMute, onToggleDeafen }) {
  const p = participant;
  const colors = useMemo(() => userColor(p.nickname), [p.nickname]);

  const isCircle = variant === 'circle';
  const sizeClass = isCircle ? 'w-24 h-24' : 'w-full h-16';
  const shapeClass = isCircle ? 'rounded-full' : 'rounded-xl';

  const ringStyle = p.isSpeaking
    ? { boxShadow: `0 0 0 3px ${colors.ring}, 0 0 16px ${colors.ring}40` }
    : p.isSharing
    ? { boxShadow: `0 0 0 2px ${colors.ring}` }
    : {};

  return (
    <div
      className={`relative flex flex-col items-center justify-center ${sizeClass} ${shapeClass} transition-shadow duration-200`}
      style={{ backgroundColor: colors.bg, ...ringStyle }}
    >
      {/* Nickname */}
      <span className={`font-semibold truncate px-2 ${isCircle ? 'text-sm' : 'text-xs'}`}>
        {p.nickname || 'Unknown'}
        {p.isLocal ? ' (you)' : ''}
      </span>

      {/* Audio level bar */}
      {p.audioLevel !== undefined && (
        <div className={`${isCircle ? 'w-12' : 'w-16'} h-1 bg-black/30 rounded-full mt-1 overflow-hidden`}>
          <div
            className="h-full rounded-full transition-all duration-150"
            style={{
              width: `${Math.min(100, p.audioLevel * 2000)}%`,
              backgroundColor: p.audioLevel * 2000 < 20 ? '#22c55e' : p.audioLevel * 2000 < 60 ? '#eab308' : '#ef4444',
            }}
          />
        </div>
      )}

      {/* Connection quality dot */}
      {p.connectionQuality && p.connectionQuality !== 'excellent' && (
        <div className={`absolute top-1 right-1 w-2 h-2 rounded-full ${
          p.connectionQuality === 'good' ? 'bg-yellow-400' : 'bg-red-500'
        }`} title={p.connectionQuality} />
      )}

      {/* Icons row */}
      <div className="absolute bottom-1 flex gap-1">
        {/* Mic mute — on own badge toggles self, on others toggles remote mute */}
        <button
          onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
          className={`text-xs leading-none p-0.5 rounded transition-opacity ${
            p.isMuted || p.isDeafened ? 'opacity-100' : 'opacity-40 hover:opacity-80'
          }`}
          title={p.isMuted ? (p.isLocal ? 'Unmute yourself' : `Unmute ${p.nickname}`) : (p.isLocal ? 'Mute yourself' : `Mute ${p.nickname}`)}
        >
          {p.isMuted || p.isDeafened ? '🔇' : '🎤'}
        </button>

        {/* Deafen — local only, shown on own badge */}
        {p.isLocal && (
          <button
            onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
            className={`text-xs leading-none p-0.5 rounded transition-opacity ${
              p.isDeafened ? 'opacity-100 text-red-400' : 'opacity-40 hover:opacity-80'
            }`}
            title={p.isDeafened ? 'Undeafen' : 'Deafen'}
          >
            {p.isDeafened ? '🔇' : '🎧'}
          </button>
        )}

        {/* Screen sharing indicator */}
        {p.isSharing && (
          <span className="text-xs leading-none p-0.5" title={`${p.nickname} is sharing`}>
            🟢
          </span>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/components/UserBadge.jsx
git commit -m "feat: add UserBadge component with circle/squircle variants"
```

---

### Task 4: UserGrid Component

**Files:**
- Create: `client/src/components/UserGrid.jsx`

**Interfaces:**
- Consumes: `participants: Array<Participant>` — list of all room participants
- Consumes: `onToggleMute(participant)` — called when mute icon clicked on a badge
- Consumes: `onToggleDeafen()` — local deafen toggle
- Produces: Centered grid of UserBadge circles

- [ ] **Step 1: Create UserGrid component**

```jsx
// client/src/components/UserGrid.jsx
import UserBadge from './UserBadge';

export default function UserGrid({ participants, onToggleMute, onToggleDeafen }) {
  if (participants.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <p className="text-gray-500 text-sm">No one here yet</p>
      </div>
    );
  }

  return (
    <div className="flex-1 flex items-center justify-center p-8">
      <div className="flex flex-wrap justify-center items-center gap-6 max-w-lg">
        {participants.map((p) => (
          <UserBadge
            key={p.nickname}
            participant={p}
            variant="circle"
            onToggleMute={onToggleMute}
            onToggleDeafen={onToggleDeafen}
          />
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/components/UserGrid.jsx
git commit -m "feat: add UserGrid component for centered circle layout"
```

---

### Task 5: StreamPane Component

**Files:**
- Create: `client/src/components/StreamPane.jsx`

**Interfaces:**
- Consumes: None (manages its own canvas for rendering decoded VideoFrames)
- Produces: `ref` handle — `{ renderFrame(VideoFrame): void, clear(): void, containerRef: RefObject }` — parent calls renderFrame on decoded frames
- Handles: Fullscreen toggle, auto-resize

- [ ] **Step 1: Create StreamPane component**

```jsx
// client/src/components/StreamPane.jsx
import { useRef, useCallback, useEffect } from 'react';

export default function StreamPane({ onFullscreenToggle }) {
  const containerRef = useRef(null);
  const canvasRef = useRef(null);

  // Render a decoded VideoFrame onto the internal canvas
  const renderFrame = useCallback((frame) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Auto-resize canvas to match first frame dimensions
    if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
      canvas.width = frame.displayWidth;
      canvas.height = frame.displayHeight;
    }

    const ctx = canvas.getContext('2d');
    ctx.drawImage(frame, 0, 0);
  }, []);

  const clear = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  // Listen for Escape to handle fullscreen exit
  useEffect(() => {
    function onFullscreenChange() {
      if (!document.fullscreenElement && onFullscreenToggle) {
        // fullscreen exited externally (Escape key)
      }
    }
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [onFullscreenToggle]);

  return (
    <div ref={containerRef} className="relative flex-1 bg-black rounded-lg overflow-hidden border border-gray-800 min-h-0">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full object-contain"
      />

      {/* Fullscreen button — top-right corner */}
      <button
        onClick={() => {
          if (!containerRef.current) return;
          if (document.fullscreenElement) {
            document.exitFullscreen();
          } else {
            containerRef.current.requestFullscreen();
          }
        }}
        className="absolute top-2 right-2 z-10 p-1.5 rounded bg-black/50 hover:bg-black/70 text-white transition-colors"
        title="Toggle fullscreen"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
        </svg>
      </button>
    </div>
  );
}

// Expose imperative handles via a hook pattern
export function useStreamPane() {
  const paneRef = useRef(null);
  return { paneRef };
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/components/StreamPane.jsx
git commit -m "feat: add StreamPane component with canvas rendering and fullscreen"
```

---

### Task 6: ScreenView Component

**Files:**
- Create: `client/src/components/ScreenView.jsx`

**Interfaces:**
- Consumes: `participants: Array<Participant>`
- Consumes: `onToggleMute(participant)`, `onToggleDeafen()`
- Consumes: `screenAudioVolume: number` (0-100), `onScreenAudioVolumeChange(value: number)`
- Consumes: `children` — the StreamPane goes here (so ScreenView owns layout, parent owns StreamPane ref)
- Produces: Sidebar + stream layout

- [ ] **Step 1: Create ScreenView component**

```jsx
// client/src/components/ScreenView.jsx
import UserBadge from './UserBadge';
import { useState } from 'react';

export default function ScreenView({ participants, onToggleMute, onToggleDeafen, screenAudioVolume, onScreenAudioVolumeChange, children }) {
  const [volumeOpen, setVolumeOpen] = useState(false);

  return (
    <div className="flex-1 flex overflow-hidden min-h-0">
      {/* Left sidebar — user squares */}
      <div className="w-44 flex-shrink-0 p-2 space-y-2 overflow-y-auto border-r border-gray-800 bg-gray-900/50">
        {participants.map((p) => (
          <UserBadge
            key={p.nickname}
            participant={p}
            variant="squircle"
            onToggleMute={onToggleMute}
            onToggleDeafen={onToggleDeafen}
          />
        ))}
      </div>

      {/* Stream + screen audio controls */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Stream */}
        {children}

        {/* Screen audio volume bar (when screen has audio) */}
        <div className="flex items-center gap-2 px-3 py-1.5 bg-gray-900 border-t border-gray-800">
          <button
            onClick={() => setVolumeOpen(!volumeOpen)}
            className="text-sm text-gray-400 hover:text-gray-200 transition-colors"
            title="Screen audio volume"
          >
            {'🔊'}
          </button>
          {volumeOpen && (
            <input
              type="range"
              min="0"
              max="100"
              value={screenAudioVolume}
              onChange={(e) => onScreenAudioVolumeChange(Number(e.target.value))}
              className="w-24 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
          )}
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/components/ScreenView.jsx
git commit -m "feat: add ScreenView component with sidebar and stream layout"
```

---

### Task 7: BottomBar Component

**Files:**
- Create: `client/src/components/BottomBar.jsx`

**Interfaces:**
- Consumes: `isMuted: boolean`, `isDeafened: boolean`, `isSharing: boolean`, `micLevel: number`
- Consumes: `onToggleMute()`, `onToggleDeafen()`, `onShareScreen()`, `onLeave()`
- Consumes: `onVolumeChange(value: number)` — 0-100 slider value → parent converts to 0-1 gain
- Produces: Icon-only bottom bar

- [ ] **Step 1: Create BottomBar component**

```jsx
// client/src/components/BottomBar.jsx
import { useState } from 'react';

export default function BottomBar({ isMuted, isDeafened, isSharing, micLevel, onToggleMute, onToggleDeafen, onShareScreen, onLeave, onVolumeChange }) {
  const [volOpen, setVolOpen] = useState(false);
  const [volume, setVolume] = useState(100);

  function handleVolumeChange(value) {
    setVolume(value);
    if (onVolumeChange) onVolumeChange(value / 100);
  }

  return (
    <div className="flex items-center justify-center gap-6 py-3 px-4 bg-gray-900 border-t border-gray-800">
      {/* Screen share */}
      <button
        onClick={onShareScreen}
        className={`p-2.5 rounded-xl transition-colors ${
          isSharing
            ? 'bg-green-700 hover:bg-green-600 text-white'
            : 'bg-gray-800 hover:bg-gray-700 text-gray-300'
        }`}
        title={isSharing ? 'Stop Sharing' : 'Share Screen'}
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
        </svg>
      </button>

      {/* Mic level indicator */}
      <div className="flex flex-col items-center" title={`Mic level: ${micLevel || 0}`}>
        <div className="w-12 h-1.5 bg-gray-800 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-150"
            style={{
              width: `${Math.min(100, micLevel || 0)}%`,
              backgroundColor: (micLevel || 0) < 20 ? '#22c55e' : (micLevel || 0) < 60 ? '#eab308' : '#ef4444',
            }}
          />
        </div>
      </div>

      {/* Volume */}
      <div className="relative">
        <button
          onClick={() => setVolOpen(!volOpen)}
          className="p-2.5 rounded-xl bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors"
          title="Volume"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l-2.1.7A1 1 0 003 10.4v3.2a1 1 0 001.4.9l2.1.7 3.5 2.6V6.2L6.5 8.8z" />
          </svg>
        </button>
        {volOpen && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 p-2 bg-gray-800 border border-gray-700 rounded-lg shadow-xl">
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="w-24 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
              orient="vertical"
            />
          </div>
        )}
      </div>

      {/* Leave */}
      <button
        onClick={onLeave}
        className="p-2.5 rounded-xl bg-gray-800 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
        title="Leave Room"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M16 8l2-2m0 0l2-2m-2 2l-2-2m2 2v12M8 4H6a2 2 0 00-2 2v12a2 2 0 002 2h2" />
        </svg>
      </button>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add client/src/components/BottomBar.jsx
git commit -m "feat: add BottomBar component with icon-only controls"
```

---

### Task 8: Refactor useRoom Hook — Add H.264 Screen Pipeline

**Files:**
- Modify: `client/src/hooks/useRoom.js`

**Interfaces:**
- Consumes: `h264.js` (`createH264Encoder`, `createH264Decoder`, `isH264Supported`)
- Produces (new): `screenCodec: 'h264' | 'jpeg' | null` — tells UI what format screen is in
- Produces (new): `screenVideoRef` — imperative handle for StreamPane: `{ renderFrame(VideoFrame), clear() }`
- Produces (removed): `screenTrack.dataUrl` — no more base64 JPEG URL
- Produces (kept): `participants, isMuted, toggleMute, isDeafened, toggleDeafen, connectionState, connectionError, leaveRoom, screenTrack (from field, hasAudio), isSharingScreen, startScreenShare, stopScreenShare, setRemoteVolume, setUserVolume, toggleUserMute, isUserMuted, setScreenAudioVolume, audioLevels, localMicLevel, voiceStats, screenStats`

Changes are focused on the screen sharing path only:
1. Remove canvas JPEG capture loop (lines 836-866 of current `startScreenShare`)
2. Add H.264 encoder pipeline using `createH264Encoder`
3. Add H.264 decoder on the receiver side for binary packets with streamType 2
4. Update screen stats for H.264 byte counting (streamType 2 packets)
5. Detect codec from `screen-started` message

- [ ] **Step 1: Add import for h264 module**

At the top of `client/src/hooks/useRoom.js`, add after the RNNoise import:

```js
import { createH264Encoder, createH264Decoder, isH264Supported } from '../h264';
```

- [ ] **Step 2: Add screen H.264 encoder/decoder refs**

After line ~40 (`const screenAudioPlayersRef = useRef({});`), add:

```js
  const screenH264EncoderRef = useRef(null);   // encoder instance (sender side)
  const screenH264DecoderRef = useRef(null);   // decoder instance (receiver side)
  const screenCodecRef = useRef(null);         // 'h264' | 'jpeg' | null
  const screenVideoHandlerRef = useRef(null);  // { renderFrame, clear } from StreamPane
```

- [ ] **Step 3: Add handler for streamType 2 (H.264 screen video) in ws.onmessage**

In the binary message handler (around line 113-131), after the `streamType === 1` block for screen audio, add a new case for streamType 2:

```js
  // streamType: 0 = mic, 1 = screen audio, 2 = screen video (H.264)
  if (streamType === 2 && screenH264DecoderRef.current) {
    try {
      // opusPacket here actually holds the H.264 NAL unit
      const chunk = new EncodedVideoChunk({
        type: (opusPacket[4] & 0x1f) === 7 ? 'key' : 'delta',
        data: opusPacket,
        timestamp: 0,
        duration: 0,
      });
      screenH264DecoderRef.current.decode(chunk);
    } catch {
      // Decode failed — skip this chunk, request next keyframe
    }
    return;
  }
```

Note: The `opusPacket` variable is named from the existing code — it's just the raw bytes after nickname + streamType. For streamType 2, these bytes are H.264 NAL units.

Actually, looking more carefully at the current code on line 113:
```js
const opusPacket = data.slice(2 + nickLen + 1);
```
This variable holds whatever bytes follow the streamType byte. We need to handle it differently based on streamType. Let me restructure:

In the binary handler, after the `switch(streamType)` check, replace the processing with:

```js
  if (streamType === 0 || streamType === 1) {
    // Audio: decode Opus and play
    try {
      const pcm = decodeOpus(opusPacket);
      if (streamType === 1) {
        playScreenAudio(from, pcm);
      } else {
        playAudioBinary(from, pcm);
      }
    } catch {
      if (streamType !== 1) {
        try { playAudioBinary(from, concealLoss()); } catch { /* ignore */ }
      }
    }
  } else if (streamType === 2 && screenH264DecoderRef.current) {
    // Screen video: H.264 NAL unit
    try {
      const chunk = new EncodedVideoChunk({
        type: (opusPacket[0] & 0x1f) === 7 ? 'key' : 'delta',
        data: opusPacket,
        timestamp: 0,
        duration: 33333, // ~33ms at 30fps
      });
      screenH264DecoderRef.current.decode(chunk);
    } catch {
      // Decode failed
    }
  }
```

- [ ] **Step 4: Replace JPEG canvas loop with H.264 encoder in startScreenShare**

In `startScreenShare`, replace the entire canvas capture section (lines ~782-867) with H.264 encoder setup.

Remove the canvas/video/captureFrame code. Keep the screen audio AudioWorklet code unchanged. Add instead:

```js
  // ---- Screen video via H.264 WebCodecs ----
  if (isH264Supported()) {
    screenCodecRef.current = 'h264';
    const videoTrack = stream.getVideoTracks()[0];

    screenH264EncoderRef.current = createH264Encoder(videoTrack, (chunk) => {
      // Track screen stats
      statsRef.current.screenPkts++;
      statsRef.current.screenPktsWindow++;
      statsRef.current.screenBytes += chunk.byteLength;
      statsRef.current.screenBytesWindow += chunk.byteLength;

      // Send encoded chunk as binary via WebSocket
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        const src = new Uint8Array(chunk.byteLength);
        chunk.copyTo(src);
        const out = new Uint8Array(1 + src.length);
        out[0] = 2; // streamType: screen video
        out.set(src, 1);
        wsRef.current.send(out.buffer);
      }
    });

    // When stream ends (user clicks browser stop), encoder stops via track ended
    videoTrack.addEventListener('ended', () => {
      stopScreenShare();
    });
  } else {
    // Fallback: canvas JPEG (existing code for Firefox)
    screenCodecRef.current = 'jpeg';
    // ... keep the existing canvas JPEG capture loop here for fallback ...
  }
```

- [ ] **Step 5: Add H.264 decoder setup when receiving screen-started**

In the `screen-started` JSON message handler (around line 260), after setting the screen track, add decoder initialization:

```js
  case 'screen-started': {
    setScreenTrack({ dataUrl: null, from: msg.nickname, hasAudio: !!msg.hasAudio, codec: msg.codec || 'jpeg' });

    // Set up H.264 decoder if sharer is using it
    if (msg.codec === 'h264' && isH264Supported() && screenVideoHandlerRef.current) {
      if (screenH264DecoderRef.current) {
        screenH264DecoderRef.current.close();
      }
      screenH264DecoderRef.current = createH264Decoder((frame) => {
        if (screenVideoHandlerRef.current) {
          screenVideoHandlerRef.current.renderFrame(frame);
        }
        frame.close();
      });
      screenCodecRef.current = 'h264';
    } else {
      screenCodecRef.current = 'jpeg';
    }

    // ... rest of existing screen-started handler ...
  }
```

- [ ] **Step 6: Clean up decoder on screen-stopped**

In `screen-stopped` handler, add decoder cleanup:

```js
  case 'screen-stopped': {
    if (screenH264DecoderRef.current) {
      screenH264DecoderRef.current.close();
      screenH264DecoderRef.current = null;
    }
    if (screenVideoHandlerRef.current) {
      screenVideoHandlerRef.current.clear();
    }
    screenCodecRef.current = null;
    // ... rest of existing handler ...
  }
```

- [ ] **Step 7: Clean up encoder/decoder in the useEffect return (cleanup function)**

In the cleanup function (around line 588-672), add:

```js
  // Stop H.264 encoder
  if (screenH264EncoderRef.current) {
    try { screenH264EncoderRef.current.stop(); } catch { /* ignore */ }
    screenH264EncoderRef.current = null;
  }
  // Close H.264 decoder
  if (screenH264DecoderRef.current) {
    try { screenH264DecoderRef.current.close(); } catch { /* ignore */ }
    screenH264DecoderRef.current = null;
  }
  screenCodecRef.current = null;
```

Also remove the canvas/video cleanup that's no longer needed in H.264 mode:
- Remove `screenVideoRef.current` cleanup (no more video element)
- Remove `screenCanvasRef.current` cleanup (no more canvas)  
- Remove `screenRafRef.current` cleanup (already not used)
- Remove the `screenIntervalRef` cleanup — H.264 encoder uses its own internal loop

- [ ] **Step 8: Expose screenCodec and screenVideoHandler in the return value**

Add to the return object (around line 911-933):

```js
  screenCodec: screenCodecRef.current,
  setScreenVideoHandler: useCallback((handler) => {
    screenVideoHandlerRef.current = handler;
  }, []),
```

- [ ] **Step 9: Stop screen share — also stop H.264 encoder**

In `stopScreenShare` (around line 879), add encoder stop before cleaning up tracks:

```js
  if (screenH264EncoderRef.current) {
    try { screenH264EncoderRef.current.stop(); } catch { /* ignore */ }
    screenH264EncoderRef.current = null;
  }
  screenCodecRef.current = null;
```

And remove the canvas/video cleanup:
```js
  // Remove:
  // if (screenVideoRef.current) { ... }
  // if (screenCanvasRef.current) { ... }
```

- [ ] **Step 10: Commit**

```bash
git add client/src/hooks/useRoom.js
git commit -m "feat: add WebCodecs H.264 screen pipeline to useRoom hook"
```

---

### Task 9: Rewrite Room.jsx

**Files:**
- Modify: `client/src/Room.jsx`
- Remove imports from: `Controls`, `ParticipantList`, `ScreenShareViewer` (files kept, just not imported)

**Interfaces:**
- Consumes: `useRoom` hook (with new H.264 + screen view interfaces)
- Consumes: `UserGrid`, `ScreenView`, `StreamPane`, `BottomBar`, `StatsPanel`

- [ ] **Step 1: Rewrite Room.jsx**

```jsx
// client/src/Room.jsx
import { useCallback, useState, useRef, useEffect } from 'react';
import useRoom from './hooks/useRoom';
import UserGrid from './components/UserGrid';
import ScreenView from './components/ScreenView';
import StreamPane from './components/StreamPane';
import BottomBar from './components/BottomBar';
import StatsPanel from './StatsPanel';

export default function Room({ token, onLeave }) {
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
    setRemoteVolume,
    isDeafened,
    toggleDeafen,
    setUserVolume,
    toggleUserMute,
    isUserMuted,
    setScreenAudioVolume,
    audioLevels,
    localMicLevel,
    voiceStats,
    screenStats,
    screenCodec,
    setScreenVideoHandler,
  } = useRoom(token);

  // StreamPane imperative ref — used by useRoom to render decoded H.264 frames
  const streamPaneRef = useRef(null);
  const [renderTarget, setRenderTarget] = useState(null);

  // Register render target with useRoom when StreamPane mounts
  const handleStreamPaneReady = useCallback((canvas) => {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const handler = {
      renderFrame(frame) {
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        ctx.drawImage(frame, 0, 0);
      },
      clear() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      },
    };
    setScreenVideoHandler(handler);
  }, [setScreenVideoHandler]);

  const hasScreenShare = screenTrack && (screenTrack.dataUrl || screenCodec === 'h264');

  // ---- Controls callbacks ----

  const handleShareScreen = useCallback(() => {
    if (isSharingScreen) {
      stopScreenShare();
    } else {
      startScreenShare();
    }
  }, [isSharingScreen, startScreenShare, stopScreenShare]);

  const handleLeave = useCallback(() => {
    leaveRoom();
    onLeave();
  }, [leaveRoom, onLeave]);

  const handleToggleMute = useCallback((participant) => {
    if (participant.isLocal) {
      toggleMute();
    } else {
      toggleUserMute(participant.nickname);
    }
  }, [toggleMute, toggleUserMute]);

  const handleVolumeChange = useCallback((gain) => {
    setRemoteVolume(gain);
  }, [setRemoteVolume]);

  const [showStats, setShowStats] = useState(false);

  // ---- Connection states ----

  if (connectionState === 'connecting') {
    return (
      <div className="flex items-center justify-center h-full bg-gray-950">
        <div className="text-center">
          <div className="animate-spin text-4xl mb-4">{'⏳'}</div>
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
          <span className="text-green-400 text-lg">{'🟢'}</span>
          <span className="font-semibold">Lobby</span>
          <span className="text-gray-500 text-sm">&middot; {participants.length} connected</span>
        </div>
      </div>

      {/* Main area */}
      {hasScreenShare ? (
        <ScreenView
          participants={participants}
          onToggleMute={handleToggleMute}
          onToggleDeafen={toggleDeafen}
          screenAudioVolume={100}
          onScreenAudioVolumeChange={(v) => setScreenAudioVolume(v / 100)}
        >
          <StreamPane ref={(node) => {
            if (node) {
              const canvas = node.querySelector('canvas');
              if (canvas) handleStreamPaneReady(canvas);
            }
          }} />
        </ScreenView>
      ) : (
        <UserGrid
          participants={participants}
          onToggleMute={handleToggleMute}
          onToggleDeafen={toggleDeafen}
        />
      )}

      {/* Bottom bar */}
      <BottomBar
        isMuted={isMuted}
        isDeafened={isDeafened}
        isSharing={isSharingScreen}
        micLevel={localMicLevel}
        onToggleMute={toggleMute}
        onToggleDeafen={toggleDeafen}
        onShareScreen={handleShareScreen}
        onLeave={handleLeave}
        onVolumeChange={handleVolumeChange}
      />

      {/* Version indicator */}
      <div className="fixed bottom-1 left-2 z-50 pointer-events-none">
        <span className="text-[10px] text-gray-700 select-none">{__APP_VERSION__}</span>
      </div>

      {/* Stats overlay */}
      <StatsPanel
        voiceStats={voiceStats}
        screenStats={screenStats}
        visible={showStats}
        onToggle={() => setShowStats((v) => !v)}
      />
    </div>
  );
}
```

- [ ] **Step 2: Build and fix any issues**

```bash
cd client && npm run build 2>&1
```

Fix any import errors, missing exports, etc. Expected: build succeeds.

- [ ] **Step 3: Commit**

```bash
git add client/src/Room.jsx
git commit -m "feat: rewrite Room with new UI components and H.264 screen support"
```

---

### Task 10: Remove unused imports and cleanup

**Files:**
- Modify: `client/src/App.jsx` — review if any changes needed (likely none)
- Cleanup: Old components remain as files but are no longer imported (keep for reference during migration)

- [ ] **Step 1: Verify old files are not imported anywhere**

```bash
grep -r "ParticipantList\|Controls\|ScreenShareViewer" client/src/ --include="*.jsx" --include="*.js"
```

Only the old files themselves should match. Room.jsx should NOT have these imports.

- [ ] **Step 2: Full build check**

```bash
cd client && npm run build 2>&1
```

Expected: build succeeds with no warnings about unused imports (old files might warn — that's fine).

- [ ] **Step 3: Run server tests**

```bash
cd server && npx jest --passWithNoTests
```

Expected: 5 passed (server tests unchanged).

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "chore: final cleanup, verify old component imports removed"
```

---

### Task 11: End-to-end verification

- [ ] **Step 1: Test locally in Chrome**

Run dev server:
```bash
cd client && npm run dev
```

Manual verification:
1. Open two Chrome tabs, join as different users
2. Verify UserGrid shows both users as circles with correct colors
3. Click mute icon on own badge → verify it toggles mute (icon changes to 🔇)
4. Click screen share → verify getDisplayMedia prompt → share → verify other tab shows ScreenView layout (sidebar + stream)
5. Verify fullscreen toggle works
6. Verify leave button returns to join screen

- [ ] **Step 2: Test JPEG fallback in Firefox**

Open in Firefox → screen share should fall back to canvas JPEG (existing path preserved in useRoom.js).

- [ ] **Step 3: Commit any fixes**

```bash
git add -A && git commit -m "fix: e2e verification fixes"
```
