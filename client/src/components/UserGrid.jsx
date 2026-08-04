import UserBadge from './UserBadge';

export default function UserGrid({ participants, onToggleMute, onToggleDeafen, onSetUserVolume, onToggleUserMute, isUserMuted, getUserVolume, onClickShare }) {
  if (participants.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <p className="text-gray-500 text-sm">No one here yet</p>
      </div>
    );
  }

  const count = participants.length;
  const gridClass = count <= 2
    ? 'flex items-center justify-center gap-6'
    : 'flex flex-wrap items-center justify-center gap-4';

  return (
    <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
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
          />
        ))}
      </div>
    </div>
  );
}
