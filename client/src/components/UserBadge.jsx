import { useState, useEffect, useRef, useCallback } from 'react';

function toLevel(level) {
  return Math.min(100, Math.round((level || 0) * 2000));
}

/* ── SVG Icons ── */
const MicOnIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M19 10v2a7 7 0 01-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" strokeLinecap="round" />
    <line x1="8" y1="23" x2="16" y2="23" strokeLinecap="round" />
  </svg>
);

const MicOffIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 1a3 3 0 00-3 3v3m0 5v-1a3 3 0 016 0v1" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M19 10v2a7 7 0 01-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" strokeLinecap="round" />
    <line x1="8" y1="23" x2="16" y2="23" strokeLinecap="round" />
    <line x1="1" y1="1" x2="23" y2="23" strokeLinecap="round" strokeWidth={2} />
  </svg>
);

const HeadphonesIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0118 0v6" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M21 19a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h3zM3 19a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3z" />
  </svg>
);

const HeadphonesOffIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0118 0v6" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M21 19a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h3zM3 19a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3z" />
    <line x1="2" y1="2" x2="22" y2="22" strokeLinecap="round" strokeWidth={2} />
  </svg>
);

const ShareIcon = () => (
  <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
  </svg>
);

export default function UserBadge({ participant, variant = 'circle', onToggleMute, onToggleDeafen, onSetUserVolume, onToggleUserMute, isUserMuted, getUserVolume, onClickShare }) {
  const p = participant;
  const color = p.color || '#5865F2';
  const lvl = toLevel(p.audioLevel);
  const isMutedOrDeaf = p.isMuted || p.isDeafened;

  // ── Right-click context menu (per-user voice volume + mute) ──
  const [contextMenu, setContextMenu] = useState(null);
  const [ctxVolSlider, setCtxVolSlider] = useState(100);
  const menuRef = useRef(null);

  const handleContextMenu = useCallback((e) => {
    if (p.isLocal) return;
    e.preventDefault();
    e.stopPropagation();
    const currentVol = getUserVolume ? getUserVolume(p.nickname) : 100;
    setCtxVolSlider(currentVol);
    setContextMenu({ x: e.clientX, y: e.clientY });
  }, [p.isLocal, p.nickname, getUserVolume]);

  // Close context menu on outside click or Escape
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

  // State-based background:
  // - Speaking: user's color at 35% opacity
  // - Muted/deafened: red tint
  // - Idle: user's color at 15% opacity
  const bgAlpha = p.isSpeaking ? '35' : '40';
  const bgColor = isMutedOrDeaf
    ? 'rgba(239,68,68,0.40)'
    : `${color}${bgAlpha}`;

  const isCircle = variant === 'circle';
  const sizeClass = isCircle
    ? 'w-[28vw] min-w-[130px] max-w-[220px] h-[28vw] min-h-[130px] max-h-[220px]'
    : 'w-full h-14';
  const shapeClass = isCircle ? 'rounded-full' : 'rounded-xl';

  // Ring: speaking glow or sharing highlight
  const ringStyle = p.isSpeaking
    ? { boxShadow: `0 0 0 4px ${color}, 0 0 24px ${color}66` }
    : p.isSharing
    ? { boxShadow: '0 0 0 4px #22c55e, 0 0 16px #22c55e44' }
    : {};

  // Audio level arc — full bottom contour, state-based color + opacity.
  // Speaking (audio detected): green glow, full arc
  // Muted/deafened: red, solid, full arc
  // Idle (no audio): barely visible
  const hasAudio = lvl > 0;
  const arcColor = isMutedOrDeaf ? '#ef4444'
    : (hasAudio || p.isSpeaking) ? '#22c55e'
    : 'rgba(255,255,255,0.10)';
  const arcOpacity = isMutedOrDeaf ? 1
    : hasAudio ? Math.min(1, 0.3 + (lvl / 100) * 0.7)  // 0.3-1.0 based on level
    : 0.25;
  // Full semicircle arc (no sweep — always spans bottom 180°)
  const arcD = 'M 6 50 A 44 44 0 0 1 94 50';

  const showOverlay = isCircle && isMutedOrDeaf;

  // ── Squircle variant ──
  if (!isCircle) {
    return (
      <div
        className={`relative flex items-center gap-2 px-3 ${sizeClass} ${shapeClass} transition-all duration-200 cursor-pointer`}
        style={{ backgroundColor: bgColor, ...ringStyle }}
        onClick={() => { if (p.isSharing && onClickShare) onClickShare(p); }}
      >
        <span className="truncate flex-1 text-xs font-semibold">{p.nickname || '?'}{p.isLocal ? ' (you)' : ''}</span>
        {p.audioLevel !== undefined && (
          <div className="w-10 h-1 bg-black/30 rounded-full overflow-hidden flex-shrink-0">
            <div className="h-full rounded-full transition-all duration-150" style={{ width: `${lvl}%`, backgroundColor: arcColor }} />
          </div>
        )}
        <div className="flex gap-0.5 flex-shrink-0">
          <button onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
            className={`p-1 rounded-full transition-colors ${isMutedOrDeaf ? 'bg-red-500/40 text-red-400' : 'text-white/50 hover:text-white/80'}`}
            title={p.isMuted ? 'Unmute' : 'Mute'}>
            {isMutedOrDeaf ? <MicOffIcon /> : <MicOnIcon />}
          </button>
          {p.isLocal && (
            <button onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
              className={`p-1 rounded-full transition-colors ${p.isDeafened ? 'bg-red-500/40 text-red-400' : 'text-white/50 hover:text-white/80'}`}
              title={p.isDeafened ? 'Undeafen' : 'Deafen'}>
              {p.isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
            </button>
          )}
          {p.isSharing && (
            <span className="p-1 rounded-full bg-green-500 text-white shadow-lg" title={`${p.nickname} is sharing`}>
              <ShareIcon />
            </span>
          )}
        </div>
      </div>
    );
  }

  // ── Circle variant ──
  return (
    <>
    <div
      className={`relative flex flex-col items-center justify-center ${sizeClass} ${shapeClass} transition-all duration-300 ${p.isSharing ? 'cursor-pointer hover:scale-105' : ''}`}
      style={{ backgroundColor: bgColor, ...ringStyle }}
      onClick={() => { if (p.isSharing && onClickShare) onClickShare(p); }}
      onContextMenu={handleContextMenu}
    >
      {/* Mute/deafen overlay icon — center of circle */}
      {showOverlay && (
        <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none text-white/80">
          {p.isDeafened ? <HeadphonesOffIcon /> : <MicOffIcon />}
        </div>
      )}

      {/* Nickname */}
      <span className={`truncate px-3 max-w-full z-10 text-base font-bold ${showOverlay ? 'opacity-30' : ''}`}>
        {p.nickname || 'Unknown'}
      </span>
      {p.isLocal && <span className={`text-[10px] text-white/50 z-10 ${showOverlay ? 'opacity-30' : ''}`}>(you)</span>}

      {/* Screen sharing hover overlay */}
      {p.isSharing && (
        <div className="absolute inset-0 flex flex-col items-center justify-center z-20 rounded-full bg-black/50 opacity-0 hover:opacity-100 transition-opacity">
          <ShareIcon />
          <span className="text-xs mt-1 text-green-400 font-semibold">View Stream</span>
        </div>
      )}

      {/* Audio level arc — bottom contour, state-based color */}
      <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100">
        <path
          d={arcD}
          fill="none" stroke={arcColor} strokeWidth="3" strokeLinecap="round"
          className="transition-all duration-300"
          style={{ opacity: arcOpacity }}
        />
      </svg>

      {/* Bottom controls */}
      <div className="absolute bottom-1.5 flex gap-1.5 z-10">
        <button
          onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
          className={`p-1.5 rounded-full transition-all ${
            isMutedOrDeaf
              ? 'bg-red-500 text-white shadow-lg'
              : 'bg-white/10 text-white/60 hover:text-white hover:bg-white/20'
          }`}
          title={p.isMuted ? (p.isLocal ? 'Unmute yourself' : `Unmute ${p.nickname}`) : (p.isLocal ? 'Mute yourself' : `Mute ${p.nickname}`)}
        >
          {isMutedOrDeaf ? <MicOffIcon /> : <MicOnIcon />}
        </button>

        {p.isLocal && (
          <button
            onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
            className={`p-1.5 rounded-full transition-all ${
              p.isDeafened
                ? 'bg-red-500 text-white shadow-lg'
                : 'bg-white/10 text-white/60 hover:text-white hover:bg-white/20'
            }`}
            title={p.isDeafened ? 'Undeafen' : 'Deafen'}
          >
            {p.isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
          </button>
        )}

        {p.isSharing && (
          <span className="p-1.5 rounded-full bg-green-500 text-white shadow-lg" title={`${p.nickname} is sharing`}>
            <ShareIcon />
          </span>
        )}
      </div>

      {/* Connection quality dot */}
      {p.connectionQuality && p.connectionQuality !== 'excellent' && (
        <div className={`absolute top-2 right-2 w-2.5 h-2.5 rounded-full z-10 ${
          p.connectionQuality === 'good' ? 'bg-yellow-400' : 'bg-red-500'
        }`} title={p.connectionQuality} />
      )}
    </div>

    {/* Right-click context menu — per-user voice volume */}
    {contextMenu && (
      <div
        ref={menuRef}
        className="fixed z-50 bg-gray-800 border border-gray-600 rounded-lg shadow-xl py-2 px-3 min-w-[180px]"
        style={{ left: Math.min(contextMenu.x, window.innerWidth - 200), top: Math.min(contextMenu.y, window.innerHeight - 180) }}
      >
        <p className="text-sm font-semibold text-gray-200 mb-2 truncate">
          {p.nickname}
        </p>

        {onToggleUserMute && (
          <button
            onClick={() => { onToggleUserMute(p.nickname); }}
            className={`w-full text-left text-sm px-2 py-1 rounded hover:bg-gray-700 transition-colors mb-2 ${
              isUserMuted && isUserMuted(p.nickname) ? 'text-red-400' : 'text-gray-300'
            }`}
          >
            {isUserMuted && isUserMuted(p.nickname) ? '🔇' : '🔊'} {' '}
            {isUserMuted && isUserMuted(p.nickname) ? 'Unmute Voice' : 'Mute Voice'}
          </button>
        )}

        {onSetUserVolume && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-400">🔊</span>
            <input
              type="range"
              min="0"
              max="200"
              value={ctxVolSlider}
              onChange={(e) => {
                const v = Number(e.target.value);
                setCtxVolSlider(v);
                onSetUserVolume(p.nickname, v / 100);
              }}
              className="flex-1 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
            <span className="text-xs text-gray-400 w-8 text-right">
              {ctxVolSlider}%
            </span>
          </div>
        )}
      </div>
    )}
  </>
  );
}
