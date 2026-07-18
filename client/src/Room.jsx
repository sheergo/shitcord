import { useCallback, useState, useRef, useMemo } from 'react';
import useRoom from './hooks/useRoom';
import UserGrid from './components/UserGrid';
import ScreenView from './components/ScreenView';
import StreamPane from './components/StreamPane';
import BottomBar from './components/BottomBar';
import StatsPanel from './StatsPanel';

/* Discord-like soft colors — stable per-nickname via hash */
const USER_COLORS = [
  '#5865F2', '#57F287', '#FEE75C', '#EB459E', '#ED4245', '#FAA61A',
  '#45C9F0', '#9B59B6', '#1ABC9C', '#E67E22', '#3498DB', '#2ECC71',
];
function getColor(nickname) {
  let hash = 0;
  for (let i = 0; i < (nickname || '').length; i++) hash = nickname.charCodeAt(i) + ((hash << 5) - hash);
  return USER_COLORS[Math.abs(hash) % USER_COLORS.length];
}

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
    isUserMuted,
    setScreenAudioVolume,
    audioLevels,
    localMicLevel,
    voiceStats,
    screenStats,
    screenCodec,
    setScreenVideoHandler,
    setScreenAudioEnabled,
  } = useRoom(token);

  const [viewingShare, setViewingShare] = useState(null);
  const [screenVol, setScreenVol] = useState(100);

  // Gate screen audio: only play when viewing the stream
  const handleViewShare = useCallback((nickname) => {
    setViewingShare(nickname);
    setScreenAudioEnabled(true);
  }, [setScreenAudioEnabled]);

  const handleCloseStream = useCallback(() => {
    setViewingShare(null);
    setScreenAudioEnabled(false);
  }, [setScreenAudioEnabled]);

  // Merge audioLevels, isMuted, isDeafened, and color into participant objects.
  // Server sends `muted`; UserBadge expects `isMuted`. Local mute state is
  // separate because server doesn't echo user-muted back to the sender.
  const participantsMerged = useMemo(() =>
    participants.map((p) => ({
      ...p,
      color: getColor(p.nickname),
      audioLevel: audioLevels[p.nickname] ?? 0,
      // isMuted: local=local mic state, remote=server mute OR user manually muted them
      isMuted: p.isLocal ? isMuted : (p.muted || isUserMuted(p.nickname)),
      isDeafened: p.isLocal ? isDeafened : false,
    })),
  [participants, audioLevels, isMuted, isDeafened]);

  // Register StreamPane canvas for H.264 frame rendering
  const handleStreamPaneRef = useCallback((node) => {
    if (node && node.canvas) {
      const canvas = node.canvas;
      const ctx = canvas.getContext('2d');
      setScreenVideoHandler({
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
      });
    }
  }, [setScreenVideoHandler]);

  // Screen share: only show when user clicked to view
  const hasScreenShare = !!(viewingShare && screenTrack && (screenTrack.dataUrl || screenCodec === 'h264'));

  // Auto-open when a new screen share starts
  const prevFrom = useRef(null);
  const currentFrom = screenTrack?.from || null;
  if (currentFrom && currentFrom !== prevFrom.current) {
    prevFrom.current = currentFrom;
    if (!viewingShare) {
      setTimeout(() => handleViewShare(currentFrom), 0);
    }
  }
  if (!currentFrom && prevFrom.current) {
    prevFrom.current = null;
    if (viewingShare) handleCloseStream();
  }

  const handleClickShare = useCallback((participant) => {
    if (participant.isSharing) handleViewShare(participant.nickname);
  }, [handleViewShare]);

  const handleShareScreen = useCallback(() => {
    isSharingScreen ? stopScreenShare() : startScreenShare();
  }, [isSharingScreen, startScreenShare, stopScreenShare]);

  const handleLeave = useCallback(() => { leaveRoom(); onLeave(); }, [leaveRoom, onLeave]);

  const handleToggleMute = useCallback((participant) => {
    if (participant.isLocal) toggleMute();
    else toggleUserMute(participant.nickname);
  }, [toggleMute, toggleUserMute]);

  const handleVolumeChange = useCallback((gain) => setRemoteVolume(gain), [setRemoteVolume]);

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
          <button onClick={handleLeave} className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 rounded-lg">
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
        {hasScreenShare && (
          <button onClick={handleCloseStream} className="px-3 py-1 text-sm bg-gray-800 hover:bg-gray-700 rounded-lg transition-colors">
            ✕ Close stream
          </button>
        )}
      </div>

      {hasScreenShare ? (
        <ScreenView
          participants={participantsMerged}
          onToggleMute={handleToggleMute}
          onToggleDeafen={toggleDeafen}
          onToggleShare={handleClickShare}
          screenAudioVolume={screenVol}
          onScreenAudioVolumeChange={(v) => { setScreenVol(v); setScreenAudioVolume(v / 100); }}
        >
          <StreamPane ref={handleStreamPaneRef} />
        </ScreenView>
      ) : (
        <UserGrid
          participants={participantsMerged}
          onToggleMute={handleToggleMute}
          onToggleDeafen={toggleDeafen}
          onClickShare={handleClickShare}
        />
      )}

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

      <div className="fixed bottom-1 left-2 z-50 pointer-events-none">
        <span className="text-[10px] text-gray-700 select-none">{__APP_VERSION__}</span>
      </div>

      <StatsPanel
        voiceStats={voiceStats}
        screenStats={screenStats}
        visible={showStats}
        onToggle={() => setShowStats((v) => !v)}
      />
    </div>
  );
}
