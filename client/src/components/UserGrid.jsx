import UserBadge from './UserBadge';

export default function UserGrid({ participants, onToggleMute, onToggleDeafen, onSetUserVolume, onToggleUserMute, isUserMuted, getUserVolume, onClickShare, onKick }) {
  if (participants.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <p className="text-sm font-bold uppercase tracking-widest text-paper/40 border-2 border-line bg-ink2 shadow-brut-sm px-6 py-4">
          No one here yet
        </p>
      </div>
    );
  }

  const count = participants.length;
  // Mobile: 2-col grid (1-col when alone). Desktop (md+): centered wrap.
  const gridClass = count === 1
    ? 'grid grid-cols-1 justify-items-center content-center min-h-full gap-4'
    : count === 2
    ? 'grid grid-cols-2 justify-items-center content-start md:content-center min-h-full gap-3 sm:gap-8 max-w-xl mx-auto w-full'
    : 'grid grid-cols-2 justify-items-center content-start min-h-full gap-3 sm:gap-6 md:flex md:flex-wrap md:items-center md:justify-center';

  return (
    <div className="flex-1 p-3 sm:p-6 overflow-y-auto overflow-x-hidden">
      <div className={gridClass}>
        {participants.map((p) => (
          <UserBadge
            key={p.nickname}
            participant={p}
            variant="circle"
            onToggleMute={onToggleMute}
            onToggleDeafen={onToggleDeafen}
            onSetUserVolume={onSetUserVolume}
            onToggleUserMute={onToggleUserMute}
            isUserMuted={isUserMuted}
            getUserVolume={getUserVolume}
            onClickShare={onClickShare}
            onKick={onKick}
          />
        ))}
      </div>
    </div>
  );
}
