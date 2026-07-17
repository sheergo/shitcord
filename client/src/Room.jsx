import { useCallback, useState } from 'react';
import useRoom from './hooks/useRoom';
import ParticipantList from './ParticipantList';
import Controls from './Controls';
import ScreenShareViewer from './ScreenShareViewer';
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
  } = useRoom(token);

  const handleShareScreen = useCallback(() => {
    if (isSharingScreen) {
      stopScreenShare();
    } else {
      startScreenShare();
    }
  }, [isSharingScreen, startScreenShare, stopScreenShare]);

  const [showStats, setShowStats] = useState(false);

  const handleLeave = useCallback(() => {
    leaveRoom();
    onLeave();
  }, [leaveRoom, onLeave]);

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

      {/* Main area: screen share + sidebar */}
      <div className="flex-1 flex overflow-hidden">
        {/* Screen share area */}
        <ScreenShareViewer screenTrack={screenTrack} onVolumeChange={setScreenAudioVolume} />

        {/* Sidebar */}
        <div className="w-56 p-3 border-l border-gray-800 overflow-y-auto flex-shrink-0">
          <ParticipantList
            participants={participants}
            audioLevels={audioLevels}
            onSetUserVolume={setUserVolume}
            onToggleUserMute={toggleUserMute}
            isUserMuted={isUserMuted}
          />
        </div>
      </div>

      {/* Controls bar */}
      <Controls
        isMuted={isMuted}
        onToggleMute={toggleMute}
        isDeafened={isDeafened}
        onToggleDeafen={toggleDeafen}
        onShareScreen={handleShareScreen}
        isSharing={isSharingScreen}
        onLeave={handleLeave}
        onVolumeChange={setRemoteVolume}
        micLevel={localMicLevel}
      />

      {/* Version indicator — bottom-left */}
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
