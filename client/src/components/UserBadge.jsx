import { useState, useEffect, useRef, useCallback } from 'react';

function toLevel(level) {
  return Math.min(100, Math.round((level || 0) * 2000));
}

/** Touch-first devices get the menu as a bottom sheet; pointer devices a popup. */
function isTouchDevice() {
  return typeof window !== 'undefined'
    && window.matchMedia
    && window.matchMedia('(pointer: coarse)').matches;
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

const MoreIcon = () => (
  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="12" cy="5" r="2.2" />
    <circle cx="12" cy="12" r="2.2" />
    <circle cx="12" cy="19" r="2.2" />
  </svg>
);

const btnBase = 'w-11 h-11 flex items-center justify-center border-2 border-line shadow-brut-sm transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2';

export default function UserBadge({ participant, variant = 'circle', onToggleMute, onToggleDeafen, onSetUserVolume, onToggleUserMute, isUserMuted, getUserVolume, onClickShare, onKick }) {
  const p = participant;
  const color = p.color || '#5865F2';
  const lvl = toLevel(p.audioLevel);
  const isMutedOrDeaf = p.isMuted || p.isDeafened;

  // ── Per-user menu (mute + volume) — opened by right-click, the ⋮ button, or long-press ──
  const [contextMenu, setContextMenu] = useState(null); // { x, y, touch } or null
  const [ctxVolSlider, setCtxVolSlider] = useState(100);
  const menuRef = useRef(null);
  const pressTimer = useRef(null);
  const pressOrigin = useRef(null);
  const suppressClickRef = useRef(false);

  const openMenu = useCallback((x, y, touch) => {
    if (p.isLocal) return;
    const currentVol = getUserVolume ? getUserVolume(p.nickname) : 100;
    setCtxVolSlider(currentVol);
    setContextMenu({ x, y, touch });
  }, [p.isLocal, p.nickname, getUserVolume]);

  const handleContextMenu = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu(e.clientX, e.clientY, isTouchDevice());
  }, [openMenu]);

  const handleMoreClick = useCallback((e) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    openMenu(rect.right - 4, rect.bottom + 4, isTouchDevice());
  }, [openMenu]);

  // Long-press (touch/pen) opens the same menu; mouse users right-click instead
  const startPress = useCallback((e) => {
    if (p.isLocal || e.pointerType === 'mouse') return;
    suppressClickRef.current = false;
    const node = e.currentTarget;
    pressOrigin.current = { x: e.clientX, y: e.clientY };
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      // Swallow the click that follows a long-press so the stream doesn't open too
      suppressClickRef.current = true;
      const rect = node.getBoundingClientRect();
      openMenu(rect.left + rect.width / 2, rect.bottom, true);
    }, 500);
  }, [p.isLocal, openMenu]);

  const cancelPress = useCallback(() => {
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  }, []);

  // Cancel the long-press only on real movement — fingers jitter while holding
  const movePress = useCallback((e) => {
    if (!pressTimer.current || !pressOrigin.current) return;
    const dx = e.clientX - pressOrigin.current.x;
    const dy = e.clientY - pressOrigin.current.y;
    if (dx * dx + dy * dy > 100) cancelPress(); // >10px from the press origin
  }, [cancelPress]);

  // Clear any pending long-press timer on unmount
  useEffect(() => () => cancelPress(), [cancelPress]);

  // Close menu on outside press or Escape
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

  // Capture-phase guard: after a long-press opened the menu, eat the click
  // that follows (before it can reach the tile or any of its buttons).
  const swallowClick = useCallback((e) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      e.stopPropagation();
      e.preventDefault();
    }
  }, []);

  const pressProps = {
    onPointerDown: startPress,
    onPointerMove: movePress,
    onPointerUp: cancelPress,
    onPointerCancel: cancelPress,
    onPointerLeave: cancelPress,
    onClickCapture: swallowClick,
  };

  // State-based background:
  // - Speaking: user's color at 35% opacity
  // - Muted/deafened: red tint
  // - Idle: user's color at 40% opacity
  const bgAlpha = p.isSpeaking ? '35' : '40';
  const bgColor = isMutedOrDeaf
    ? 'rgba(239,68,68,0.40)'
    : `${color}${bgAlpha}`;

  // Brutalist border + hard shadow, state-driven:
  // speaking punches orange, sharing is electric blue, muted is red
  const borderColor = isMutedOrDeaf ? '#FF3B30'
    : p.isSpeaking ? '#FF6B35'
    : p.isSharing ? '#2E5BFF'
    : '#05070D';
  const shadowStyle = isMutedOrDeaf
    ? { boxShadow: '6px 6px 0 0 #FF3B30' }
    : p.isSpeaking
    ? { boxShadow: '6px 6px 0 0 #FF6B35' }
    : p.isSharing
    ? { boxShadow: '6px 6px 0 0 #2E5BFF' }
    : { boxShadow: '4px 4px 0 0 #05070D' };

  // Level bar along the bottom edge — state-based color + width.
  // Speaking: orange fill proportional to level
  // Muted/deafened: solid red
  // Idle: barely visible trace
  const hasAudio = lvl > 0;
  const fillStyle = isMutedOrDeaf
    ? { width: '100%', backgroundColor: '#FF3B30' }
    : (hasAudio || p.isSpeaking)
    ? { width: `${Math.max(8, lvl)}%`, backgroundColor: '#FF6B35' }
    : { width: '100%', backgroundColor: 'rgba(244,246,251,0.10)' };

  const isCircle = variant === 'circle';
  const sizeClass = isCircle
    ? 'aspect-square w-full max-w-[260px] md:w-[210px]'
    : 'w-full min-w-[160px] h-14 shrink-0';

  const showOverlay = isCircle && isMutedOrDeaf;

  const menuEl = contextMenu && (
    <>
      {contextMenu.touch && (
        <div className="fixed inset-0 z-40 bg-black/60" onClick={() => setContextMenu(null)} />
      )}
      {/* Desktop popup only: the touch variant is a bottom sheet and takes no
          top clamp. Clamp against the tallest shape this menu takes — an admin
          menu with the Kick row, whose two long labels ("Unmute Voice", "Kick
          from Room") can wrap at the popup's min width: border 4 + py-2 16 +
          header 20 + mb-2 8 + mute 56 + mb-2 8 + volume row 16 + kick 56 +
          mt-2 8 ≈ 192. 240 covers that, the 8px hard shadow, and font-metric
          variance. */}
      <div
        ref={menuRef}
        className={
          contextMenu.touch
            ? 'fixed bottom-0 left-0 right-0 z-50 bg-ink2 border-t-4 border-line shadow-brut px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]'
            : 'fixed z-50 bg-ink2 border-2 border-line shadow-brut py-2 px-3 min-w-[190px]'
        }
        style={contextMenu.touch ? undefined : { left: Math.min(contextMenu.x, window.innerWidth - 210), top: Math.min(contextMenu.y, window.innerHeight - 240) }}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <p className="text-sm font-bold uppercase tracking-wider text-paper truncate">
            {p.nickname}
          </p>
          {contextMenu.touch && (
            <button
              onClick={() => setContextMenu(null)}
              className="shrink-0 w-8 h-8 flex items-center justify-center bg-ink text-paper/70 hover:text-paper border-2 border-line"
              aria-label="Close menu"
            >
              ✕
            </button>
          )}
        </div>

        {onToggleUserMute && (
          <button
            onClick={() => { onToggleUserMute(p.nickname); }}
            className={`w-full text-left text-sm font-bold uppercase tracking-wider border-2 border-transparent hover:border-line hover:bg-ink transition-colors mb-2 ${
              contextMenu.touch ? 'px-2 py-3' : 'px-2 py-1.5'
            } ${
              isUserMuted && isUserMuted(p.nickname) ? 'text-danger' : 'text-paper/80'
            }`}
          >
            {isUserMuted && isUserMuted(p.nickname) ? '🔇' : '🔊'} {' '}
            {isUserMuted && isUserMuted(p.nickname) ? 'Unmute Voice' : 'Mute Voice'}
          </button>
        )}

        {onSetUserVolume && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-paper/50">{'🔊'}</span>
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
              className="flex-1 h-1 bg-ink cursor-pointer accent-blaze"
            />
            <span className="text-xs text-paper/60 w-8 text-right font-mono">
              {ctxVolSlider}%
            </span>
          </div>
        )}

        {/* Admin-only: canKick is decided in Room from the live participant
            list (never self, never another admin); the server re-checks it. */}
        {p.canKick && onKick && (
          <button
            onClick={() => { setContextMenu(null); onKick(p); }}
            className={`w-full text-left text-sm font-bold uppercase tracking-wider border-2 border-transparent hover:border-line hover:bg-ink transition-colors mt-2 text-danger ${
              contextMenu.touch ? 'px-2 py-3' : 'px-2 py-1.5'
            }`}
          >
            ⛔ Kick from Room
          </button>
        )}
      </div>
    </>
  );

  // ── Squircle variant (screen-share sidebar / mobile list) ──
  if (!isCircle) {
    return (
      <>
      <div
        className={`relative flex items-center gap-2 px-3 ${sizeClass} transition-all duration-150 cursor-pointer select-none`}
        style={{ backgroundColor: bgColor, border: `2px solid ${borderColor}`, WebkitTouchCallout: 'none', ...shadowStyle }}
        onClick={() => { if (p.isSharing && onClickShare) onClickShare(p); }}
        onContextMenu={handleContextMenu}
        {...pressProps}
      >
        <span className="truncate flex-1 text-sm font-bold uppercase tracking-wide">{p.nickname || '?'}{p.isLocal ? ' (you)' : ''}</span>
        {p.audioLevel !== undefined && (
          <div className="w-10 h-1.5 bg-ink border border-line flex-shrink-0">
            <div className="h-full transition-all duration-150" style={fillStyle} />
          </div>
        )}
        <div className="flex gap-1 flex-shrink-0">
          <button onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
            className={`p-1.5 w-10 h-10 flex items-center justify-center border-2 border-line shadow-brut-sm transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze ${isMutedOrDeaf ? 'bg-danger text-paper' : 'bg-ink/80 text-paper/60 hover:text-paper'}`}
            title={p.isMuted ? 'Unmute' : 'Mute'}>
            {isMutedOrDeaf ? <MicOffIcon /> : <MicOnIcon />}
          </button>
          {p.isLocal && (
            <button onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
              className={`p-1.5 w-10 h-10 flex items-center justify-center border-2 border-line shadow-brut-sm transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze ${p.isDeafened ? 'bg-danger text-paper' : 'bg-ink/80 text-paper/60 hover:text-paper'}`}
              title={p.isDeafened ? 'Undeafen' : 'Deafen'}>
              {p.isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
            </button>
          )}
          {!p.isLocal && (
            <button onClick={handleMoreClick}
              className="p-1.5 w-10 h-10 flex items-center justify-center border-2 border-line bg-ink/80 text-paper/60 hover:text-paper shadow-brut-sm transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze"
              title={`Options for ${p.nickname}`}
              aria-label={`Options for ${p.nickname}`}>
              <MoreIcon />
            </button>
          )}
          {p.isSharing && (
            <span className="p-1.5 w-10 h-10 flex items-center justify-center bg-electric text-paper border-2 border-line shadow-brut-sm" title={`${p.nickname} is sharing`}>
              <ShareIcon />
            </span>
          )}
        </div>
      </div>
      {menuEl}
      </>
    );
  }

  // ── Circle variant (main grid card) ──
  return (
    <>
    <div
      className={`group relative flex flex-col items-center justify-center ${sizeClass} transition-all duration-150 select-none ${p.isSharing ? 'cursor-pointer' : ''}`}
      style={{ backgroundColor: bgColor, border: `4px solid ${borderColor}`, WebkitTouchCallout: 'none', ...shadowStyle }}
      onClick={() => { if (p.isSharing && onClickShare) onClickShare(p); }}
      onContextMenu={handleContextMenu}
      {...pressProps}
    >
      {/* Mute/deafen overlay icon — center of card */}
      {showOverlay && (
        <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
          <span className="w-12 h-12 border-2 border-line bg-ink/80 flex items-center justify-center text-danger shadow-brut-sm">
            {p.isDeafened ? <HeadphonesOffIcon /> : <MicOffIcon />}
          </span>
        </div>
      )}

      {/* Nickname */}
      <span className={`truncate px-3 max-w-full z-10 text-base sm:text-lg font-bold uppercase tracking-wide ${showOverlay ? 'opacity-30' : ''}`}>
        {p.nickname || 'Unknown'}
      </span>
      {p.isLocal && <span className={`text-[10px] font-bold uppercase tracking-widest text-paper/50 z-10 ${showOverlay ? 'opacity-30' : ''}`}>(you)</span>}

      {/* Screen sharing hover overlay — pointer-events-none so the tile buttons stay clickable */}
      {p.isSharing && (
        <div className="absolute inset-0 flex flex-col items-center justify-center z-20 bg-ink/70 border-4 border-electric opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
          <ShareIcon />
          <span className="font-display text-sm mt-2 text-electric">VIEW STREAM</span>
        </div>
      )}

      {/* Level bar — bottom edge */}
      <div className="absolute bottom-0 left-0 right-0 h-2.5 z-10 pointer-events-none">
        <div className="h-full transition-all duration-150" style={fillStyle} />
      </div>

      {/* Bottom controls */}
      <div className="absolute bottom-3.5 flex gap-2 z-10">
        <button
          onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
          className={`${btnBase} ${isMutedOrDeaf ? 'bg-danger text-paper' : 'bg-ink/80 text-paper/60 hover:text-paper'}`}
          title={p.isMuted ? (p.isLocal ? 'Unmute yourself' : `Unmute ${p.nickname}`) : (p.isLocal ? 'Mute yourself' : `Mute ${p.nickname}`)}
        >
          {isMutedOrDeaf ? <MicOffIcon /> : <MicOnIcon />}
        </button>

        {p.isLocal && (
          <button
            onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
            className={`${btnBase} ${p.isDeafened ? 'bg-danger text-paper' : 'bg-ink/80 text-paper/60 hover:text-paper'}`}
            title={p.isDeafened ? 'Undeafen' : 'Deafen'}
          >
            {p.isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
          </button>
        )}

        {!p.isLocal && (
          <button
            onClick={handleMoreClick}
            className={`${btnBase} bg-ink/80 text-paper/60 hover:text-paper`}
            title={`Options for ${p.nickname}`}
            aria-label={`Options for ${p.nickname}`}
          >
            <MoreIcon />
          </button>
        )}

        {p.isSharing && (
          <span className={`${btnBase} bg-electric text-paper`} title={`${p.nickname} is sharing`}>
            <ShareIcon />
          </span>
        )}
      </div>

      {/* Connection quality dot */}
      {p.connectionQuality && p.connectionQuality !== 'excellent' && (
        <div className={`absolute top-2 right-2 w-3 h-3 z-10 border border-line ${
          p.connectionQuality === 'good' ? 'bg-blaze' : 'bg-danger'
        }`} title={p.connectionQuality} />
      )}
    </div>

    {menuEl}
    </>
  );
}
