import { useState, useEffect, useRef, useCallback } from 'react';
import { initOpus, encodeOpus, ensureUserDecoder, decodeUserOpus, concealUserLoss, freeUserDecoder, freeOpus, initScreenOpus, encodeScreenOpus, freeScreenOpus, initScreenOpusDecoder, decodeScreenOpus, freeScreenOpusDecoder } from '../opus';
import { initRnnoise, denoiseFrame, freeRnnoise } from '../rnnoise';
import { createH264Encoder, createH264Decoder, isH264Supported } from '../h264';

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
  const latencyRef = useRef(null);

  const wsRef = useRef(null);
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
  const joinSoundRef = useRef(null);
  const leaveSoundRef = useRef(null);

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
    let diagDecodeErrs = 0; // TEMP-DIAG: decode error counter

    // TEMP-DIAG (?bgdiag=1): mobile background probe. Samples visibility,
    // AudioContext states, worklet post rate, packets sent, and max frame
    // RMS every second into an on-screen panel. Tells us which layer dies
    // when the PWA is backgrounded. Remove this block after diagnosis.
    // Armed via ?bgdiag=1 (or =0 to disarm) and persisted so the installed
    // PWA (which always opens at /) inherits the flag.
    const bgDiagParam = new URLSearchParams(window.location.search).get('bgdiag');
    const bgDiag = bgDiagParam
      ? (localStorage.setItem('voxroom_bgdiag', bgDiagParam), true)
      : localStorage.getItem('voxroom_bgdiag') === '1';
    const bgEvents = []; // event log lines with relative seconds
    let bgPosts = 0; // worklet frames posted this sample window
    let bgSent = 0; // audio packets sent this sample window
    let bgRmsMax = 0; // loudest frame RMS this sample window
    let bgDiv = null;
    let bgDiagInterval = null;
    const bgStart = performance.now();

    const bgLog = (line) => {
      if (!bgDiag) return;
      bgEvents.push(`${((performance.now() - bgStart) / 1000).toFixed(1)}s ${line}`);
      if (bgEvents.length > 3000) bgEvents.shift();
    };

    const bgTrackState = () => {
      const s = localStreamRef.current;
      if (!s) return 'none';
      const t = s.getAudioTracks()[0];
      return t ? `muted=${t.muted} ready=${t.readyState}` : 'no-track';
    };

    const bgAttachTrack = (stream) => {
      if (!bgDiag) return;
      stream.getAudioTracks().forEach((t) => {
        t.addEventListener('mute', () => bgLog('track: mute'));
        t.addEventListener('unmute', () => bgLog('track: unmute'));
        t.addEventListener('ended', () => bgLog('track: ended'));
      });
    };

    if (bgDiag) {
      bgDiv = document.createElement('div');
      bgDiv.style.cssText =
        'position:fixed;top:0;left:0;z-index:99999;max-width:96vw;max-height:85vh;overflow:auto;' +
        'background:rgba(0,0,0,0.88);color:#0f0;font:10px/1.4 monospace;padding:8px;white-space:pre-wrap;';
      document.body.appendChild(bgDiv);
      bgLog('bgdiag enabled');
      document.addEventListener('visibilitychange', () =>
        bgLog(`visibility -> ${document.visibilityState}`));
    }

    // Determine WebSocket URL matching nginx /ws proxy path
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsUrl = `${protocol}://${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join', token }));
    };

    joinSoundRef.current = new Audio('/assets/join_chat.mp3');
    leaveSoundRef.current = new Audio('/assets/exit_chat.mp3');

    ws.onmessage = (event) => {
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
          const dT0 = performance.now();
          // Decode with THIS speaker's dedicated decoder — a shared decoder
          // corrupts Opus state when streams interleave (3+ person crackle).
          const pcm = decodeUserOpus(from, opusPacket);
          if (pcm) playAudioBinary(from, pcm);
          const dMs = performance.now() - dT0;
          if (dMs > 50) console.warn(`[DIAG] TASK voice-decode ${dMs.toFixed(0)}ms from=${from}`);
        } catch (err) {
          // TEMP-DIAG: log decode failures (throttled)
          diagDecodeErrs++;
          if (diagDecodeErrs <= 10 || diagDecodeErrs % 100 === 0) {
            console.warn(`[DIAG] DECODE-ERR #${diagDecodeErrs} from=${from}: ${err && err.message ? err.message : err}`);
          }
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

          const list = msg.participants.map((p) => ({
            nickname: p.nickname,
            muted: p.muted,
            latency: p.latency || null,
            isLocal: p.nickname === nicknameRef.current,
            isSpeaking: false,
          }));

          // Ensure self is in list
          if (!list.find((p) => p.isLocal)) {
            list.push({
              nickname: nicknameRef.current,
              muted: false,
              latency: null,
              isLocal: true,
              isSpeaking: false,
            });
          }

          participantsRef.current = list;

          // One Opus decoder per remote speaker — sharing one decoder across
          // streams corrupts codec state (the 3+ participant crackle).
          for (const p of list) {
            if (!p.isLocal) ensureUserDecoder(p.nickname).catch(() => {});
          }

          // Handle active screen share for late joiners
          if (msg.screenShare) {
            const ss = msg.screenShare;
            // Mark sharing participant
            const withShare = list.map((p) => ({
              ...p,
              isSharing: p.nickname === ss.nickname,
            }));
            participantsRef.current = withShare;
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
            setParticipants([...withShare]);
          } else {
            setParticipants([...list]);
          }
          setConnectionState('connected');
          break;
        }

        case 'user-joined': {
          const list = [...participantsRef.current];
          if (!list.find((p) => p.nickname === msg.nickname)) {
            list.push({
              nickname: msg.nickname,
              muted: false,
              latency: null,
              isLocal: false,
              isSpeaking: false,
            });
          }
          participantsRef.current = list;
          setParticipants([...list]);

          // Dedicated decoder for the new speaker's stream
          ensureUserDecoder(msg.nickname).catch(() => {});

          // Play join sound for other users (not self)
          if (msg.nickname !== nicknameRef.current && joinSoundRef.current) {
            joinSoundRef.current.currentTime = 0;
            joinSoundRef.current.play().catch(() => {});
          }
          break;
        }

        case 'user-left': {
          const list = participantsRef.current.filter(
            (p) => p.nickname !== msg.nickname,
          );
          participantsRef.current = list;
          setParticipants([...list]);

          // Play leave sound
          if (leaveSoundRef.current) {
            leaveSoundRef.current.currentTime = 0;
            leaveSoundRef.current.play().catch(() => {});
          }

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
      }
    };

    ws.onclose = (e) => {
      bgLog(`ws close code=${e ? e.code : '?'}`);
      if (!cancelled) {
        setConnectionState('disconnected');
      }
    };

    ws.onerror = () => {
      if (!cancelled) {
        setConnectionState('error');
        setConnectionError('WebSocket connection failed');
      }
    };

    // ---- Audio capture ----
    let speakingInterval = null;
    async function setupAudio() {
      try {
        // Init Opus WASM codec + RNNoise WASM
        await initOpus();
        await initRnnoise();

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            sampleRate: 48000,
            channelCount: 1,
            noiseSuppression: true,
            echoCancellation: true,
          },
        });
        if (cancelled) return;
        localStreamRef.current = stream;
        bgAttachTrack(stream);
        bgLog('mic stream acquired');

        const audioCtx = new AudioContext({ sampleRate: 48000 });
        audioContextRef.current = audioCtx;
        if (bgDiag) {
          audioCtx.addEventListener('statechange', () =>
            bgLog(`capture ctx -> ${audioCtx.state}`));
          bgLog(`capture ctx created: ${audioCtx.state}`);
        }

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

        // Helper: prefix an Opus packet with streamType byte and send.
        // Server prepends [nickLen LE][nickname] and broadcasts to peers.
        // streamType: 0 = mic, 1 = screen audio.
        function sendAudioPacket(opusPacket, streamType) {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (bgDiag) bgSent++;
          const src = new Uint8Array(opusPacket);
          const out = new Uint8Array(1 + src.length);
          out[0] = streamType;
          out.set(src, 1);
          ws.send(out.buffer);
        }

        // The worklet posts full 960-sample Float32Array frames.
        // Encode each into an Opus packet and send via WebSocket.
        // TEMP-DIAG: log stalls between worklet posts (sender-side burstiness)
        // Throttled to 1 log/s — console spam in devtools is itself a load.
        let diagLastPost = performance.now();
        let diagGapCount = 0;
        let diagGapMax = 0;
        let diagGapLogAt = 0;
        workletNode.port.onmessage = (event) => {
          const nowTs = performance.now();
          const gap = nowTs - diagLastPost;
          diagLastPost = nowTs;
          if (gap > 25) {
            diagGapCount++;
            if (gap > diagGapMax) diagGapMax = gap;
            if (nowTs - diagGapLogAt > 1000) {
              console.warn(`[DIAG] CAPTURE-GAP x${diagGapCount} in 1s (max ${diagGapMax.toFixed(0)}ms; avg post interval ${(1000 / Math.max(diagGapCount, 1)).toFixed(0)}ms when stalled)`);
              diagGapCount = 0;
              diagGapMax = 0;
              diagGapLogAt = nowTs;
            }
          }
          if (cancelled) return;
          if (isMutedRef.current || isDeafenedRef.current) return;
          if (bgDiag) bgPosts++;

          try {
            const dT0 = performance.now();
            const pcm = denoiseFrame(event.data);
            const rms = computeRms(pcm);
            if (bgDiag && rms > bgRmsMax) bgRmsMax = rms;
            localLevelRef.current = rms;
            audioLevelsRef.current[nicknameRef.current] = rms;
            const opusPacket = encodeOpus(pcm);
            sendAudioPacket(opusPacket, 0);
            const dMs = performance.now() - dT0;
            if (dMs > 50) console.warn(`[DIAG] TASK capture-encode ${dMs.toFixed(0)}ms`);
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
        if (!cancelled) {
          setConnectionError('Microphone access denied');
        }
      }
    }

    setupAudio();

    // ---- Ping / latency measurement ----
    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        const ts = Date.now();
        ws.send(JSON.stringify({ type: 'ping', timestamp: ts }));
      }
    }, 5000);

    // TEMP-DIAG (?bgdiag=1): 1s sampler — which layer dies in background?
    if (bgDiag) {
      bgDiagInterval = setInterval(() => {
        const capCtx = audioContextRef.current;
        const playCtx = playbackCtxRef.current;
        bgLog(
          `vis=${document.visibilityState} capCtx=${capCtx ? capCtx.state : '-'} ` +
          `playCtx=${playCtx ? playCtx.state : '-'} ` +
          `el=${keepAliveElRef.current ? (keepAliveElRef.current.paused ? 'paused' : 'playing') : '-'} ` +
          `posts=${bgPosts} sent=${bgSent} ` +
          `rmsMax=${bgRmsMax.toFixed(4)} track[${bgTrackState()}] ws=${ws.readyState}`,
        );
        bgPosts = 0;
        bgSent = 0;
        bgRmsMax = 0;
        if (bgDiv) {
          bgDiv.textContent =
            `BG-DIAG — 1 sample/s, newest last (posts=worklet frames/s, ` +
            `sent=packets/s, rmsMax=louder=real mic audio)\n` +
            `${'-'.repeat(80)}\n` +
            bgEvents.slice(-600).join('\n');
        }
      }, 1000);
    }

    // TEMP-DIAG: main-thread responsiveness + per-player queue state
    let diagClockStart = null;
    let diagCapStart = null;
    let diagLastTick = performance.now();
    const diagLagInterval = setInterval(() => {
      const nowTs = performance.now();
      const lag = nowTs - diagLastTick - 200;
      if (lag > 25) console.warn(`[DIAG] LOOP-LAG ${lag.toFixed(0)}ms (main thread blocked)`);
      diagLastTick = nowTs;
    }, 200);

    // TEMP-DIAG: Long Tasks API — every main-thread task >100ms is the
    // direct cause of the audio buffer underruns (crackle). Logs them all.
    let longTaskObserver = null;
    if (typeof PerformanceObserver !== 'undefined') {
      try {
        longTaskObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            console.warn(`[DIAG] LONGTASK ${Math.round(entry.duration)}ms`);
          }
        });
        longTaskObserver.observe({ entryTypes: ['longtask'] });
      } catch {
        // unsupported browser — ignore
      }
    }

    const diagStateInterval = setInterval(() => {
      const ctx = playbackCtxRef.current;
      if (!ctx) return;
      const nowS = ctx.currentTime;
      // TEMP-DIAG: audio clock vs wall clock. Ratio < 1 = audio clock running slow.
      if (!diagClockStart) {
        diagClockStart = { wall: performance.now(), ctx: nowS };
      }
      const wallElapsedS = (performance.now() - diagClockStart.wall) / 1000;
      const ctxElapsedS = nowS - diagClockStart.ctx;
      const clockRatio = wallElapsedS > 1 ? ctxElapsedS / wallElapsedS : null;
      // TEMP-DIAG: capture context clock ratio too (worklet runs on this clock)
      const capCtx = audioContextRef.current;
      let capRatio = null;
      if (capCtx && capCtx.state === 'running') {
        if (!diagCapStart) {
          diagCapStart = { wall: performance.now(), ctx: capCtx.currentTime };
        }
        const capWall = (performance.now() - diagCapStart.wall) / 1000;
        const capCtxS = capCtx.currentTime - diagCapStart.ctx;
        if (capWall > 1) capRatio = capCtxS / capWall;
      }
      const rows = Object.entries(audioPlayersRef.current)
        .map(([n, p]) => `${n}:q=${p.queue.length},lead=${Math.round((p.nextStartTime - nowS) * 1000)}ms${p.drops ? `,drops=${p.drops}` : ''}`)
        .join(' | ');
      if (rows) console.log(`[DIAG] STATE ${rows}${clockRatio ? ` | playClock=${clockRatio.toFixed(3)}` : ''}${capRatio ? ` capClock=${capRatio.toFixed(3)}` : ''}`);
    }, 2000);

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
        ctx.resume().catch((err) => bgLog(`playback resume rejected: ${err && err.name}`));

        if (isAndroidRef.current) {
          // Route playback through a real <video> element. Chrome on
          // Android exempts media-element playback from background
          // suspension and treats the page as an active media session.
          // The video track lets the element enter picture-in-picture,
          // which keeps mic capture alive while the screen is locked
          // (hidden-tab capture is otherwise blocked by Chrome).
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
          // Static canvas frame → video track so the PiP window has
          // something to show (audio-only streams render a black window).
          const canvas = document.createElement('canvas');
          canvas.width = 160;
          canvas.height = 90;
          const c2d = canvas.getContext('2d');
          keepAliveCtx2dRef.current = c2d;
          pipDrawnText = 'call alive';
          drawKeepAliveFrame(c2d, pipDrawnText);
          const pipStream = new MediaStream([
            ...dest.stream.getAudioTracks(),
            ...canvas.captureStream(30).getVideoTracks(),
          ]);
          // The keepalive element plays the rendered stream.
          const el = document.createElement('video');
          el.setAttribute('playsinline', '');
          el.autoplay = true;
          el.srcObject = pipStream;
          document.body.appendChild(el);
          // Keep it invisible in the page (not display:none — PiP entry
          // needs a rendered element); it only shows inside the PiP window.
          el.style.cssText =
            'position:fixed;top:0;left:0;width:2px;height:2px;opacity:0.01;pointer-events:none;';
          el.play().catch(() => { /* retried on visibilitychange */ });
          keepAliveElRef.current = el;
          if (bgDiag) {
            el.addEventListener('enterpictureinpicture', () => bgLog('pip: entered'));
            el.addEventListener('leavepictureinpicture', () => bgLog('pip: left'));
            bgLog('keepalive <video> element created');
          }
          // Notification-shade media controls can also drop us into PiP
          // (the handler runs with user activation from browser UI).
          if (navigator.mediaSession && navigator.mediaSession.setActionHandler) {
            navigator.mediaSession.setActionHandler('enterpictureinpicture', () => {
              enterKeepAlivePiP();
            });
          }
        }
        if (bgDiag) {
          ctx.addEventListener('statechange', () => bgLog(`playback ctx -> ${ctx.state}`));
          bgLog(`playback ctx created: ${ctx.state}`);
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
        ctx.resume()
          .then(() => bgLog('unlock: playback resume ok'))
          .catch((err) => bgLog(`unlock: playback resume rejected: ${err && err.name}`));
      }
      const el = keepAliveElRef.current;
      if (el && el.paused) {
        el.play()
          .then(() => bgLog('unlock: keepalive play ok'))
          .catch((err) => bgLog(`unlock: keepalive play rejected: ${err && err.name}`));
      }
    }

    // Enter picture-in-picture for the keepalive video. Requires a user
    // gesture, so it's driven by the banner button (CustomEvent) or the
    // notification-shade media control — never called blindly on hide.
    function enterKeepAlivePiP() {
      const el = keepAliveElRef.current;
      if (!el || document.pictureInPictureElement) return;
      el.requestPictureInPicture()
        .then(() => bgLog('pip: enter ok'))
        .catch((err) => bgLog(`pip: enter rejected: ${err && err.name}`));
    }

    function ensurePlayer(from) {
      if (audioPlayersRef.current[from]) return audioPlayersRef.current[from];
      const ctx = getPlaybackCtx();
      const gain = ctx.createGain();
      gain.gain.value = computeUserGain(from);
      connectPlaybackOutput(gain);
      audioPlayersRef.current[from] = { nick: from, gain, queue: [], nextStartTime: 0, started: false, drops: 0 };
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
        player.drops++;
        // Throttled: only log every 50th drop — overflow can persist for a while.
        if (player.drops % 50 === 0) {
          console.warn(`[DIAG] DROP ${player.nick}: lead=${Math.round((player.nextStartTime - now) * 1000)}ms > ${MAX_LEAD * 1000}ms, dropped oldest queued chunk (total ${player.drops})`);
        }
      }
    }

    function pumpPlayers() {
      for (const nick of Object.keys(audioPlayersRef.current)) {
        const dT0 = performance.now();
        pumpPlayer(audioPlayersRef.current[nick]);
        const dMs = performance.now() - dT0;
        if (dMs > 50) console.warn(`[DIAG] TASK pump ${dMs.toFixed(0)}ms ${nick}`);
      }
      for (const nick of Object.keys(screenAudioPlayersRef.current)) {
        const dT0 = performance.now();
        pumpPlayer(screenAudioPlayersRef.current[nick]);
        const dMs = performance.now() - dT0;
        if (dMs > 50) console.warn(`[DIAG] TASK pump ${dMs.toFixed(0)}ms ${nick}`);
      }
    }

    const pumpInterval = setInterval(pumpPlayers, 10);

    // PiP window: redraw the frame with the current loudest speaker.
    function drawKeepAliveFrame(cctx, text) {
      cctx.fillStyle = '#101013';
      cctx.fillRect(0, 0, 160, 90);
      cctx.textAlign = 'center';
      cctx.fillStyle = '#9aa0a6';
      cctx.font = 'bold 9px monospace';
      cctx.fillText('💩 SHITCORD', 80, 16);
      cctx.fillStyle = '#e8e6e3';
      cctx.font = 'bold 13px monospace';
      cctx.fillText(text, 80, 50);
    }
    let pipDrawnText = '';
    const pipDrawInterval = setInterval(() => {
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
      if (text !== pipDrawnText) {
        pipDrawnText = text;
        drawKeepAliveFrame(cctx, text);
      }
    }, 500);

    function playAudioBinary(from, float32) {
      if (cancelled) return;

      try {
        const player = ensurePlayer(from);
        const ctx = getPlaybackCtx();
        const buffer = ctx.createBuffer(1, float32.length, 48000);
        buffer.getChannelData(0).set(float32);

        audioLevelsRef.current[from] = computeRms(float32);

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
      screenAudioPlayersRef.current[from] = { nick: `screen:${from}`, gain, queue: [], nextStartTime: 0, started: false, drops: 0 }; // TEMP-DIAG: nick for logging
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
            bgAttachTrack(newStream);
            bgLog('mic re-acquired after background');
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

      // 3. If the WebSocket died while hidden, surface the disconnected
      // state so the user can rejoin (onclose may have already done it).
      if (ws.readyState === WebSocket.CLOSED && !cancelled) {
        setConnectionState('disconnected');
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        acquireWakeLock();
        recoverAfterBackground();
        // Returning to the app: drop the PiP window (exit needs no gesture).
        if (document.pictureInPictureElement) {
          try { document.exitPictureInPicture(); } catch { /* ignore */ }
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('voxroom-enter-pip', enterKeepAlivePiP);
    acquireWakeLock();

    // ---- Cleanup ----
    return () => {
      cancelled = true;

      // Clear speaking timeouts
      Object.values(speakingTimeoutRef.current).forEach((t) =>
        clearTimeout(t),
      );
      speakingTimeoutRef.current = {};

      // Stop ping interval
      if (pingInterval) clearInterval(pingInterval);

      // TEMP-DIAG cleanup
      if (bgDiagInterval) clearInterval(bgDiagInterval);
      if (bgDiv) bgDiv.remove();

      // TEMP-DIAG cleanup
      if (diagLagInterval) clearInterval(diagLagInterval);
      if (diagStateInterval) clearInterval(diagStateInterval);
      if (pumpInterval) clearInterval(pumpInterval);
      if (pipDrawInterval) clearInterval(pipDrawInterval);
      if (longTaskObserver) longTaskObserver.disconnect();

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

      // Close WebSocket
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close();
      }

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

  const leaveRoom = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
    }
  }, []);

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
    getUserVolume,
    setScreenAudioVolume,
    audioLevels,
    localMicLevel,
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
