import { useState, useEffect, useRef, useCallback } from 'react';

export default function useRoom(token) {
  const [participants, setParticipants] = useState([]);
  const [isMuted, setIsMuted] = useState(false);
  const [connectionState, setConnectionState] = useState('connecting');
  const [connectionError, setConnectionError] = useState(null);
  const [screenTrack, setScreenTrack] = useState(null);
  const [isSharingScreen, setIsSharingScreen] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const latencyRef = useRef(null);

  const wsRef = useRef(null);
  const nicknameRef = useRef(null);
  const isMutedRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const participantsRef = useRef([]);
  const audioContextRef = useRef(null);
  const localStreamRef = useRef(null);
  const processorRef = useRef(null);
  const screenIntervalRef = useRef(null);
  const screenVideoRef = useRef(null);
  const screenCanvasRef = useRef(null);
  const screenStreamRef = useRef(null);
  const speakingTimeoutRef = useRef({});
  const audioPlayersRef = useRef({});

  useEffect(() => {
    let cancelled = false;

    // Determine WebSocket URL matching nginx /ws proxy path
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsUrl = `${protocol}://${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join', token }));
    };

    ws.onmessage = (event) => {
      if (cancelled) return;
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
          setParticipants([...list]);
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
          break;
        }

        case 'user-left': {
          const list = participantsRef.current.filter(
            (p) => p.nickname !== msg.nickname,
          );
          participantsRef.current = list;
          setParticipants([...list]);

          // Clean up audio player for this participant
          if (audioPlayersRef.current[msg.nickname]) {
            try {
              audioPlayersRef.current[msg.nickname].ctx.close();
            } catch {
              // ignore
            }
            delete audioPlayersRef.current[msg.nickname];
          }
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

        case 'audio': {
          playAudio(msg.from, msg.data);
          break;
        }

        case 'screen': {
          setScreenTrack({
            dataUrl: `data:image/jpeg;base64,${msg.data}`,
            from: msg.from,
          });
          break;
        }

        case 'screen-started': {
          setScreenTrack({ dataUrl: null, from: msg.nickname });
          break;
        }

        case 'screen-stopped': {
          setScreenTrack(null);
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

    ws.onclose = () => {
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
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            noiseSuppression: true,
            echoCancellation: true,
          },
        });
        if (cancelled) return;
        localStreamRef.current = stream;

        const audioCtx = new AudioContext();
        audioContextRef.current = audioCtx;

        const source = audioCtx.createMediaStreamSource(stream);
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;

        // Build audio graph: source -> processor -> (silent gain) -> destination
        // and source -> analyser (parallel)
        const silentGain = audioCtx.createGain();
        silentGain.gain.value = 0;

        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(audioCtx.destination);
        source.connect(analyser);

        processor.onaudioprocess = (event) => {
          if (cancelled) return;
          if (isMutedRef.current) return;

          const input = event.inputBuffer.getChannelData(0);
          const int16 = new Int16Array(input.length);
          for (let i = 0; i < input.length; i++) {
            const s = Math.max(-1, Math.min(1, input[i]));
            int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }

          // Convert Int16Array to base64
          const bytes = new Uint8Array(int16.buffer);
          let binary = '';
          for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
          }
          const base64 = btoa(binary);

          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'audio', data: base64 }));
          }
        };

        // Speaking detection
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

    // ---- Audio playback ----
    function playAudio(from, base64Data) {
      if (cancelled) return;

      if (!audioPlayersRef.current[from]) {
        try {
          const ctx = new AudioContext();
          const gain = ctx.createGain();
          gain.connect(ctx.destination);
          audioPlayersRef.current[from] = {
            ctx,
            gain,
            queue: [],
            isPlaying: false,
          };
        } catch {
          return;
        }
      }

      const player = audioPlayersRef.current[from];

      try {
        const binary = atob(base64Data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const int16 = new Int16Array(bytes.buffer);

        const float32 = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
          float32[i] =
            int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff);
        }

        const sampleRate = player.ctx.sampleRate;
        const buffer = player.ctx.createBuffer(1, float32.length, sampleRate);
        buffer.getChannelData(0).set(float32);

        player.queue.push(buffer);
        if (!player.isPlaying) {
          playNextChunk(player);
        }
      } catch {
        // Silently fail decode errors
      }
    }

    function playNextChunk(player) {
      if (player.queue.length === 0) {
        player.isPlaying = false;
        return;
      }
      player.isPlaying = true;
      const buffer = player.queue.shift();
      const source = player.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(player.gain);
      source.onended = () => playNextChunk(player);
      source.start();
    }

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

      // Stop speaking interval
      if (speakingInterval) clearInterval(speakingInterval);

      // Close remote audio players
      Object.values(audioPlayersRef.current).forEach((p) => {
        try {
          p.ctx.close();
        } catch {
          // ignore
        }
      });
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

      // Stop screen share
      if (screenIntervalRef.current) {
        clearInterval(screenIntervalRef.current);
        screenIntervalRef.current = null;
      }
      if (screenVideoRef.current) {
        screenVideoRef.current.pause();
        screenVideoRef.current.srcObject = null;
        screenVideoRef.current = null;
      }
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }

      // Close WebSocket
      if (
        ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        ws.close();
      }
    };
  }, [token]);

  // ---- Controls ----

  const toggleMute = useCallback(() => {
    const newMuted = !isMutedRef.current;
    isMutedRef.current = newMuted;
    setIsMuted(newMuted);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'mute' }));
    }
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
        audio: false,
      });
      screenStreamRef.current = stream;

      // Create video element to display captured frames
      const video = document.createElement('video');
      video.srcObject = stream;
      await video.play();
      screenVideoRef.current = video;

      // Create canvas for capturing frames
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      screenCanvasRef.current = canvas;
      const ctx = canvas.getContext('2d');

      setIsSharingScreen(true);

      // Send screen-started to relay
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'screen-start' }));
      }

      // Capture frames every 200ms
      screenIntervalRef.current = setInterval(() => {
        if (!screenVideoRef.current || !screenCanvasRef.current) return;
        ctx.drawImage(screenVideoRef.current, 0, 0, 1280, 720);
        canvas.toBlob(
          (blob) => {
            if (!blob) return;
            const reader = new FileReader();
            reader.onloadend = () => {
              const base64 = reader.result.split(',')[1];
              if (
                wsRef.current &&
                wsRef.current.readyState === WebSocket.OPEN
              ) {
                wsRef.current.send(
                  JSON.stringify({ type: 'screen', data: base64 }),
                );
              }
            };
            reader.readAsDataURL(blob);
          },
          'image/jpeg',
          0.4,
        );
      }, 200);

      // Stop sharing when user clicks browser's "Stop sharing" button
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        stopScreenShare();
      });
    } catch (err) {
      if (err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        console.error('Screen share failed:', err);
      }
    }
  }, []);

  const stopScreenShare = useCallback(() => {
    if (screenIntervalRef.current) {
      clearInterval(screenIntervalRef.current);
      screenIntervalRef.current = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.pause();
      screenVideoRef.current.srcObject = null;
      screenVideoRef.current = null;
    }
    if (screenCanvasRef.current) {
      screenCanvasRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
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
  };
}
