import { useState, useEffect, useRef, useCallback } from 'react';
import { initOpus, encodeOpus, ensureUserDecoder, decodeUserOpus, concealUserLoss, freeUserDecoder, freeOpus, initScreenOpus, encodeScreenOpus, freeScreenOpus, initScreenOpusDecoder, decodeScreenOpus, freeScreenOpusDecoder } from '../opus';
import { initRnnoise, denoiseFrame, freeRnnoise } from '../rnnoise';
import { createH264Encoder, createH264Decoder, isH264Supported } from '../h264';
import { userColor } from '../utils/userColor';
import { playSound } from '../sounds';

export default function useRoom(token) {
  const [participants, setParticipants] = useState([]);
  const [isMuted, setIsMuted] = useState(() => {
    try { return localStorage.getItem('voxroom_muted') === 'true'; } catch { return false; }
  });
  const [connectionState, setConnectionState] = useState('connecting');
  const [connectionError, setConnectionError] = useState(null);
  const [screenTrack, setScreenTrack] = useState(null);
  const [isSharingScreen, setIsSharingScreen] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isDeafened, setIsDeafened] = useState(() => {
    try { return localStorage.getItem('voxroom_deafened') === 'true'; } catch { return false; }
  });
  const [audioLevels, setAudioLevels] = useState({});
  const [localMicLevel, setLocalMicLevel] = useState(0);
  const [voiceStats, setVoiceStats] = useState({ packets: 0, kbps: 0, totalMB: 0 });
  const [screenStats, setScreenStats] = useState({ packets: 0, fps: 0, kbps: 0, totalMB: 0 });
  // Android only: whether the keepalive PiP window is currently up. Drives
  // the "the floating window keeps your call alive" banner when it isn't.
  const [pipActive, setPipActive] = useState(false);
  const [inRoom, setInRoom] = useState(false);
  const [roomError, setRoomError] = useState(null);
  const [online, setOnline] = useState([]);
  const [notice, setNotice] = useState(null);
  const latencyRef = useRef(null);

  // Assigned inside the ws effect; lets leaveVoice — which lives outside it —
  // tear the call down.
  const stopCallRef = useRef(null);
  const wsRef = useRef(null);
  // Whether the user wants to be in the call, so a reconnect knows to walk
  // back in. Not the `inRoom` state — a reconnect spans renders, and this must
  // be readable from the handlers the moment the socket closes.
  const wantRoomRef = useRef(false);
  // Set by endSession (logout) and by a server rejection: the closes where
  // retrying would only loop.
  const deliberateCloseRef = useRef(false);
  const chatHandlerRef = useRef(null);
  const nicknameRef = useRef(null);
  const isMutedRef = useRef(isMuted);
  const isDeafenedRef = useRef(isDeafened);
  const isSpeakingRef = useRef(false);
  const participantsRef = useRef([]);
  const audioContextRef = useRef(null);
  const localStreamRef = useRef(null);
  const processorRef = useRef(null);
  const micGraphRef = useRef(null); // { source, compressor, analyser } — rebuilt if the mic dies in background
  const screenIntervalRef = useRef(null);
  const screenVideoRef = useRef(null);
  const screenCanvasRef = useRef(null);
  const screenStreamRef = useRef(null);
  const screenAudioCtxRef = useRef(null);
  const screenAudioWorkletRef = useRef(null);
  const screenAudioPlayersRef = useRef({});
  const screenH264EncoderRef = useRef(null);
  const screenH264DecoderRef = useRef(null);
  const screenCodecRef = useRef(null);
  const screenVideoHandlerRef = useRef(null);
  const screenAudioEnabledRef = useRef(false); // only true when user views stream
  const screenDescRef = useRef(null);        // AVC decoder config from encoder metadata
  const screenAudioVolumeRef = useRef(1.0);
  const speakingTimeoutRef = useRef({});
  const audioPlayersRef = useRef({});
  const audioLevelsRef = useRef({});
  const playbackCtxRef = useRef(null);
  // Android background route: playback through a real <video> element so
  // Chrome treats the page as an active media session while hidden.
  const mediaDestRef = useRef(null);   // MediaStreamAudioDestinationNode
  const mediaTapRef = useRef(null);    // zero-gain branch to real destination (keeps ctx processing)
  const keepAliveElRef = useRef(null); // the <video> element (PiP carrier)
  const keepAliveCtx2dRef = useRef(null); // canvas 2d ctx for PiP frame redraws
  const isAndroidRef = useRef(/android/i.test(navigator.userAgent));
  const localLevelRef = useRef(0);
  const statsRef = useRef({
    voicePkts: 0, voiceBytes: 0, voiceBytesWindow: 0,
    screenPkts: 0, screenBytes: 0, screenPktsWindow: 0, screenBytesWindow: 0,
  });
  const screenRafRef = useRef(null);
  const latestScreenRef = useRef(null);
  const remoteVolumeRef = useRef(1.0);
  const userVolumeRef = useRef(
    (() => {
      try {
        const saved = localStorage.getItem('voxroom_user_volumes');
        return saved ? JSON.parse(saved) : {};
      } catch { return {}; }
    })(),
  );

  // Compute effective gain for a user, factoring in deafen, per-user mute,
  // per-user volume, and master volume.
  function computeUserGain(nickname) {
    if (isDeafenedRef.current) return 0;
    const settings = userVolumeRef.current[nickname];
    if (settings) {
      if (settings.muted) return 0;
      return settings.gain * remoteVolumeRef.current;
    }
    return remoteVolumeRef.current;
  }

  // Compute RMS from a Float32Array PCM frame.
  function computeRms(pcm) {
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    return Math.sqrt(sum / pcm.length);
  }
  // Map RMS (0..~0.3) to a 0-100 level for display.
  function rmsToLevel(rms) {
    return Math.min(100, Math.round(rms * 2000));
  }

  useEffect(() => {
    let cancelled = false;

    // Determine WebSocket URL matching nginx /ws proxy path
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsUrl = `${protocol}://${window.location.host}/ws`;

    // Rebuilt from scratch on every reconnect. The binding is deliberately
    // `let`: the mic pump and the ping interval below close over the binding
    // rather than the socket, so they follow whichever connection is current
    // without knowing a swap happened.
    let ws = null;
    // Both live at hook scope because leaveVoice and endSession sit outside
    // this effect; reset here so a fresh login starts clean.
    wantRoomRef.current = false;
    deliberateCloseRef.current = false;
    let reconnectAttempt = 0;
    let reconnectTimer = null;
    // The server turned us away, so the close that follows is a consequence
    // and must not overwrite the screen that explains why.
    let rejectedByServer = false;

    // Retry for ~90s, then hand the user the Rejoin button rather than spin
    // forever behind a server that is not coming back.
    const RECONNECT_BASE_MS = 500;
    const RECONNECT_MAX_MS = 15_000;
    const RECONNECT_CEILING = 10;

    // Set by endSession (logout) and by a server rejection — the closes where
    // retrying would only loop.
    function isDeliberateClose() {
      return deliberateCloseRef.current;
    }

    function scheduleReconnect() {
      if (cancelled || isDeliberateClose()) return;
      if (reconnectAttempt >= RECONNECT_CEILING) {
        setConnectionState('disconnected');
        return;
      }
      const capped = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempt, RECONNECT_MAX_MS);
      // Jitter, so a server restart does not bring every client back in step.
      const delay = capped * (0.8 + Math.random() * 0.4);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!cancelled) connect();
      }, delay);
    }

    function isRetrying() {
      return reconnectTimer !== null || (ws !== null && ws.readyState === WebSocket.CONNECTING);
    }

    function connect() {
      ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'join', token }));
      };

      ws.onmessage = (event) => handleMessage(ws, event);

      ws.onclose = (event) => {
        if (cancelled) return;

        // 1006 is the transport dying without a close handshake — which is
        // what a server-side terminate() and a real network drop both look
        // like from here, so this line alone cannot tell them apart. Pair it
        // with the server's reaping log (same nickname, same second) to see
        // which one it was; `buffered` says how far behind the uplink was.
        console.warn(
          `[ws] closed code=${event.code} clean=${event.wasClean}`
          + `${event.reason ? ` reason="${event.reason}"` : ''}`
          + ` buffered=${ws.bufferedAmount}B latency=${latencyRef.current ?? '?'}ms`,
        );

        // Transport loss always ends the call, retry or not. Nothing else
        // tears audio down on this path, and a reconnect rebuilds the call
        // from enter-room, so the mic never stays hot behind a dead socket.
        stopCallRef.current?.();

        if (isDeliberateClose()) {
          // A refusal already put up the screen that says what happened.
          if (!rejectedByServer) setConnectionState('disconnected');
          return;
        }

        if (reconnectAttempt === 0) {
          console.warn('[ws] reconnecting — the call will resume on its own');
        }
        setConnectionState('reconnecting');
        scheduleReconnect();
      };

      ws.onerror = () => {
        // onclose always follows and decides between retrying and giving up,
        // so this must not set a state the retry would have to undo.
        console.warn('[ws] error');
      };
    }

    connect();

    // Build the participant list from a roster payload ('joined' carries the
    // online list too, 'entered-room' just the room). Shared so both paths
    // stay identical.
    function applyRoster(msg) {
      const list = msg.participants.map((p) => ({
        nickname: p.nickname,
        uid: p.uid ?? null,
        muted: p.muted,
        latency: p.latency || null,
        isAdmin: p.isAdmin === true,
        isLocal: p.nickname === nicknameRef.current,
        isSpeaking: false,
      }));
      // Ensure self is in list
      if (!list.find((p) => p.isLocal)) {
        list.push({
          nickname: nicknameRef.current,
          uid: null,
          muted: false,
          latency: null,
          isAdmin: false,
          isLocal: true,
          isSpeaking: false,
        });
      }

      // One Opus decoder per remote speaker — sharing one decoder across
      // streams corrupts codec state (the 3+ participant crackle). A decoder
      // that fails to start must never take the roster update (or the
      // caller's state flip) down with it.
      for (const p of list) {
        if (!p.isLocal) {
          try {
            ensureUserDecoder(p.nickname).catch(() => {});
          } catch { /* non-fatal: that speaker's audio starts on the next attempt */ }
        }
      }

      // Handle active screen share for late joiners
      let next = list;
      if (msg.screenShare) {
        const ss = msg.screenShare;
        // Mark sharing participant
        next = list.map((p) => ({ ...p, isSharing: p.nickname === ss.nickname }));
        setScreenTrack({ dataUrl: null, from: ss.nickname, hasAudio: !!ss.hasAudio, codec: ss.codec || 'jpeg' });

        // Set up H.264 decoder — deferred until config arrives if needed
        if (ss.codec === 'h264' && isH264Supported()) {
          screenCodecRef.current = 'h264';
          if (screenDescRef.current) {
            if (screenH264DecoderRef.current) {
              screenH264DecoderRef.current.close();
            }
            screenH264DecoderRef.current = createH264Decoder((frame) => {
              if (screenVideoHandlerRef.current) {
                screenVideoHandlerRef.current.renderFrame(frame);
              }
              frame.close();
            }, screenDescRef.current);
          }
        }
      }
      participantsRef.current = next;
      setParticipants([...next]);
    }

    // Takes the socket rather than closing over it: a reconnect swaps the
    // connection, and the replies in here (the latency echo) must go out on
    // whichever one is live.
    function handleMessage(ws, event) {
      if (cancelled) return;

      // Binary = [2-byte nickLen LE][nickname UTF-8][streamType 1B][payload]
      // streamType: 0 = mic audio, 1 = screen audio, 2 = screen video (H.264)
      if (event.data instanceof ArrayBuffer) {
        const data = new Uint8Array(event.data);
        const nickLen = data[0] | (data[1] << 8);
        const nickBytes = data.slice(2, 2 + nickLen);
        const from = new TextDecoder().decode(nickBytes);
        const streamType = data[2 + nickLen];
        const opusPacket = data.slice(2 + nickLen + 1);

        // Screen video config (AVC decoder description) — streamType 3
        if (streamType === 3) {
          const buf = opusPacket.buffer.slice(
            opusPacket.byteOffset, opusPacket.byteOffset + opusPacket.byteLength
          );
          screenDescRef.current = buf;

          if (screenH264DecoderRef.current) {
            screenH264DecoderRef.current.close();
          }
          screenH264DecoderRef.current = createH264Decoder((frame) => {
            if (screenVideoHandlerRef.current) {
              screenVideoHandlerRef.current.renderFrame(frame);
            }
            frame.close();
          }, buf);
          return;
        }

        // Screen video (H.264 NAL unit) — streamType 2
        if (streamType === 2) {
          statsRef.current.screenPkts++;
          statsRef.current.screenBytes += event.data.byteLength;
          statsRef.current.screenBytesWindow += event.data.byteLength;

          if (screenH264DecoderRef.current) {
            try {
              const nalOffset = opusPacket.length > 4 ? 4 : 0;
              const nalType = opusPacket[nalOffset] & 0x1f;
              const chunk = new EncodedVideoChunk({
                type: nalType === 5 ? 'key' : 'delta',
                data: opusPacket,
                timestamp: 0,
                duration: 33333,
              });
              screenH264DecoderRef.current.decode(chunk);
            } catch { /* skip */ }
          }
          return;
        }

        // Screen audio (streamType 1) — skip entirely unless viewing the stream.
        // Uses a dedicated decoder so screen audio doesn't contaminate the voice
        // decoder's FEC/PLC state.
        if (streamType === 1) {
          if (!screenAudioEnabledRef.current) return;
          try {
            initScreenOpusDecoder(); // lazy-init, returns immediately if already done
            const pcm = decodeScreenOpus(opusPacket);
            playScreenAudio(from, pcm);
          } catch {
            // ignore
          }
          return;
        }

        // Voice audio (streamType 0)
        statsRef.current.voicePkts++;
        statsRef.current.voiceBytes += event.data.byteLength;
        statsRef.current.voiceBytesWindow += event.data.byteLength;

        // Skip decode entirely for inaudible streams (deafened, per-user
        // mute, or zeroed volume). Their packets still count in stats, but
        // decoding them wastes main-thread time — the load that tips weaker
        // machines into crackle with 3+ participants.
        if (computeUserGain(from) === 0) return;

        try {
          // Decode with THIS speaker's dedicated decoder — a shared decoder
          // corrupts Opus state when streams interleave (3+ person crackle).
          const pcm = decodeUserOpus(from, opusPacket);
          if (pcm) playAudioBinary(from, pcm);
        } catch (err) {
          // Decode failed — synthesize concealment frame (per-speaker PLC)
          try {
            const concealed = concealUserLoss(from);
            if (concealed) playAudioBinary(from, concealed);
          } catch {
            // ignore
          }
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'joined': {
          // Extract own nickname from JWT payload
          try {
            const payload = JSON.parse(atob(token.split('.')[1]));
            nicknameRef.current = payload.nickname;
          } catch {
            // fallback
          }
          setOnline(msg.online || []);
          setRoomError(null);
          setNotice(null);
          applyRoster(msg);
          // A completed round trip means the link works again, so the next
          // drop starts its backoff from the bottom.
          reconnectAttempt = 0;
          if (wantRoomRef.current) {
            // Walk back into the call. Clearing inRoom here first would flash
            // the lobby for as long as the reply takes, so it is left alone —
            // entered-room sets it anyway.
            ws.send(JSON.stringify({ type: 'enter-room' }));
          } else {
            setInRoom(false);
          }
          setConnectionState('connected');
          break;
        }

        case 'entered-room': {
          wantRoomRef.current = true;
          applyRoster(msg);
          setInRoom(true);
          setRoomError(null);
          startCall();
          break;
        }

        case 'room-error': {
          setRoomError(msg.message);
          break;
        }

        case 'kicked': {
          setNotice(
            msg.reason === 'replaced'
              ? 'Signed in from another device'
              : `Removed by ${msg.by || 'an admin'}`,
          );
          stopCallRef.current?.();
          // Out of the call on purpose — a reconnect must not walk back in.
          wantRoomRef.current = false;
          setInRoom(false);
          break;
        }

        case 'online': {
          setOnline(msg.users || []);
          break;
        }

        case 'user-joined': {
          const list = [...participantsRef.current];
          if (!list.find((p) => p.nickname === msg.nickname)) {
            list.push({
              nickname: msg.nickname,
              uid: msg.uid ?? null,
              muted: false,
              latency: null,
              isAdmin: msg.isAdmin === true,
              isLocal: false,
              isSpeaking: false,
            });
          }
          participantsRef.current = list;
          setParticipants([...list]);

          // Dedicated decoder for the new speaker's stream
          ensureUserDecoder(msg.nickname).catch(() => {});

          // Play join sound for other users (not self)
          if (msg.nickname !== nicknameRef.current) playSound('join');
          break;
        }

        case 'user-left': {
          const list = participantsRef.current.filter(
            (p) => p.nickname !== msg.nickname,
          );
          participantsRef.current = list;
          setParticipants([...list]);

          // Play leave sound (not for our own departure — leaveVoice drops
          // self locally and there is no user-left for us)
          if (msg.nickname !== nicknameRef.current) playSound('leave');

          // Clean up audio player for this participant
          if (audioPlayersRef.current[msg.nickname]) {
            try { audioPlayersRef.current[msg.nickname].gain.disconnect(); } catch { /* ignore */ }
            delete audioPlayersRef.current[msg.nickname];
          }
          // Free their dedicated Opus decoder
          freeUserDecoder(msg.nickname);
          // Clean up speaking timeout
          if (speakingTimeoutRef.current[msg.nickname]) {
            clearTimeout(speakingTimeoutRef.current[msg.nickname]);
            delete speakingTimeoutRef.current[msg.nickname];
          }
          break;
        }

        case 'user-muted': {
          const list = participantsRef.current.map((p) =>
            p.nickname === msg.nickname ? { ...p, muted: true } : p,
          );
          participantsRef.current = list;
          setParticipants([...list]);
          break;
        }

        case 'user-unmuted': {
          const list = participantsRef.current.map((p) =>
            p.nickname === msg.nickname ? { ...p, muted: false } : p,
          );
          participantsRef.current = list;
          setParticipants([...list]);
          break;
        }

        case 'screen': {
          // Track screen stats (base64 length ≈ transfer bytes)
          const screenBytes = msg.data?.length || 0;
          statsRef.current.screenPkts++;
          statsRef.current.screenPktsWindow++;
          statsRef.current.screenBytes += screenBytes;
          statsRef.current.screenBytesWindow += screenBytes;

          // rAF-throttled: only render at display refresh rate.
          // Storing latest frame in a ref avoids React re-rendering on
          // every incoming packet (which causes stutter when packets burst).
          latestScreenRef.current = {
            dataUrl: `data:image/jpeg;base64,${msg.data}`,
            from: msg.from,
          };
          if (!screenRafRef.current) {
            screenRafRef.current = requestAnimationFrame(() => {
              screenRafRef.current = null;
              if (latestScreenRef.current) {
                setScreenTrack((prev) => ({
                  ...latestScreenRef.current,
                  hasAudio: prev?.hasAudio || false,
                }));
              }
            });
          }
          break;
        }

        case 'screen-started': {
          setScreenTrack({ dataUrl: null, from: msg.nickname, hasAudio: !!msg.hasAudio, codec: msg.codec || 'jpeg' });

          // Set up H.264 decoder if sharer is using it.
          // Description may arrive later via streamType=3 — decoder will be
          // recreated with it when the config packet comes in.
          if (msg.codec === 'h264' && isH264Supported()) {
            screenCodecRef.current = 'h264';
            if (screenDescRef.current) {
              // Config already arrived — create decoder now
              if (screenH264DecoderRef.current) {
                screenH264DecoderRef.current.close();
              }
              screenH264DecoderRef.current = createH264Decoder((frame) => {
                if (screenVideoHandlerRef.current) {
                  screenVideoHandlerRef.current.renderFrame(frame);
                }
                frame.close();
              }, screenDescRef.current);
            }
            // else: decoder will be created when streamType=3 config arrives
          } else {
            screenCodecRef.current = 'jpeg';
          }

          // Mark the sharing user in the participant list
          const updated = participantsRef.current.map((p) => ({
            ...p,
            isSharing: p.nickname === msg.nickname,
          }));
          participantsRef.current = updated;
          setParticipants([...updated]);
          break;
        }

        case 'screen-stopped': {
          setScreenTrack(null);

          // Close H.264 decoder
          if (screenH264DecoderRef.current) {
            screenH264DecoderRef.current.close();
            screenH264DecoderRef.current = null;
          }
          if (screenVideoHandlerRef.current) {
            screenVideoHandlerRef.current.clear();
          }
          screenCodecRef.current = null;

          // Clear sharing flag from all participants
          const cleared = participantsRef.current.map((p) => ({
            ...p,
            isSharing: false,
          }));
          participantsRef.current = cleared;
          setParticipants([...cleared]);
          break;
        }

        case 'speaking': {
          const list = participantsRef.current.map((p) =>
            p.nickname === msg.from ? { ...p, isSpeaking: true } : p,
          );
          participantsRef.current = list;
          setParticipants([...list]);

          // Auto-clear speaking after 1s of no updates
          if (speakingTimeoutRef.current[msg.from]) {
            clearTimeout(speakingTimeoutRef.current[msg.from]);
          }
          speakingTimeoutRef.current[msg.from] = setTimeout(() => {
            if (cancelled) return;
            const cleared = participantsRef.current.map((p) =>
              p.nickname === msg.from ? { ...p, isSpeaking: false } : p,
            );
            participantsRef.current = cleared;
            setParticipants([...cleared]);
          }, 1000);
          break;
        }

        case 'error': {
          // The server refuses us and hangs up (bad token, deleted account).
          // Reconnecting would just be refused again, so stop trying.
          rejectedByServer = true;
          deliberateCloseRef.current = true;
          setConnectionState('error');
          setConnectionError(msg.message);
          break;
        }

        case 'pong': {
          const rtt = Date.now() - msg.timestamp;
          latencyRef.current = rtt;
          // Report latency to server so others can see it
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'latency', value: rtt }));
          }
          // Update self in participants
          const updated = participantsRef.current.map((p) =>
            p.isLocal ? { ...p, latency: rtt } : p,
          );
          participantsRef.current = updated;
          setParticipants([...updated]);
          break;
        }

        case 'latency-update': {
          const updated = participantsRef.current.map((p) =>
            p.nickname === msg.nickname ? { ...p, latency: msg.value } : p,
          );
          participantsRef.current = updated;
          setParticipants([...updated]);
          break;
        }

        case 'chat-state':
        case 'room-chat-message':
        case 'dm-message':
        case 'dm-sent':
        case 'dm-delivered':
        case 'dm-read':
        case 'chat-error': {
          if (chatHandlerRef.current) chatHandlerRef.current(msg);
          break;
        }
      }
    }

    // onopen/onmessage/onclose/onerror are wired per socket inside connect().

    // ---- Audio capture ----
    let speakingInterval = null;
    let pumpInterval = null;
    let pipDrawInterval = null;
    let callStarted = false;
    // Advanced by every start and every stop. An in-flight startCall compares
    // against it after each await to learn whether it is still the call the
    // user asked for.
    let callGeneration = 0;

    // Everything call-scoped: mic capture, playback graph, PiP keepalive,
    // wake lock, background-survival listeners. Runs on enter-room, torn
    // down on leave-room; the socket and chat live outside it.
    async function startCall() {
      if (callStarted) return;
      callStarted = true;
      const gen = ++callGeneration;

      // Android: build the keepalive element and enter PiP while the Join
      // tap's activation is still valid (same reasoning as the old mount).
      if (isAndroidRef.current) {
        ensureKeepAliveElement();
        enterKeepAlivePiP();
      }

      await setupAudio(gen);

      // setupAudio awaits the mic prompt and the worklet load, and bails out
      // of both if this generation went stale meanwhile (releasing its own
      // stream/ctx). A leave, a kick, or a leave followed by a re-enter runs
      // stopCall() (and possibly a second startCall) during those awaits, and
      // both advance the generation. If this start still got as far as
      // building a graph — or worse, a newer call is live — tear down the
      // slot holders now rather than letting them be overwritten and orphaned.
      if (gen !== callGeneration) {
        callStarted = true; // re-arm so stopCall()'s teardown actually runs
        stopCall();
        return;
      }

      pumpInterval = setInterval(pumpPlayers, 10);
      pipDrawInterval = setInterval(updateKeepAliveFrame, 500);

      // Declare the call as active media: Android keeps remote-audio
      // playback alive in the background and shows lock-screen controls.
      try {
        if ('mediaSession' in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: 'Shitcord call',
            artist: 'Voice chat',
            album: `${participantsRef.current.length} online`,
          });
          // Claim the call as an active media session.
          navigator.mediaSession.playbackState = 'playing';
          // Lock-screen / headset controls map to the app's mute semantics:
          // pause = deafen, play = undeafen. Never actually pause playback —
          // the keepalive element must keep running in the background.
          navigator.mediaSession.setActionHandler('play', () => {
            if (isDeafenedRef.current) toggleDeafen();
          });
          navigator.mediaSession.setActionHandler('pause', () => {
            if (!isDeafenedRef.current) toggleDeafen();
          });
          navigator.mediaSession.setActionHandler('stop', () => { /* no-op: keep the call alive */ });
        }
      } catch { /* ignore */ }

      document.addEventListener('visibilitychange', onVisibilityChange);
      document.addEventListener('voxroom-enter-pip', enterKeepAlivePiP);
      acquireWakeLock();
    }

    function stopCall() {
      if (!callStarted) return;
      callStarted = false;
      // Invalidate any in-flight startCall — its graph must not resurrect the
      // call this teardown just ended.
      callGeneration++;

      // Clear speaking timeouts
      Object.values(speakingTimeoutRef.current).forEach((t) =>
        clearTimeout(t),
      );
      speakingTimeoutRef.current = {};

      if (pumpInterval) clearInterval(pumpInterval);
      if (pipDrawInterval) clearInterval(pipDrawInterval);

      // Stop speaking interval
      if (speakingInterval) clearInterval(speakingInterval);

      // Clear remote audio players (gain nodes disconnect when ctx closes)
      audioPlayersRef.current = {};

      // Stop microphone
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }

      // Close audio context
      if (audioContextRef.current) {
        try {
          audioContextRef.current.close();
        } catch {
          // ignore
        }
        audioContextRef.current = null;
      }

      // Clear screen audio players
      screenAudioPlayersRef.current = {};

      // Android keepalive <video> element teardown — remove before the
      // context it plays from closes.
      if (keepAliveElRef.current) {
        try { keepAliveElRef.current.remove(); } catch { /* ignore */ }
        keepAliveElRef.current = null;
      }
      mediaDestRef.current = null;
      mediaTapRef.current = null;
      keepAliveCtx2dRef.current = null;

      // Close shared playback context (one for all remote + screen audio)
      if (playbackCtxRef.current) {
        try { playbackCtxRef.current.close(); } catch { /* ignore */ }
        playbackCtxRef.current = null;
      }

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
      // Drop the AVC config with the decoder it belongs to. It is a ref, so it
      // outlives the call: applyRoster rebuilds the decoder from whatever is
      // still here on the next enter-room, and a stale config from the last
      // share would seed it with the wrong description until the new sharer's
      // next config packet (~3 s of garbage).
      screenDescRef.current = null;

      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      if (screenAudioWorkletRef.current) {
        try { screenAudioWorkletRef.current.disconnect(); } catch { /* ignore */ }
        screenAudioWorkletRef.current = null;
      }
      if (screenAudioCtxRef.current) {
        try { screenAudioCtxRef.current.close(); } catch { /* ignore */ }
        screenAudioCtxRef.current = null;
      }

      // Free Opus + RNNoise WASM
      try { freeOpus(); } catch { /* ignore */ }
      try { freeScreenOpus(); } catch { /* ignore */ }
      try { freeScreenOpusDecoder(); } catch { /* ignore */ }
      try { freeRnnoise(); } catch { /* ignore */ }

      // Mobile background-survival teardown
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('voxroom-enter-pip', enterKeepAlivePiP);
      if (wakeLock) {
        try { wakeLock.release(); } catch { /* ignore */ }
        wakeLock = null;
      }
      try {
        if ('mediaSession' in navigator) {
          navigator.mediaSession.metadata = null;
          navigator.mediaSession.playbackState = 'none';
          navigator.mediaSession.setActionHandler('play', null);
          navigator.mediaSession.setActionHandler('pause', null);
          navigator.mediaSession.setActionHandler('stop', null);
          navigator.mediaSession.setActionHandler('enterpictureinpicture', null);
        }
      } catch { /* ignore */ }
      micGraphRef.current = null;
    }

    // `gen` is the caller's generation. The awaits below are staleness points:
    // if a leave, a kick or a newer start landed meanwhile, this run must
    // release what IT acquired and return without writing another shared slot
    // — writing late would overwrite (and orphan, with an unstoppable live
    // mic) a call that is already running. The two WASM inits are the
    // exception: they acquire nothing and hold no shared slot, so they need no
    // guard of their own — but the check directly after them does, because
    // getUserMedia is what raises the mic prompt.
    async function setupAudio(gen) {
      try {
        // Init Opus WASM codec + RNNoise WASM
        await initOpus();
        await initRnnoise();

        // Nothing of ours exists yet, so a stale run can just stop — but it
        // must stop here, or a call the user already left pops a mic prompt.
        if (cancelled || gen !== callGeneration) return;

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            sampleRate: 48000,
            channelCount: 1,
            noiseSuppression: true,
            echoCancellation: true,
          },
        });
        if (cancelled || gen !== callGeneration) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = stream;

        const audioCtx = new AudioContext({ sampleRate: 48000 });
        audioContextRef.current = audioCtx;

        // Unlock playback now that Chrome treats this page as actively
        // capturing (autoplay exception) — a resume that failed before the
        // mic stream existed succeeds here.
        unlockPlayback();

        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;

        // Compressor: aggressive leveling before encoding.
        // Lower threshold, higher ratio, faster release — voice stays
        // consistently loud without pumping.
        const compressor = audioCtx.createDynamicsCompressor();
        compressor.threshold.value = -36;   // dB — catch quieter speech too
        compressor.knee.value = 6;          // dB — harder knee, more compression
        compressor.ratio.value = 6;         // 6:1 — aggressive peak taming
        compressor.attack.value = 0.005;    // 5ms — fast but won't clip
        compressor.release.value = 0.15;    // 150ms — quick recovery

        // Load the AudioWorklet processor from public/.
        // AudioWorklet must be a standalone file — it can't run bundled code.
        await audioCtx.audioWorklet.addModule('/opus-worklet.js');
        if (cancelled || gen !== callGeneration) {
          stream.getTracks().forEach((t) => t.stop());
          // A stale run means stopCall() already ran — only it and startCall
          // bump the generation, and it closed this context and cleared the
          // slot. close() on an already-closed context rejects, and a rejected
          // promise is not something the sync catch below can swallow, so only
          // close what this run still owns.
          if (audioContextRef.current === audioCtx) {
            audioContextRef.current = null;
            try { audioCtx.close(); } catch { /* ignore */ }
          }
          return;
        }
        const workletNode = new AudioWorkletNode(audioCtx, 'opus-capture-processor');
        processorRef.current = workletNode;

        // Audio graph: source -> compressor -> workletNode -> silentGain -> destination
        // and source -> analyser (parallel, raw input for speaking detection).
        // The worklet outputs silence.
        const silentGain = audioCtx.createGain();
        silentGain.gain.value = 0;

        source.connect(compressor);
        compressor.connect(workletNode);
        workletNode.connect(silentGain);
        silentGain.connect(audioCtx.destination);
        source.connect(analyser);

        micGraphRef.current = { source, compressor, analyser };

        // Voice is real-time, so a frame that has to wait behind a stalled
        // uplink is worthless by the time it drains — and queueing it only
        // pushes the next one later, until the session drowns in its own
        // backlog. Dropping is the cheaper loss. The cap is looser than the
        // screen path's 64 KB because screen video fills this same buffer
        // legitimately, and voice must not stutter every time it does.
        const MAX_BUFFERED_BYTES = 256 * 1024;
        let droppedVoiceFrames = 0;

        // Helper: prefix an Opus packet with streamType byte and send.
        // Server prepends [nickLen LE][nickname] and broadcasts to peers.
        // streamType: 0 = mic, 1 = screen audio.
        function sendAudioPacket(opusPacket, streamType) {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
            if (droppedVoiceFrames === 0) {
              console.warn(`[voice] backpressure: dropping mic frames (buffer ${Math.round(ws.bufferedAmount / 1024)} KB)`);
            }
            droppedVoiceFrames += 1;
            return;
          }
          if (droppedVoiceFrames > 0) {
            console.info(`[voice] backpressure eased after dropping ${droppedVoiceFrames} frames`);
            droppedVoiceFrames = 0;
          }
          const src = new Uint8Array(opusPacket);
          const out = new Uint8Array(1 + src.length);
          out[0] = streamType;
          out.set(src, 1);
          ws.send(out.buffer);
        }

        // The worklet posts full 960-sample Float32Array frames.
        // Encode each into an Opus packet and send via WebSocket.
        workletNode.port.onmessage = (event) => {
          if (cancelled) return;
          if (isMutedRef.current || isDeafenedRef.current) return;

          try {
            const pcm = denoiseFrame(event.data);
            const rms = computeRms(pcm);
            localLevelRef.current = rms;
            audioLevelsRef.current[nicknameRef.current] = rms;
            const opusPacket = encodeOpus(pcm);
            sendAudioPacket(opusPacket, 0);
          } catch {
            // Opus encode failed — skip this frame
          }
        };

        // Speaking detection + audio level sync
        let lastLevelsKey = '';
        let lastStatsKey = '';
        let lastMicLevel = -1;
        speakingInterval = setInterval(() => {
          if (cancelled) return;
          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          analyser.getByteFrequencyData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i] * dataArray[i];
          }
          const rms = Math.sqrt(sum / dataArray.length) / 255;
          const speaking = rms > 0.15;

          if (speaking !== isSpeakingRef.current) {
            isSpeakingRef.current = speaking;
            setIsSpeaking(speaking);
            if (speaking && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'speaking' }));
            }
          }

          // PERF: only push state when values actually changed. The previous
          // unconditional 4x-setState-per-200ms storm re-rendered the whole
          // room tree 5x/sec and drove GC pressure + long tasks — the main
          // thread freezes that underran the audio buffer (crackle).
          const levels = audioLevelsRef.current;
          const levelsKey = Object.keys(levels)
            .map((n) => `${n}:${levels[n] >= 0.05 ? Math.round(levels[n] * 10) : 0}`)
            .join('|');
          if (levelsKey !== lastLevelsKey) {
            lastLevelsKey = levelsKey;
            setAudioLevels({ ...levels });
          }

          const micLevel = rmsToLevel(localLevelRef.current);
          if (micLevel !== lastMicLevel) {
            lastMicLevel = micLevel;
            setLocalMicLevel(micLevel);
          }

          // Stats: compute KB/s from window, reset accumulator.
          const s = statsRef.current;
          const voiceKbps = (s.voiceBytesWindow / 200) * (1000 / 1024); // bytes in 200ms → KB/s
          const screenKbps = (s.screenBytesWindow / 200) * (1000 / 1024);
          const screenFps = s.screenPktsWindow * 5; // packets in 200ms × 5 = per second
          const statsKey = `${Math.round(voiceKbps)}|${Math.round(screenKbps)}|${Math.round(screenFps)}`;
          if (statsKey !== lastStatsKey) {
            lastStatsKey = statsKey;
            setVoiceStats({
              packets: s.voicePkts,
              kbps: Math.round(voiceKbps * 10) / 10,
              totalMB: Math.round(s.voiceBytes / (1024 * 1024) * 100) / 100,
            });
            setScreenStats({
              packets: s.screenPkts,
              fps: Math.round(screenFps),
              kbps: Math.round(screenKbps * 10) / 10,
              totalMB: Math.round(s.screenBytes / (1024 * 1024) * 100) / 100,
            });
          }
          s.voiceBytesWindow = 0;
          s.screenPktsWindow = 0;
          s.screenBytesWindow = 0;
        }, 200);
      } catch (err) {
        // The call could not start — typically a mic that is denied or blocked.
        // There is no in-call surface for this: connectionError only renders on
        // the connection-error screen, which needs connectionState 'error', so
        // setting it here left the user sitting in the full call UI, hearing
        // others, unheard, with no message — and Leave → Join silently repeated
        // it. Do the leave-room dance instead, so the reason lands in the
        // lobby's roomError where the user actually is.
        // Only the CURRENT call may do this. A stale run (a leave or a kick
        // raced it, or a newer start owns the call) has nothing to report and
        // must stay mute — this is also what keeps a denied mic after leaving
        // from setting any error at all.
        if (!cancelled && gen === callGeneration) {
          setRoomError('Microphone access denied');
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'leave-room' }));
          }
          setInRoom(false);
          // Bumps callGeneration, so startCall's post-await guard sees the
          // mismatch: it re-arms callStarted and runs one more (idempotent)
          // teardown pass over the empty slots this catch left behind.
          stopCall();
        }
      }
    }

    // ---- Ping / latency measurement ----
    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        const ts = Date.now();
        ws.send(JSON.stringify({ type: 'ping', timestamp: ts }));
      }
    }, 5000);

    // ---- Audio playback (shared AudioContext, paced jitter buffer) ----
    // Lazy-init one shared playback AudioContext for all remote users.
    // One clock → zero clock-drift between users.
    //
    // Pacing: a single 10ms pump tops each player's scheduled audio up to
    // TARGET_LEAD ahead of the playback clock. The queue between packet
    // arrival and scheduling is the REAL jitter buffer.
    // The previous eager per-packet scheduling left zero buffered slack —
    // every main-thread stall or late packet became a click (the 3+ person
    // crackle) — and its overflow clamp rewound the playhead into already-
    // scheduled audio = robotic double playback.
    const CHUNK_DURATION = 960 / 48000; // 20ms per 960-sample frame @48kHz
    const MAX_QUEUE = 20; // hard cap on queued-but-unscheduled chunks (400ms)
    const TARGET_LEAD = 0.3; // 300ms scheduled ahead — survives the observed 200-260ms main-thread freezes
    const MAX_LEAD = 0.6; // 600ms latency bound; overflow drops, never rewinds

    function getPlaybackCtx() {
      if (!playbackCtxRef.current) {
        const ctx = new AudioContext({ sampleRate: 48000 });
        playbackCtxRef.current = ctx;
        // A context created outside a user gesture can start suspended
        // (autoplay policy). Sticky activation from the join click usually
        // lets this resume immediately; if not, recoverAfterBackground
        // resumes it on the next visibility change.
        ctx.resume().catch(() => { /* retried on visibilitychange */ });

        if (isAndroidRef.current) {
          // Route playback through the keepalive <video> element (built at
          // mount, and already in picture-in-picture). Chrome on Android
          // exempts media-element playback from background suspension and
          // treats the page as an active media session; the element being
          // PiP'd is what keeps mic capture alive once the app is hidden.
          const dest = ctx.createMediaStreamDestination();
          mediaDestRef.current = dest;
          // Chromium quirk: a MediaStreamDestination's track doesn't
          // render until something pumps it. A 50ms silent burst primes
          // it, after which the track renders continuously and the
          // element keeps playing (advancing) through silence.
          const prime = ctx.createConstantSource();
          prime.offset.value = 0;
          prime.connect(dest);
          prime.start();
          prime.stop(ctx.currentTime + 0.05);
          // Insurance: silent branch into the real destination so the
          // context stays actively processing regardless of element state.
          mediaTapRef.current = ctx.createGain();
          mediaTapRef.current.gain.value = 0;
          mediaTapRef.current.connect(ctx.destination);
          // Add the call audio to the element's existing stream. Reassigning
          // srcObject would tear the media element down and drop it out of
          // picture-in-picture; adding a track to the live MediaStream
          // leaves PiP untouched.
          const el = ensureKeepAliveElement();
          const audioTrack = dest.stream.getAudioTracks()[0];
          const attached = el && el.srcObject ? el.srcObject.getAudioTracks() : null;
          if (audioTrack && attached && !attached.includes(audioTrack)) {
            el.srcObject.addTrack(audioTrack);
          }
          // Adding an audio track can re-trigger the autoplay block on an
          // element that had been playing as effectively-muted; nudge it.
          if (el && el.paused) el.play().catch(() => { /* retried on visibilitychange */ });
          // Notification-shade media controls can also drop us into PiP
          // (the handler runs with user activation from browser UI).
          if (navigator.mediaSession && navigator.mediaSession.setActionHandler) {
            navigator.mediaSession.setActionHandler('enterpictureinpicture', () => {
              enterKeepAlivePiP();
            });
          }
        }
      }
      return playbackCtxRef.current;
    }

    // Connect a playback gain to the audible output: the media-element
    // route on Android, the tuned direct destination everywhere else.
    function connectPlaybackOutput(node) {
      if (isAndroidRef.current && mediaDestRef.current) {
        node.connect(mediaDestRef.current);
        node.connect(mediaTapRef.current);
      } else {
        node.connect(getPlaybackCtx().destination);
      }
    }

    // Retry the playback unlock once capture is active. Chrome's autoplay
    // policy allows AudioContext resume + media-element playback on pages
    // with a live getUserMedia stream, so a resume that failed at creation
    // (before the mic stream existed) succeeds here.
    function unlockPlayback() {
      const ctx = playbackCtxRef.current;
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => { /* ignore */ });
      }
      const el = keepAliveElRef.current;
      if (el && el.paused) {
        el.play().catch(() => { /* ignore */ });
      }
    }

    // Build the keepalive <video> element and its square canvas video track.
    // Called as early as possible on Android (room mount) so PiP can be
    // entered while the join tap's user activation is still valid.
    // Idempotent — returns the existing element if already built.
    function ensureKeepAliveElement() {
      if (!isAndroidRef.current || keepAliveElRef.current) return keepAliveElRef.current;
      // Square frame: the PiP window takes its shape from the video's
      // aspect ratio, so a 1:1 canvas gives a smaller, less intrusive
      // window than the 16:9 one did.
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 160;
      const c2d = canvas.getContext('2d');
      keepAliveCtx2dRef.current = c2d;
      // The keepalive element plays the rendered stream.
      const el = document.createElement('video');
      el.setAttribute('playsinline', '');
      el.autoplay = true;
      // Video-only for now; getPlaybackCtx adds the call audio track to
      // this same stream once the playback graph exists.
      el.srcObject = new MediaStream([...canvas.captureStream(30).getVideoTracks()]);
      // Paint AFTER capture starts. captureStream only emits on canvas
      // modification, so a draw made before it can be missed entirely — and
      // with no frame the element never reaches HAVE_METADATA, which makes
      // the PiP request fail with InvalidStateError.
      drawKeepAliveFrame(c2d, 'call alive');
      document.body.appendChild(el);
      // Keep it invisible in the page (not display:none — PiP entry
      // needs a rendered element); it only shows inside the PiP window.
      el.style.cssText =
        'position:fixed;top:0;left:0;width:2px;height:2px;opacity:0.01;pointer-events:none;';
      el.play().catch(() => { /* retried on visibilitychange */ });
      keepAliveElRef.current = el;
      // Track PiP state for the UI. The user swiping the window away
      // silently drops background protection — that's what the banner
      // needs to warn about, so it has to be observable.
      el.addEventListener('enterpictureinpicture', () => {
        if (!cancelled) setPipActive(true);
      });
      el.addEventListener('leavepictureinpicture', () => {
        if (!cancelled) setPipActive(false);
      });
      return el;
    }

    // Enter picture-in-picture for the keepalive video. Requires a user
    // gesture: called once at join (while the join tap's activation is
    // live), then only on explicit re-entry via the banner button
    // (CustomEvent) or the notification-shade media control.
    function enterKeepAlivePiP() {
      if (!isAndroidRef.current) return;
      const el = ensureKeepAliveElement();
      if (!el || document.pictureInPictureElement) return;
      // requestPictureInPicture() rejects with InvalidStateError while the
      // element is still HAVE_NOTHING — which is the case for the entire
      // tick in which srcObject is assigned. At mount that is exactly when
      // the join gesture fires this, so requesting immediately always threw
      // and got swallowed, which is why PiP only ever appeared via Restore.
      // loadedmetadata lands a few ms later for a canvas track, so the
      // transient activation is still live when the request goes through.
      const request = () => {
        el.requestPictureInPicture().catch(() => { /* no activation / refused */ });
      };
      if (el.readyState >= 1 /* HAVE_METADATA */) request();
      else el.addEventListener('loadedmetadata', request, { once: true });
    }

    function ensurePlayer(from) {
      if (audioPlayersRef.current[from]) return audioPlayersRef.current[from];
      const ctx = getPlaybackCtx();
      const gain = ctx.createGain();
      gain.gain.value = computeUserGain(from);
      connectPlaybackOutput(gain);
      audioPlayersRef.current[from] = { gain, queue: [], nextStartTime: 0, started: false };
      return audioPlayersRef.current[from];
    }

    // Schedule queued chunks for one player up to TARGET_LEAD ahead of now.
    function pumpPlayer(player) {
      const ctx = getPlaybackCtx();
      const now = ctx.currentTime;

      // First chunk of a new stream: start it TARGET_LEAD ahead so early
      // arrivals get buffered instead of playing with zero slack.
      if (!player.started && player.queue.length > 0) {
        player.nextStartTime = now + TARGET_LEAD;
        player.started = true;
      }

      // Underrun: queue ran dry and the playhead is in the past. Jump it to
      // now so the next chunk plays immediately (one short silence gap).
      if (player.queue.length === 0 && player.nextStartTime < now) {
        player.nextStartTime = now;
      }

      while (player.queue.length > 0 && player.nextStartTime < now + TARGET_LEAD) {
        const buffer = player.queue.shift();
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(player.gain);
        source.start(player.nextStartTime);
        player.nextStartTime += CHUNK_DURATION;
      }

      // Latency overflow (sender clock faster than ours, or a packet burst):
      // drop the OLDEST queued chunk instead of rewinding the playhead.
      // Rewinding made new audio play on top of already-scheduled audio.
      if (player.nextStartTime > now + MAX_LEAD && player.queue.length > 0) {
        player.queue.shift();
      }
    }

    function pumpPlayers() {
      for (const nick of Object.keys(audioPlayersRef.current)) {
        pumpPlayer(audioPlayersRef.current[nick]);
      }
      for (const nick of Object.keys(screenAudioPlayersRef.current)) {
        pumpPlayer(screenAudioPlayersRef.current[nick]);
      }
    }

    // PiP window: redraw the frame with the current loudest speaker, drawn
    // in that speaker's colour. Square (160x160) keeps the window small.
    function drawKeepAliveFrame(cctx, text, color) {
      cctx.fillStyle = '#101013';
      cctx.fillRect(0, 0, 160, 160);
      cctx.textAlign = 'center';
      cctx.fillStyle = '#9aa0a6';
      cctx.font = 'bold 11px monospace';
      cctx.fillText('💩 SHITCORD', 80, 72);
      cctx.fillStyle = color || '#e8e6e3';
      cctx.font = 'bold 15px monospace';
      cctx.fillText(text, 80, 100);
    }
    let pipDrawnText = '';
    let pipDrawnColor = '';
    function updateKeepAliveFrame() {
      const cctx = keepAliveCtx2dRef.current;
      if (!cctx) return;
      // Loudest remote voice speaker above a low noise floor.
      let loudest = null;
      let loudestLevel = 0.02;
      for (const [from, level] of Object.entries(audioLevelsRef.current)) {
        if (from === nicknameRef.current) continue; // self
        if (from.startsWith('screen:')) continue;   // screen audio
        if (level > loudestLevel) {
          loudestLevel = level;
          loudest = from;
        }
      }
      const nick = loudest && loudest.length > 14
        ? `${loudest.slice(0, 13)}…`
        : loudest;
      const text = nick || 'call alive';
      // userColor hashes the full nickname, so it matches the grid/chat.
      const color = loudest ? userColor(loudest) : '#e8e6e3';
      if (text !== pipDrawnText || color !== pipDrawnColor) {
        pipDrawnText = text;
        pipDrawnColor = color;
        drawKeepAliveFrame(cctx, text, color);
      }
    }
    // Foreground refresh. Android throttles timers hard once the app is
    // hidden — which is exactly when the PiP window is on screen — so a timer
    // alone freezes the frame on whatever was last drawn. The audio path
    // drives the same update (see maybeUpdateKeepAliveFrame), and packets
    // keep arriving in the background because staying alive is the point.
    let lastPipDraw = 0;
    function maybeUpdateKeepAliveFrame() {
      const now = Date.now();
      if (now - lastPipDraw < 500) return;
      lastPipDraw = now;
      updateKeepAliveFrame();
    }

    function playAudioBinary(from, float32) {
      if (cancelled) return;

      try {
        const player = ensurePlayer(from);
        const ctx = getPlaybackCtx();
        const buffer = ctx.createBuffer(1, float32.length, 48000);
        buffer.getChannelData(0).set(float32);

        audioLevelsRef.current[from] = computeRms(float32);
        // Keep the PiP frame live while hidden — the interval can't.
        maybeUpdateKeepAliveFrame();

        while (player.queue.length >= MAX_QUEUE) player.queue.shift();
        player.queue.push(buffer);
        // Paced by pumpPlayers — scheduling here per-packet was the crackle
        // root cause (zero buffered slack under main-thread contention).
      } catch {
        // Silently fail
      }
    }

    // ---- Screen audio playback ----
    function ensureScreenPlayer(from) {
      if (screenAudioPlayersRef.current[from]) return screenAudioPlayersRef.current[from];
      const ctx = getPlaybackCtx();
      const gain = ctx.createGain();
      gain.gain.value = screenAudioVolumeRef.current;
      connectPlaybackOutput(gain);
      screenAudioPlayersRef.current[from] = { gain, queue: [], nextStartTime: 0, started: false };
      return screenAudioPlayersRef.current[from];
    }

    function playScreenAudio(from, float32) {
      if (cancelled) return;
      if (!screenAudioEnabledRef.current) return; // don't play until user views stream

      try {
        const player = ensureScreenPlayer(from);
        player.gain.gain.value = screenAudioVolumeRef.current;
        const ctx = getPlaybackCtx();
        const buffer = ctx.createBuffer(1, float32.length, 48000);
        buffer.getChannelData(0).set(float32);

        while (player.queue.length >= MAX_QUEUE) player.queue.shift();
        player.queue.push(buffer);
        // Paced by pumpPlayers (same shared pump as voice).
      } catch {
        // Silently fail
      }
    }

    // ---- Mobile background survival ----
    // Screen Wake Lock: keep the screen on during calls so the phone
    // doesn't auto-sleep into the background (which kills audio).
    let wakeLock = null;
    const acquireWakeLock = () => {
      if (document.visibilityState !== 'visible' || !navigator.wakeLock) return;
      navigator.wakeLock
        .request('screen')
        .then((lock) => {
          wakeLock = lock;
          // Screen may unlock for OS reasons — re-acquire while visible.
          lock.addEventListener('release', () => {
            wakeLock = null;
            acquireWakeLock();
          });
        })
        .catch(() => { /* unsupported or denied — ignore */ });
    };

    // Mobile browsers suspend AudioContexts and kill the mic track when
    // the tab is hidden. Recover everything when the user comes back.
    async function recoverAfterBackground() {
      // 1. Resume any suspended audio contexts (capture, playback, screen)
      const ctxs = [audioContextRef.current, playbackCtxRef.current, screenAudioCtxRef.current];
      for (const ctx of ctxs) {
        if (ctx && ctx.state === 'suspended') {
          try { await ctx.resume(); } catch { /* ignore */ }
        }
      }

      // 1b. Android keepalive element: retry play() if it got paused
      // (autoplay rejection at creation, or a pause from media controls).
      const keepAliveEl = keepAliveElRef.current;
      if (keepAliveEl && keepAliveEl.paused) {
        keepAliveEl.play().catch(() => { /* ignore */ });
      }

      // 2. Mic: backgrounded mobile browsers end (or mute) the capture
      // track. Re-request it and rewire the graph.
      const stream = localStreamRef.current;
      if (stream) {
        const dead = stream.getAudioTracks().some((t) => t.readyState === 'ended' || t.muted);
        if (dead) {
          try {
            const newStream = await navigator.mediaDevices.getUserMedia({
              audio: {
                sampleRate: 48000,
                channelCount: 1,
                noiseSuppression: true,
                echoCancellation: true,
              },
            });
            if (cancelled) { newStream.getTracks().forEach((t) => t.stop()); return; }
            stream.getTracks().forEach((t) => t.stop());
            localStreamRef.current = newStream;
            const graph = micGraphRef.current;
            const ctx = audioContextRef.current;
            if (graph && ctx) {
              const newSource = ctx.createMediaStreamSource(newStream);
              graph.source.disconnect();
              graph.source = newSource;
              newSource.connect(graph.compressor);
              newSource.connect(graph.analyser);
            }
          } catch {
            // Permission lost or device busy — mic stays off until rejoin.
          }
        }
      }

      // 3. If the WebSocket died while hidden, surface the disconnected state
      // so the user can rejoin (onclose may have already done it). Not while a
      // retry is in flight though: that state is the reconnect's to own, and
      // overwriting it would offer a Rejoin button over a call coming back.
      if (ws.readyState === WebSocket.CLOSED && !cancelled && !isRetrying()) {
        setConnectionState('disconnected');
      }
    }

    // The browser knows when the network comes back, which beats waiting out
    // the rest of a backoff that was only ever guessing.
    const onOnline = () => {
      if (cancelled || isDeliberateClose() || ws.readyState === WebSocket.OPEN) return;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        connect();
      }
    };
    window.addEventListener('online', onOnline);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        acquireWakeLock();
        recoverAfterBackground();
        // Deliberately NOT exiting PiP on return to the app. Re-entering
        // needs a fresh user gesture, so dropping the window here would
        // mean the next backgrounding silently loses the mic — the exact
        // thing this feature exists to prevent.
      }
    };

    // Reachable from outside the effect (leaveVoice), which cannot call the
    // hoisted declaration directly.
    stopCallRef.current = stopCall;

    // ---- Cleanup ----
    return () => {
      cancelled = true;

      // Stop ping interval
      if (pingInterval) clearInterval(pingInterval);

      // A queued retry would otherwise fire into a dead effect and open a
      // socket nothing is listening to.
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      window.removeEventListener('online', onOnline);

      // Close WebSocket
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close();
      }

      // Unmount always tears the call down too (no-op when already left).
      stopCall();
    };
  }, [token]);

  // ---- Controls ----

  const toggleMute = useCallback(() => {
    const newMuted = !isMutedRef.current;
    isMutedRef.current = newMuted;
    setIsMuted(newMuted);
    try { localStorage.setItem('voxroom_muted', String(newMuted)); } catch { /* ignore */ }

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'mute' }));
    }
  }, []);

  const toggleDeafen = useCallback(() => {
    const newDeafened = !isDeafenedRef.current;
    isDeafenedRef.current = newDeafened;
    setIsDeafened(newDeafened);
    try { localStorage.setItem('voxroom_deafened', String(newDeafened)); } catch { /* ignore */ }

    Object.entries(audioPlayersRef.current).forEach(([nickname, p]) => {
      try {
        p.gain.gain.value = computeUserGain(nickname);
      } catch {
        // ignore
      }
    });
  }, []);

  const setRemoteVolume = useCallback((vol) => {
    remoteVolumeRef.current = vol;
    Object.entries(audioPlayersRef.current).forEach(([nickname, p]) => {
      try {
        p.gain.gain.value = computeUserGain(nickname);
      } catch {
        // ignore
      }
    });
  }, []);

  const setUserVolume = useCallback((nickname, vol) => {
    if (!userVolumeRef.current[nickname]) {
      userVolumeRef.current[nickname] = { gain: 1.0, muted: false };
    }
    userVolumeRef.current[nickname].gain = vol;
    userVolumeRef.current[nickname].muted = false;
    try { localStorage.setItem('voxroom_user_volumes', JSON.stringify(userVolumeRef.current)); } catch { /* ignore */ }
    const player = audioPlayersRef.current[nickname];
    if (player) {
      try {
        player.gain.gain.value = computeUserGain(nickname);
      } catch {
        // ignore
      }
    }
  }, []);

  const toggleUserMute = useCallback((nickname) => {
    if (!userVolumeRef.current[nickname]) {
      userVolumeRef.current[nickname] = { gain: 1.0, muted: false };
    }
    userVolumeRef.current[nickname].muted = !userVolumeRef.current[nickname].muted;
    try { localStorage.setItem('voxroom_user_volumes', JSON.stringify(userVolumeRef.current)); } catch { /* ignore */ }
    const player = audioPlayersRef.current[nickname];
    if (player) {
      try {
        player.gain.gain.value = computeUserGain(nickname);
      } catch {
        // ignore
      }
    }
  }, []);

  const isUserMuted = useCallback((nickname) => {
    return !!userVolumeRef.current[nickname]?.muted;
  }, []);

  const getUserVolume = useCallback((nickname) => {
    const settings = userVolumeRef.current[nickname];
    if (!settings) return 100; // default 100%
    return Math.round(settings.gain * 100);
  }, []);

  const setScreenAudioVolume = useCallback((vol) => {
    screenAudioVolumeRef.current = vol;
    Object.values(screenAudioPlayersRef.current).forEach((p) => {
      try { p.gain.gain.value = vol; } catch { /* ignore */ }
    });
  }, []);

  const endSession = useCallback(() => {
    // Logging out: the socket closing here must not be read as a dropped link.
    deliberateCloseRef.current = true;
    if (wsRef.current) {
      wsRef.current.close();
    }
  }, []);

  const enterRoom = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'enter-room' }));
      return;
    }
    // Without this the send is a silent no-op and the Join button just looks
    // dead. The lobby renders roomError, which is where the user is looking.
    setRoomError('Connection lost — reload to rejoin');
  }, []);

  const leaveVoice = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'leave-room' }));
    }
    stopCallRef.current?.();
    // Leaving on purpose: a later reconnect belongs in the lobby, not the call.
    wantRoomRef.current = false;
    setInRoom(false);
    // A kick notice ("Removed by …") describes the visit it happened on.
    // entered-room clears roomError but not notice, so without this the next
    // voluntary Leave brings the old notice back to the lobby.
    setNotice(null);
    // The server excludes us from our own user-left; drop self locally.
    const list = participantsRef.current.filter((p) => !p.isLocal);
    participantsRef.current = list;
    setParticipants([...list]);
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const startScreenShare = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        // Request audio processing on the captured audio. Without AEC, the
        // sharer's speakers (or a shared tab's audio) feed other callers'
        // voices back into the display-audio loopback — viewers hear
        // themselves. suppressLocalAudioPlayback also mutes tab audio on the
        // sharer's machine so it can't loop back acoustically. Unsupported
        // platforms ignore these (best-effort constraints).
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          suppressLocalAudioPlayback: true,
        },
      });
      screenStreamRef.current = stream;

      setIsSharingScreen(true);

      // Send screen-started to relay (include hasAudio hint for receivers)
      const hasAudio = stream.getAudioTracks().length > 0;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'screen-start', hasAudio }));
      }

      // ---- Screen audio capture via AudioWorklet ----
      if (hasAudio) {
        // Initialize a dedicated Opus encoder for screen audio.
        // Sharing the voice encoder would contaminate its internal prediction
        // state — voice and system audio have completely different characteristics.
        await initScreenOpus();

        const audioCtx = new AudioContext({ sampleRate: 48000 });
        screenAudioCtxRef.current = audioCtx;
        await audioCtx.audioWorklet.addModule('/opus-worklet.js');
        const screenWorklet = new AudioWorkletNode(audioCtx, 'opus-capture-processor');
        screenAudioWorkletRef.current = screenWorklet;

        const screenSource = audioCtx.createMediaStreamSource(stream);
        screenSource.connect(screenWorklet);
        // Don't loop back screen audio locally — just capture for remote peers.
        // The worklet still needs output connected or the graph may be optimized away.
        const dummy = audioCtx.createGain();
        dummy.gain.value = 0;
        screenWorklet.connect(dummy);
        dummy.connect(audioCtx.destination);

        screenWorklet.port.onmessage = (event) => {
          try {
            const opusPacket = encodeScreenOpus(event.data);
            const src = new Uint8Array(opusPacket);
            const out = new Uint8Array(1 + src.length);
            out[0] = 1; // streamType: screen audio
            out.set(src, 1);
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(out.buffer);
            }
          } catch {
            // skip
          }
        };
      }

      // ---- Screen video via H.264 WebCodecs ----
      screenCodecRef.current = 'h264';
      const videoTrack = stream.getVideoTracks()[0];
      let screenFrameTs = 0;
      let screenFrameCount = 0;
      let screenDesc = null;

      let screenDroppedFrames = 0;
      screenH264EncoderRef.current = createH264Encoder(videoTrack, (chunk, desc) => {
        // Store description and send as streamType 3 (once + on every keyframe for late joiners)
        if (desc) screenDesc = desc;
        if (screenDesc && screenFrameCount % 90 === 0) {
          const descArr = new Uint8Array(screenDesc);
          const dout = new Uint8Array(1 + descArr.length);
          dout[0] = 3;
          dout.set(descArr, 1);
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(dout.buffer);
          }
        }
        screenFrameCount++;

        // Backpressure: when the WebSocket send buffer is bloated (>64 KB),
        // drop non-key video frames so small voice packets don't get stuck
        // behind large video NAL units (TCP head-of-line blocking).
        const ws = wsRef.current;
        const bufferBloated = ws && ws.bufferedAmount > 65536;
        const isVideoKey = chunk.type === 'key';

        if (bufferBloated && !isVideoKey) {
          screenDroppedFrames++;
          if (screenDroppedFrames % 30 === 0) {
            console.warn(`[screen] backpressure: dropped ${screenDroppedFrames} frames (buffer ${Math.round(ws.bufferedAmount / 1024)} KB)`);
          }
          return;
        }
        if (!bufferBloated && screenDroppedFrames > 0) {
          console.info(`[screen] backpressure eased after dropping ${screenDroppedFrames} frames`);
          screenDroppedFrames = 0;
        }

        statsRef.current.screenPkts++;
        statsRef.current.screenPktsWindow++;
        statsRef.current.screenBytes += chunk.byteLength;
        statsRef.current.screenBytesWindow += chunk.byteLength;

        if (ws && ws.readyState === WebSocket.OPEN) {
          const src = new Uint8Array(chunk.byteLength);
          chunk.copyTo(src);
          const out = new Uint8Array(1 + src.length);
          out[0] = 2;
          out.set(src, 1);
          ws.send(out.buffer);
        }
        screenFrameTs += 33333;
      });

      videoTrack.addEventListener('ended', () => {
        stopScreenShare();
      });
    } catch (err) {
      if (err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        console.error('Screen share failed:', err);
      }
    }
  }, []);

  const stopScreenShare = useCallback(() => {
    // Stop H.264 encoder
    if (screenH264EncoderRef.current) {
      try { screenH264EncoderRef.current.stop(); } catch { /* ignore */ }
      screenH264EncoderRef.current = null;
    }
    screenCodecRef.current = null;

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (screenAudioWorkletRef.current) {
      try { screenAudioWorkletRef.current.disconnect(); } catch { /* ignore */ }
      screenAudioWorkletRef.current = null;
    }
    if (screenAudioCtxRef.current) {
      try { screenAudioCtxRef.current.close(); } catch { /* ignore */ }
      screenAudioCtxRef.current = null;
    }
    try { freeScreenOpus(); } catch { /* ignore */ }
    try { freeScreenOpusDecoder(); } catch { /* ignore */ }
    setIsSharingScreen(false);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'screen-stop' }));
    }
  }, []);

  return {
    participants,
    isMuted,
    toggleMute,
    connectionState,
    connectionError,
    inRoom,
    roomError,
    online,
    notice,
    dismissNotice,
    enterRoom,
    leaveVoice,
    endSession,
    sendJson: useCallback((obj) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(obj));
      }
    }, []),
    setChatHandler: useCallback((handler) => {
      chatHandlerRef.current = handler;
      return () => {
        if (chatHandlerRef.current === handler) chatHandlerRef.current = null;
      };
    }, []),
    kickUser: useCallback(async (uid) => {
      const res = await fetch('/api/kick', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ uid }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'kick failed');
      }
    }, [token]),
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
    getUserVolume,
    setScreenAudioVolume,
    audioLevels,
    localMicLevel,
    pipActive,
    voiceStats,
    screenStats,
    screenCodec: screenCodecRef.current,
    setScreenVideoHandler: useCallback((handler) => {
      screenVideoHandlerRef.current = handler;
    }, []),
    setScreenAudioEnabled: useCallback((enabled) => {
      screenAudioEnabledRef.current = enabled;
    }, []),
  };
}
