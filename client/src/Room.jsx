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
