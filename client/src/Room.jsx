import { useCallback, useState, useRef, useMemo } from 'react';
import useRoom from './hooks/useRoom';
import UserGrid from './components/UserGrid';
import ScreenView from './components/ScreenView';
import StreamPane from './components/StreamPane';
import BottomBar from './components/BottomBar';
import StatsPanel from './StatsPanel';

const USER_COLORS = [
  '#5865F2', '#57F287', '#FEE75C', '#EB459E', '#ED4245', '#FAA61A',
  '#45C9F0', '#9B59B6', '#1ABC9C', '#E67E22', '#3498DB', '#2ECC71',
];

/** Pick a random unused color from the palette, cycling if all used. */
function pickColor(usedColors) {
  const available = USER_COLORS.filter((c) => !usedColors.has(c));
  if (available.length === 0) {
    // All colors used — pick a random one (collisions allowed beyond 12 users)
    return USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
  }
  return available[Math.floor(Math.random() * available.length)];
}

export default function Room({ token, onLeave }) {
  const {
    participants, isMuted, toggleMute, connectionState, connectionError,
    leaveRoom, screenTrack, isSharingScreen, startScreenShare, stopScreenShare,
    setRemoteVolume, isDeafened, toggleDeafen, setUserVolume, toggleUserMute, isUserMuted,
    getUserVolume, setScreenAudioVolume, audioLevels, localMicLevel, voiceStats, screenStats,
    setScreenVideoHandler, setScreenAudioEnabled,
  } = useRoom(token);

  const [viewingShare, setViewingShare] = useState(null);
  const [screenVol, setScreenVol] = useState(100);

  // Assign each user a unique random color on first join; persist across re-renders
  const colorMapRef = useRef({});

  const participantsMerged = useMemo(() => {
    const usedColors = new Set(Object.values(colorMapRef.current));
    return participants.map((p) => {
      // Assign a new unique color if this user hasn't been seen before
      if (!colorMapRef.current[p.nickname]) {
        colorMapRef.current[p.nickname] = pickColor(usedColors);
        usedColors.add(colorMapRef.current[p.nickname]);
      }
      return {
        ...p,
        color: colorMapRef.current[p.nickname],
        audioLevel: audioLevels[p.nickname] ?? 0,
        isMuted: p.isLocal ? isMuted : (p.muted || isUserMuted(p.nickname)),
        isDeafened: p.isLocal ? isDeafened : false,
      };
    });
  }, [participants, audioLevels, isMuted, isDeafened, isUserMuted]);

  const handleStreamPaneRef = useCallback((node) => {
    if (node?.canvas) {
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
        clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); },
      });
    }
  }, [setScreenVideoHandler]);

  const hasScreenShare = !!(viewingShare && screenTrack);

  const prevHasTrack = useRef(false);
  const hasTrack = !!screenTrack;
  if (!hasTrack && prevHasTrack.current && viewingShare) {
    setTimeout(() => { setViewingShare(null); setScreenAudioEnabled(false); }, 0);
  }
  prevHasTrack.current = hasTrack;

  const handleClickShare = useCallback((p) => {
    if (p.isSharing) { setViewingShare(p.nickname); setScreenAudioEnabled(true); }
  }, [setScreenAudioEnabled]);

  const handleCloseStream = useCallback(() => {
    setViewingShare(null); setScreenAudioEnabled(false);
  }, [setScreenAudioEnabled]);

  const handleShareScreen = useCallback(() => {
    isSharingScreen ? stopScreenShare() : startScreenShare();
  }, [isSharingScreen, startScreenShare, stopScreenShare]);

  const handleLeave = useCallback(() => { leaveRoom(); onLeave(); }, [leaveRoom, onLeave]);
  const handleToggleMute = useCallback((p) => {
    p.isLocal ? toggleMute() : toggleUserMute(p.nickname);
  }, [toggleMute, toggleUserMute]);

  const handleSetUserVolume = useCallback((nickname, vol) => {
    setUserVolume(nickname, vol);
  }, [setUserVolume]);

  const [showStats, setShowStats] = useState(false);

  if (connectionState === 'connecting') {
    return (
      <div className="flex items-center justify-center h-full bg-gray-950">
        <div className="text-center">
          <div className="animate-spin text-4xl mb-4">⏳</div>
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
      <div className="flex items-center justify-between px-4 py-3 bg-gray-900 border-b border-gray-800">
        <div className="flex items-center gap-2">
          <span className="text-green-400 text-lg">🟢</span>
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
          onSetUserVolume={handleSetUserVolume}
          onToggleUserMute={toggleUserMute}
          isUserMuted={isUserMuted}
          getUserVolume={getUserVolume}
          onToggleShare={handleClickShare}
          screenAudioVolume={screenVol}
          onScreenAudioVolumeChange={(v) => { setScreenVol(v); setScreenAudioVolume(v / 100); }}
        >
          <StreamPane ref={handleStreamPaneRef} dataUrl={screenTrack?.dataUrl || null} />
        </ScreenView>
      ) : (
        <UserGrid
          participants={participantsMerged}
          onToggleMute={handleToggleMute}
          onToggleDeafen={toggleDeafen}
          onSetUserVolume={handleSetUserVolume}
          onToggleUserMute={toggleUserMute}
          isUserMuted={isUserMuted}
          getUserVolume={getUserVolume}
          onClickShare={handleClickShare}
        />
      )}

      <BottomBar
        isMuted={isMuted} isDeafened={isDeafened} isSharing={isSharingScreen}
        micLevel={localMicLevel} onToggleMute={toggleMute} onToggleDeafen={toggleDeafen}
        onShareScreen={handleShareScreen} onLeave={handleLeave}
        onVolumeChange={(g) => setRemoteVolume(g)}
      />

      <div className="fixed bottom-1 left-2 z-50 pointer-events-none">
        <span className="text-[10px] text-gray-700 select-none">{__APP_VERSION__}</span>
      </div>

      <StatsPanel voiceStats={voiceStats} screenStats={screenStats}
        visible={showStats} onToggle={() => setShowStats((v) => !v)} />
    </div>
  );
}
