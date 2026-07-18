import { useMemo } from 'react';

/**
 * Deterministic color from nickname hash.
 * Returns { bg, ring } Tailwind classes and a CSS hue value.
 */
function userColor(nickname) {
  let hash = 0;
  for (let i = 0; i < (nickname || '').length; i++) {
    hash = nickname.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;
  return {
    hue,
    bg: `hsl(${hue}, 60%, 25%)`,
    ring: `hsl(${hue}, 70%, 55%)`,
    dim: `hsl(${hue}, 30%, 18%)`,
  };
}

export default function UserBadge({ participant, variant = 'circle', onToggleMute, onToggleDeafen }) {
  const p = participant;
  const colors = useMemo(() => userColor(p.nickname), [p.nickname]);

  const isCircle = variant === 'circle';
  const sizeClass = isCircle ? 'w-24 h-24' : 'w-full h-16';
  const shapeClass = isCircle ? 'rounded-full' : 'rounded-xl';

  const ringStyle = p.isSpeaking
    ? { boxShadow: `0 0 0 3px ${colors.ring}, 0 0 16px ${colors.ring}40` }
    : p.isSharing
    ? { boxShadow: `0 0 0 2px ${colors.ring}` }
    : {};

  return (
    <div
      className={`relative flex flex-col items-center justify-center ${sizeClass} ${shapeClass} transition-shadow duration-200`}
      style={{ backgroundColor: colors.bg, ...ringStyle }}
    >
      {/* Nickname */}
      <span className={`font-semibold truncate px-2 ${isCircle ? 'text-sm' : 'text-xs'}`}>
        {p.nickname || 'Unknown'}
        {p.isLocal ? ' (you)' : ''}
      </span>

      {/* Audio level bar */}
      {p.audioLevel !== undefined && (
        <div className={`${isCircle ? 'w-12' : 'w-16'} h-1 bg-black/30 rounded-full mt-1 overflow-hidden`}>
          <div
            className="h-full rounded-full transition-all duration-150"
            style={{
              width: `${Math.min(100, p.audioLevel * 2000)}%`,
              backgroundColor: p.audioLevel * 2000 < 20 ? '#22c55e' : p.audioLevel * 2000 < 60 ? '#eab308' : '#ef4444',
            }}
          />
        </div>
      )}

      {/* Connection quality dot */}
      {p.connectionQuality && p.connectionQuality !== 'excellent' && (
        <div className={`absolute top-1 right-1 w-2 h-2 rounded-full ${
          p.connectionQuality === 'good' ? 'bg-yellow-400' : 'bg-red-500'
        }`} title={p.connectionQuality} />
      )}

      {/* Icons row */}
      <div className="absolute bottom-1 flex gap-1">
        {/* Mic mute — on own badge toggles self, on others toggles remote mute */}
        <button
          onClick={(e) => { e.stopPropagation(); onToggleMute(p); }}
          className={`text-xs leading-none p-0.5 rounded transition-opacity ${
            p.isMuted || p.isDeafened ? 'opacity-100' : 'opacity-40 hover:opacity-80'
          }`}
          title={p.isMuted ? (p.isLocal ? 'Unmute yourself' : `Unmute ${p.nickname}`) : (p.isLocal ? 'Mute yourself' : `Mute ${p.nickname}`)}
        >
          {p.isMuted || p.isDeafened ? '🔇' : '🎤'}
        </button>

        {/* Deafen — local only, shown on own badge */}
        {p.isLocal && (
          <button
            onClick={(e) => { e.stopPropagation(); onToggleDeafen(); }}
            className={`text-xs leading-none p-0.5 rounded transition-opacity ${
              p.isDeafened ? 'opacity-100 text-red-400' : 'opacity-40 hover:opacity-80'
            }`}
            title={p.isDeafened ? 'Undeafen' : 'Deafen'}
          >
            {p.isDeafened ? '🔇' : '🎧'}
          </button>
        )}

        {/* Screen sharing indicator */}
        {p.isSharing && (
          <span className="text-xs leading-none p-0.5" title={`${p.nickname} is sharing`}>
            🟢
          </span>
        )}
      </div>
    </div>
  );
}
