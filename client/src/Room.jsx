import { useCallback, useState, useRef, useMemo } from 'react';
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
    toggleUserMute,
    setScreenAudioVolume,
    audioLevels,
    localMicLevel,
    voiceStats,
    screenStats,
    screenCodec,
    setScreenVideoHandler,
  } = useRoom(token);

  // Which sharing user's stream is being actively viewed (click-to-expand)
  const [viewingShare, setViewingShare] = useState(null);

  // Merge audioLevels into participants for UserBadge display
  const participantsWithLevels = useMemo(() =>
    participants.map((p) => ({
      ...p,
      audioLevel: audioLevels[p.nickname] ?? 0,
    })),
  [participants, audioLevels]);

  // Register StreamPane canvas with useRoom for H.264 frame rendering.
  const handleStreamPaneRef = useCallback((node) => {
    if (node && node.canvas) {
      const canvas = node.canvas;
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
    }
  }, [setScreenVideoHandler]);

  // Only show ScreenView when user explicitly clicked to view a stream
  const hasScreenShare = !!(viewingShare && screenTrack && (screenTrack.dataUrl || screenCodec === 'h264'));

  // Auto-set viewingShare when a new screen share starts, so it expands
  const prevScreenTrack = useRef(null);
  if (screenTrack && screenTrack !== prevScreenTrack.current) {
    prevScreenTrack.current = screenTrack;
    if (!viewingShare && screenTrack.from) {
      // Defer state update via setTimeout to avoid render-phase setState
      setTimeout(() => setViewingShare(screenTrack.from), 0);
    }
  }
  if (!screenTrack && prevScreenTrack.current) {
    prevScreenTrack.current = null;
    if (viewingShare) setViewingShare(null);
  }

  // Called when user clicks a sharing badge
  const handleClickShare = useCallback((participant) => {
    if (participant.isSharing) {
      setViewingShare(participant.nickname);
    }
  }, []);

  // Close stream view, go back to grid
  const handleCloseStream = useCallback(() => {
    setViewingShare(null);
  }, []);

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
        {/* Close stream button when viewing */}
        {hasScreenShare && (
          <button
            onClick={handleCloseStream}
            className="px-3 py-1 text-sm bg-gray-800 hover:bg-gray-700 rounded-lg transition-colors"
          >
            {'✕'} Close stream
          </button>
        )}
      </div>

      {/* Main area */}
      {hasScreenShare ? (
        <ScreenView
          participants={participantsWithLevels}
          onToggleMute={handleToggleMute}
          onToggleDeafen={toggleDeafen}
          onToggleShare={handleClickShare}
          screenAudioVolume={100}
          onScreenAudioVolumeChange={(v) => setScreenAudioVolume(v / 100)}
        >
          <StreamPane ref={handleStreamPaneRef} />
        </ScreenView>
      ) : (
        <UserGrid
          participants={participantsWithLevels}
          onToggleMute={handleToggleMute}
          onToggleDeafen={toggleDeafen}
          onClickShare={handleClickShare}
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
