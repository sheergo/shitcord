import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Room,
  RoomEvent,
  ConnectionState,
  Track,
} from 'livekit-client';

/**
 * Decode a base64url-encoded string in the browser.
 * Buffer.from is not available in Vite browser bundles, so we use atob.
 */
function decodeBase64Url(str) {
  try {
    // Convert base64url to standard base64
    const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64);
    // Handle UTF-8 multi-byte characters
    return new TextDecoder().decode(
      Uint8Array.from(binary, (c) => c.charCodeAt(0))
    );
  } catch {
    // If decoding fails, return the raw identity as fallback
    return str;
  }
}

export default function useRoom(token) {
  const [participants, setParticipants] = useState([]);
  const [isMuted, setIsMuted] = useState(false);
  const [connectionState, setConnectionState] = useState('connecting');
  const [connectionError, setConnectionError] = useState(null);
  const roomRef = useRef(null);
  const audioTrackRef = useRef(null);
  const [screenTrack, setScreenTrack] = useState(null);
  const [isSharingScreen, setIsSharingScreen] = useState(false);
  const screenTrackRef = useRef(null);
  const screenStreamRef = useRef(null);
  const prevScreenTrackRef = useRef(null);

  // Build participant list from room state
  const buildParticipants = useCallback((room) => {
    const list = [];

    // Local participant
    const local = room.localParticipant;
    const localAudioPub = local.getTrackPublication('microphone');
    list.push({
      identity: local.identity
        ? decodeBase64Url(local.identity)
        : 'You',
      isSpeaking: local.isSpeaking,
      isMuted: localAudioPub ? localAudioPub.isMuted : false,
      isLocal: true,
    });

    // Remote participants
    room.remoteParticipants.forEach((participant) => {
      const audioPub = participant.getTrackPublication('microphone');
      list.push({
        identity: participant.identity
          ? decodeBase64Url(participant.identity)
          : 'Unknown',
        isSpeaking: participant.isSpeaking,
        isMuted: audioPub ? audioPub.isMuted : true,
        isLocal: false,
      });
    });

    setParticipants(list);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const room = new Room({
      adaptiveStream: true,
      dynacast: false,
    });
    roomRef.current = room;

    async function connect() {
      try {
        setConnectionState('connecting');

        // Connect via WebSocket transport through nginx proxy
        const wsUrl = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`;
        await room.connect(wsUrl, token);

        if (cancelled) return;

        // Publish microphone with browser noise suppression
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            noiseSuppression: true,
            echoCancellation: true,
            autoGainControl: true,
            sampleRate: 48000,
            channelCount: 1,
          },
        });

        // Create and publish audio track
        const track = stream.getAudioTracks()[0];
        const publication = await room.localParticipant.publishTrack(track, {
          name: 'microphone',
        });
        audioTrackRef.current = publication;

        if (cancelled) return;
        setConnectionState('connected');
        buildParticipants(room);
      } catch (err) {
        if (!cancelled) {
          setConnectionState('error');
          setConnectionError(err.message || 'Connection failed');
        }
      }
    }

    connect();

    // Event listeners
    const onStateChange = () => buildParticipants(room);
    const onDisconnected = () => {
      if (!cancelled) setConnectionState('disconnected');
    };

    // Subscribe to remote screen tracks (single active stream — last one wins)
    const handleTrackSubscribed = (track, publication, _participant) => {
      if (track.kind === 'video' && publication.source === Track.Source.ScreenShare) {
        // Unsubscribe from any previous screen track first (single-stream model)
        if (prevScreenTrackRef.current && prevScreenTrackRef.current !== track) {
          room.localParticipant.unsubscribe(prevScreenTrackRef.current);
        }
        prevScreenTrackRef.current = track;
        setScreenTrack(track);
      }
    };
    const handleTrackUnsubscribed = (track, publication) => {
      if (track.kind === 'video' && publication.source === Track.Source.ScreenShare) {
        if (prevScreenTrackRef.current === track) {
          prevScreenTrackRef.current = null;
        }
        setScreenTrack(null);
      }
    };

    room
      .on(RoomEvent.ParticipantConnected, onStateChange)
      .on(RoomEvent.ParticipantDisconnected, onStateChange)
      .on(RoomEvent.TrackPublished, onStateChange)
      .on(RoomEvent.TrackUnpublished, onStateChange)
      .on(RoomEvent.TrackMuted, onStateChange)
      .on(RoomEvent.TrackUnmuted, onStateChange)
      .on(RoomEvent.LocalTrackPublished, onStateChange)
      .on(RoomEvent.ActiveSpeakersChanged, onStateChange)
      .on(RoomEvent.TrackSubscribed, handleTrackSubscribed)
      .on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed)
      .on(RoomEvent.Disconnected, onDisconnected);

    // Poll for speaking indicators (Room.isSpeaking updates frequently)
    const interval = setInterval(() => {
      if (!cancelled && room.state === ConnectionState.Connected) {
        buildParticipants(room);
      }
    }, 500);

    return () => {
      cancelled = true;
      clearInterval(interval);
      room.disconnect(true);
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [token, buildParticipants]);

  const toggleMute = useCallback(() => {
    if (audioTrackRef.current) {
      if (audioTrackRef.current.isMuted) {
        audioTrackRef.current.track.unmute();
        audioTrackRef.current.setMuted(false);
        setIsMuted(false);
      } else {
        audioTrackRef.current.track.mute();
        audioTrackRef.current.setMuted(true);
        setIsMuted(true);
      }
    }
  }, []);

  const leaveRoom = useCallback(() => {
    if (roomRef.current) {
      roomRef.current.disconnect(true);
    }
  }, []);

  const startScreenShare = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      screenStreamRef.current = stream;

      const track = stream.getVideoTracks()[0];

      // Stop sharing when user clicks browser's "Stop sharing" button
      track.addEventListener('ended', () => {
        stopScreenShare();
      });

      const publication = await roomRef.current.localParticipant.publishTrack(
        track,
        { name: 'screen', source: Track.Source.ScreenShare }
      );
      screenTrackRef.current = publication;
      setIsSharingScreen(true);
    } catch (err) {
      // User cancelled the screen picker — not an error
      if (err.name !== 'AbortError') {
        console.error('Screen share failed:', err);
      }
    }
  }, []);

  const stopScreenShare = useCallback(() => {
    if (screenTrackRef.current) {
      const pub = screenTrackRef.current;
      screenTrackRef.current = null; // null before stopping to prevent re-entrant crash from 'ended' event
      pub.track?.stop();
      roomRef.current.localParticipant.unpublishTrack(pub.track);
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    setIsSharingScreen(false);
  }, []);

  return {
    participants,
    isMuted,
    toggleMute,
    connectionState,
    connectionError,
    leaveRoom,
    roomRef,
    screenTrack,
    isSharingScreen,
    startScreenShare,
    stopScreenShare,
  };
}
