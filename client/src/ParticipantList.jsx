import { useState, useEffect, useRef, useCallback } from 'react';

export default function ParticipantList({ participants, audioLevels, onSetUserVolume, onToggleUserMute, isUserMuted, getUserVolume }) {
  const [contextMenu, setContextMenu] = useState(null); // { x, y, nickname } or null
  const [userVolumes, setUserVolumes] = useState({}); // local slider state
  const menuRef = useRef(null);

  const handleContextMenu = useCallback((e, p) => {
    if (p.isLocal) return;
    e.preventDefault();
    const currentVol = getUserVolume ? getUserVolume(p.nickname) : 100;
    setUserVolumes((prev) => ({ ...prev, [p.nickname]: currentVol }));
    setContextMenu({ x: e.clientX, y: e.clientY, nickname: p.nickname });
  }, [getUserVolume]);

  // Close on click outside
  useEffect(() => {
    if (!contextMenu) return;
    function close(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setContextMenu(null);
      }
    }
    function onKey(e) {
      if (e.key === 'Escape') setContextMenu(null);
    }
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  if (participants.length === 0) {
    return (
      <div className="text-gray-500 text-sm text-center py-4">
        No one here yet
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
        Connected &middot; {participants.length}
      </h3>
      {participants.map((p) => {
          const speaking = p.isSpeaking;
          const sharing = p.isSharing;
          let ringClass = 'bg-gray-800/50';
          let icon = '🎤';
          if (speaking && sharing) {
            ringClass = 'bg-gray-800/50 ring-2';
            ringClass += ' ring-green-500/60'; // green dominant
            ringClass += ' shadow-[0_0_8px_rgba(34,197,94,0.3),0_0_8px_rgba(249,115,22,0.3)]';
            icon = '\u{1F7E2}\u{1F7E0}'; // green + orange dots
          } else if (speaking) {
            ringClass = 'bg-green-950/50 ring-1 ring-green-500/50';
            icon = '\u{1F7E2}'; // green
          } else if (sharing) {
            ringClass = 'bg-orange-950/50 ring-1 ring-orange-500/50';
            icon = '\u{1F7E0}'; // orange
          }
          if (p.isMuted) icon = '\u{1F507}'; // muted

          return (
            <div
          key={p.nickname}
          onContextMenu={(e) => handleContextMenu(e, p)}
          className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors cursor-default ${ringClass} ${!p.isLocal ? 'hover:bg-gray-700/50' : ''}`}
        >
          <span className="text-lg">{icon}</span>
          <span className="flex-1 truncate">
            {p.nickname || 'Unknown'}
            {p.isLocal ? ' (you)' : ''}
            {/* Audio level meter bar */}
            {audioLevels && audioLevels[p.nickname] !== undefined && (
              <span
                className="block mt-1 h-1 rounded-full transition-all duration-150"
                style={{
                  width: `${Math.min(100, (audioLevels[p.nickname] || 0) * 2000)}%`,
                  backgroundColor: (() => {
                    const pct = Math.min(100, (audioLevels[p.nickname] || 0) * 2000);
                    if (pct < 20) return '#22c55e';
                    if (pct < 60) return '#eab308';
                    return '#ef4444';
                  })(),
                }}
              />
            )}
          </span>
          {p.latency != null && (
            <span className={`text-xs ml-1 ${p.latency < 100 ? 'text-green-400' : p.latency < 250 ? 'text-yellow-400' : 'text-red-400'}`}>
              {p.latency}ms
            </span>
          )}
          {p.isMuted && (
            <span className="text-xs text-gray-500">muted</span>
          )}
        </div>
          );
        })}

      {/* Context menu */}
      {contextMenu && (
        <div
          ref={menuRef}
          className="fixed z-50 bg-gray-800 border border-gray-600 rounded-lg shadow-xl py-2 px-3 min-w-[180px]"
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 200), top: Math.min(contextMenu.y, window.innerHeight - 180) }}
        >
          <p className="text-sm font-semibold text-gray-200 mb-2 truncate">
            {contextMenu.nickname}
          </p>

          <button
            onClick={() => {
              onToggleUserMute(contextMenu.nickname);
            }}
            className={`w-full text-left text-sm px-2 py-1 rounded hover:bg-gray-700 transition-colors mb-2 ${
              isUserMuted(contextMenu.nickname) ? 'text-red-400' : 'text-gray-300'
            }`}
          >
            {isUserMuted(contextMenu.nickname) ? '🔇' : '🔊'} {' '}
            {isUserMuted(contextMenu.nickname) ? 'Unmute' : 'Mute'}
          </button>

          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-400">{'🔊'}</span>
            <input
              type="range"
              min="0"
              max="200"
              value={userVolumes[contextMenu.nickname] ?? 100}
              onChange={(e) => {
                const v = Number(e.target.value);
                setUserVolumes((prev) => ({ ...prev, [contextMenu.nickname]: v }));
                onSetUserVolume(contextMenu.nickname, v / 100);
              }}
              className="flex-1 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
            <span className="text-xs text-gray-400 w-8 text-right">
              {userVolumes[contextMenu.nickname] ?? 100}%
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
