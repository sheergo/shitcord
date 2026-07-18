import UserBadge from './UserBadge';

export default function UserGrid({ participants, onToggleMute, onToggleDeafen }) {
  if (participants.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <p className="text-gray-500 text-sm">No one here yet</p>
      </div>
    );
  }

  return (
    <div className="flex-1 flex items-center justify-center p-8">
      <div className="flex flex-wrap justify-center items-center gap-6 max-w-lg">
        {participants.map((p) => (
          <UserBadge
            key={p.nickname}
            participant={p}
            variant="circle"
            onToggleMute={onToggleMute}
            onToggleDeafen={onToggleDeafen}
          />
        ))}
      </div>
    </div>
  );
}
