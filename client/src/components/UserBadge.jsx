import { useMemo } from 'react';

/** Deterministic color from nickname hash → HSL hue. */
function userColor(nickname) {
  let hash = 0;
  for (let i = 0; i < (nickname || '').length; i++) {
    hash = nickname.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return {
    hue,
    bg: `hsl(${hue}, 55%, 28%)`,
    ring: `hsl(${hue}, 75%, 58%)`,
    arcBg: `hsl(${hue}, 20%, 15%)`,
  };
}

/** Map RMS 0-1 to a 0-100 level. */
function toLevel(level) {
  return Math.min(100, Math.round((level || 0) * 2000));
}

/** Green/yellow/red based on level. */
function levelColor(level) {
  const pct = toLevel(level);
  if (pct < 25) return '#22c55e';
  if (pct < 65) return '#eab308';
  return '#ef4444';
}

/* SVG icons (Heroicons-style, 20px) */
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
    <line x1="1" y1="1" x2="23" y2="23" strokeLinecap="round" stroke="currentColor" strokeWidth={2} className="text-red-400" />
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
    <line x1="2" y1="2" x2="22" y2="22" strokeLinecap="round" stroke="currentColor" strokeWidth={2} className="text-red-400" />
  </svg>
);

const ShareIcon = () => (
  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
  </svg>
);

export default function UserBadge({ participant, variant = 'circle', onToggleMute, onToggleDeafen }) {
  const p = participant;
  const colors = useMemo(() => userColor(p.nickname), [p.nickname]);
  const lvl = toLevel(p.audioLevel);
  const lc = levelColor(p.audioLevel);

  const isCircle = variant === 'circle';

  // Circle: 30% of viewport width (min 120px, max 220px on wide screens)
  const sizeClass = isCircle
    ? 'w-[30vw] min-w-[120px] max-w-[220px] h-[30vw] min-h-[120px] max-h-[220px]'
    : 'w-full h-14';

  const shapeClass = isCircle ? 'rounded-full' : 'rounded-xl';
  const textClass = isCircle ? 'text-base font-bold' : 'text-xs font-semibold';

  // Ring glow when speaking
  const ringStyle = p.isSpeaking
    ? { boxShadow: `0 0 0 3px ${colors.ring}, 0 0 20px ${colors.ring}66` }
    : p.isSharing
    ? { boxShadow: `0 0 0 3px ${colors.ring}` }
    : {};

  // Audio level arc path (bottom semicircle)
  const arcPath = useMemo(() => {
    const cx = 50, cy = 50, r = 40;
    // Draw from 180° to 180° + (level/100)*180°
    const startAngle = Math.PI;
    const sweep = (lvl / 100) * Math.PI;
    const x1 = cx + r * Math.cos(startAngle);
    const y1 = cy + r * Math.sin(startAngle);
    const x2 = cx + r * Math.cos(startAngle + sweep);
    const y2 = cy + r * Math.sin(startAngle + sweep);
    const large = sweep > Math.PI ? 1 : 0;
    return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
  }, [lvl]);

  if (!isCircle) {
    // Squircle variant (sidebar) — compact
    return (
      <div
        className={`relative flex items-center gap-2 px-3 ${sizeClass} ${shapeClass} transition-shadow duration-200`}
        style={{ backgroundColor: colors.bg, ...ringStyle }}
      >
        <span className={`truncate flex-1 ${textClass}`}>{p.nickname || '?'}{p.isLocal ? ' (you)' : ''}</span>

        {/* Audio level mini bar */}
        {p.audioLevel !== undefined && (
          <div className="w-10 h-1 bg-black/30 rounded-full overflow-hidden flex-shrink-0">
            <div className="h-full rounded-full transition-all duration-150" style={{ width: `${lvl}%`, backgroundColor: lc }} />
          </div>
        )}

        <div className="flex gap-0.5 flex-shrink-0">
          <button onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
            className={`p-0.5 rounded ${p.isMuted || p.isDeafened ? 'text-red-400' : 'text-white/50 hover:text-white/80'}`}
            title={p.isMuted ? 'Unmute' : 'Mute'}>
            {p.isMuted || p.isDeafened ? <MicOffIcon /> : <MicOnIcon />}
          </button>
          {p.isLocal && (
            <button onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
              className={`p-0.5 rounded ${p.isDeafened ? 'text-red-400' : 'text-white/50 hover:text-white/80'}`}
              title={p.isDeafened ? 'Undeafen' : 'Deafen'}>
              {p.isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
            </button>
          )}
          {p.isSharing && <span className="p-0.5 text-green-400"><ShareIcon /></span>}
        </div>
      </div>
    );
  }

  // Circle variant (main grid)
  return (
    <div
      className={`relative flex flex-col items-center justify-center ${sizeClass} ${shapeClass} transition-shadow duration-200`}
      style={{ backgroundColor: colors.bg, ...ringStyle }}
    >
      {/* Nickname */}
      <span className={`truncate px-2 max-w-full ${textClass}`}>
        {p.nickname || 'Unknown'}
      </span>
      {p.isLocal && <span className="text-[10px] text-white/50 -mt-0.5">(you)</span>}

      {/* Audio level arc at the bottom */}
      <div className="absolute bottom-6 left-0 right-0 flex justify-center pointer-events-none">
        <svg className="w-[70%] h-auto" viewBox="0 0 100 55">
          {/* Background arc (dim) */}
          <path
            d="M 10 50 A 40 40 0 0 1 90 50"
            fill="none" stroke={colors.arcBg} strokeWidth="5" strokeLinecap="round"
          />
          {/* Level arc (colored) */}
          {lvl > 0 && (
            <path
              d={arcPath}
              fill="none" stroke={lc} strokeWidth="5" strokeLinecap="round"
              className="transition-all duration-150"
            />
          )}
        </svg>
      </div>

      {/* Icons row — center bottom */}
      <div className="absolute bottom-0.5 flex gap-1">
        <button
          onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
          className={`p-1 rounded-full transition-colors ${
            p.isMuted || p.isDeafened
              ? 'text-red-400 bg-red-400/10'
              : 'text-white/50 hover:text-white/80 hover:bg-white/5'
          }`}
          title={p.isMuted ? (p.isLocal ? 'Unmute yourself' : `Unmute ${p.nickname}`) : (p.isLocal ? 'Mute yourself' : `Mute ${p.nickname}`)}
        >
          {p.isMuted || p.isDeafened ? <MicOffIcon /> : <MicOnIcon />}
        </button>

        {p.isLocal && (
          <button
            onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
            className={`p-1 rounded-full transition-colors ${
              p.isDeafened
                ? 'text-red-400 bg-red-400/10'
                : 'text-white/50 hover:text-white/80 hover:bg-white/5'
            }`}
            title={p.isDeafened ? 'Undeafen' : 'Deafen'}
          >
            {p.isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
          </button>
        )}

        {p.isSharing && (
          <span className="p-1 text-green-400" title={`${p.nickname} is sharing`}>
            <ShareIcon />
          </span>
        )}
      </div>

      {/* Connection quality dot */}
      {p.connectionQuality && p.connectionQuality !== 'excellent' && (
        <div className={`absolute top-2 right-2 w-2.5 h-2.5 rounded-full ${
          p.connectionQuality === 'good' ? 'bg-yellow-400' : 'bg-red-500'
        }`} title={p.connectionQuality} />
      )}
    </div>
  );
}
