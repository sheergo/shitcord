import { useMemo } from 'react';

/** Deterministic color from nickname hash → HSL hue. */
function userColor(nickname) {
  let hash = 0;
  for (let i = 0; i < (nickname || '').length; i++) {
    hash = nickname.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return { hue, ring: `hsl(${hue}, 70%, 55%)` };
}

/** Map RMS 0-1 to a 0-100 level. */
function toLevel(level) {
  return Math.min(100, Math.round((level || 0) * 2000));
}
function levelColor(level) {
  const pct = toLevel(level);
  if (pct < 25) return '#22c55e';
  if (pct < 65) return '#eab308';
  return '#ef4444';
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

/* ── Component ── */

export default function UserBadge({ participant, variant = 'circle', onToggleMute, onToggleDeafen, onClickShare }) {
  const p = participant;
  const colors = useMemo(() => userColor(p.nickname), [p.nickname]);
  const lvl = toLevel(p.audioLevel);
  const lc = levelColor(p.audioLevel);

  const isCircle = variant === 'circle';
  const isMutedOrDeaf = p.isMuted || p.isDeafened;

  // Background color: green tint when live, red tint when muted/deafened
  const bgColor = isMutedOrDeaf
    ? 'rgba(239,68,68,0.25)'   // red tint
    : 'rgba(34,197,94,0.20)';  // green tint

  // Fallback hue bg when no explicit state (own hue)
  const hueBg = `hsl(${colors.hue}, 45%, 22%)`;
  const effectiveBg = (p.isLocal || isMutedOrDeaf || p.isSpeaking) ? bgColor : hueBg;

  const sizeClass = isCircle
    ? 'w-[28vw] min-w-[130px] max-w-[220px] h-[28vw] min-h-[130px] max-h-[220px]'
    : 'w-full h-14';
  const shapeClass = isCircle ? 'rounded-full' : 'rounded-xl';

  // Ring: speaking glow or sharing highlight
  const ringStyle = p.isSpeaking
    ? { boxShadow: `0 0 0 4px ${colors.ring}, 0 0 24px ${colors.ring}66` }
    : p.isSharing
    ? { boxShadow: `0 0 0 4px #22c55e, 0 0 16px #22c55e44` }
    : {};

  // Audio level arc — follows bottom contour of the circle
  const arcSweep = (lvl / 100) * Math.PI; // 0 to half-circle
  const arcD = useMemo(() => {
    const r = 44;
    const cx = 50, cy = 50;
    const start = Math.PI;
    const end = start + arcSweep;
    const x1 = cx + r * Math.cos(start);
    const y1 = cy + r * Math.sin(start);
    const x2 = cx + r * Math.cos(end);
    const y2 = cy + r * Math.sin(end);
    const large = arcSweep > Math.PI ? 1 : 0;
    return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
  }, [arcSweep]);

  // Central state overlay icon (shown when muted/deafened — visible to others)
  const showCenterIcon = isCircle && isMutedOrDeaf;

  // ── Squircle variant (sidebar) ──
  if (!isCircle) {
    return (
      <div
        className={`relative flex items-center gap-2 px-3 ${sizeClass} ${shapeClass} transition-all duration-200 cursor-pointer`}
        style={{ backgroundColor: effectiveBg, ...ringStyle }}
        onClick={() => { if (p.isSharing && onClickShare) onClickShare(p); }}
      >
        <span className="truncate flex-1 text-xs font-semibold">{p.nickname || '?'}{p.isLocal ? ' (you)' : ''}</span>
        {p.audioLevel !== undefined && (
          <div className="w-10 h-1 bg-black/30 rounded-full overflow-hidden flex-shrink-0">
            <div className="h-full rounded-full transition-all duration-150" style={{ width: `${lvl}%`, backgroundColor: lc }} />
          </div>
        )}
        <div className="flex gap-0.5 flex-shrink-0">
          <button onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
            className={`p-1 rounded-full transition-colors ${isMutedOrDeaf ? 'bg-red-500/30 text-red-400' : 'text-white/50 hover:text-white/80'}`}
            title={p.isMuted ? 'Unmute' : 'Mute'}>
            {isMutedOrDeaf ? <MicOffIcon /> : <MicOnIcon />}
          </button>
          {p.isLocal && (
            <button onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
              className={`p-1 rounded-full transition-colors ${p.isDeafened ? 'bg-red-500/30 text-red-400' : 'text-white/50 hover:text-white/80'}`}
              title={p.isDeafened ? 'Undeafen' : 'Deafen'}>
              {p.isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
            </button>
          )}
          {p.isSharing && <span className="p-1 text-green-400"><ShareIcon /></span>}
        </div>
      </div>
    );
  }

  // ── Circle variant (main grid) ──
  return (
    <div
      className={`relative flex flex-col items-center justify-center ${sizeClass} ${shapeClass} transition-all duration-200 ${p.isSharing ? 'cursor-pointer hover:scale-105' : ''}`}
      style={{ backgroundColor: effectiveBg, ...ringStyle }}
      onClick={() => { if (p.isSharing && onClickShare) onClickShare(p); }}
    >
      {/* Central state overlay — large icon when muted/deafened */}
      {showCenterIcon && (
        <div className="absolute inset-0 flex items-center justify-center z-10 pointer-events-none">
          {p.isDeafened ? (
            <HeadphonesOffIcon />
          ) : (
            <MicOffIcon />
          )}
        </div>
      )}

      {/* Nickname */}
      <span className={`truncate px-3 max-w-full z-10 text-base font-bold ${showCenterIcon ? 'opacity-30' : ''}`}>
        {p.nickname || 'Unknown'}
      </span>
      {p.isLocal && <span className={`text-[10px] text-white/50 z-10 ${showCenterIcon ? 'opacity-30' : ''}`}>(you)</span>}

      {/* Screen sharing indicator — large clickable area */}
      {p.isSharing && (
        <div className="absolute inset-0 flex flex-col items-center justify-center z-20 rounded-full bg-black/40 opacity-0 hover:opacity-100 transition-opacity cursor-pointer">
          <ShareIcon />
          <span className="text-xs mt-1 text-green-400 font-semibold">View Stream</span>
        </div>
      )}

      {/* Audio level arc — on the bottom contour */}
      <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100">
        {/* Background track */}
        <path
          d="M 6 50 A 44 44 0 0 1 94 50"
          fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="3" strokeLinecap="round"
        />
        {/* Level arc */}
        {lvl > 0 && (
          <path
            d={arcD}
            fill="none" stroke={lc} strokeWidth="3" strokeLinecap="round"
            className="transition-all duration-150"
          />
        )}
      </svg>

      {/* Bottom control icons */}
      <div className="absolute bottom-1.5 flex gap-1.5 z-10">
        {/* Mic button */}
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

        {/* Deafen (local only) */}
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

        {/* Share indicator dot (non-clickable, just shows status) */}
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
  );
}
