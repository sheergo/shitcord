export default function ParticipantList({ participants }) {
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
      {participants.map((p) => (
        <div
          key={p.nickname}
          className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${
            p.isSpeaking
              ? 'bg-green-950/50 ring-1 ring-green-500/50'
              : 'bg-gray-800/50'
          }`}
        >
          <span className="text-lg">
            {p.isMuted ? '🔇' : p.isSpeaking ? '🟢' : '🎤'}
          </span>
          <span className="flex-1 truncate">
            {p.nickname || 'Unknown'}
            {p.isLocal ? ' (you)' : ''}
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
      ))}
    </div>
  );
}
