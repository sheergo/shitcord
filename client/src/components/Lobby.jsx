import { userColor } from '../utils/userColor';

export default function Lobby({
  participants, maxParticipants, screenShare, roomError, notice, onJoin, onDismissNotice,
}) {
  const full = participants.length >= maxParticipants;
  const sharer = screenShare?.nickname || null;

  return (
    <div className="flex-1 flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-sm bg-ink2 border-4 border-line shadow-brut p-6 space-y-4">
        <p className="text-xs font-bold uppercase tracking-[0.25em] text-paper/50">
          Voice room · {participants.length}/{maxParticipants}
        </p>

        {notice && (
          <div className="flex items-center justify-between gap-2 bg-blaze text-ink border-2 border-line px-3 py-2">
            <span className="text-xs font-bold uppercase tracking-wide">{notice}</span>
            <button onClick={onDismissNotice} aria-label="Dismiss" className="font-bold px-1">✕</button>
          </div>
        )}

        {roomError && (
          <div className="bg-danger/10 border-2 border-danger text-danger px-3 py-2 text-xs font-bold uppercase tracking-wide">
            {roomError}
          </div>
        )}

        {participants.length === 0 ? (
          <p className="text-sm font-bold uppercase tracking-widest text-paper/40 text-center py-4">
            Room is empty
          </p>
        ) : (
          <ul className="space-y-1">
            {participants.map((p) => (
              <li key={p.nickname} className="flex items-center gap-2 px-3 py-2 bg-ink border-2 border-line">
                <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: userColor(p.nickname) }} />
                <span className="flex-1 truncate text-sm font-bold uppercase tracking-wide text-paper">{p.nickname}</span>
                {p.isSharing && <span className="text-xs" title="Sharing a screen">🖥</span>}
                {p.muted && <span className="text-xs text-paper/50" title="Muted">🔇</span>}
              </li>
            ))}
          </ul>
        )}

        {sharer && (
          <p className="text-xs font-bold uppercase tracking-wider text-electric">{sharer} is sharing a screen</p>
        )}

        <button
          onClick={onJoin}
          disabled={full}
          className="w-full py-3 bg-electric text-paper font-bold uppercase tracking-wider text-base border-4 border-line shadow-brut hover:brightness-110 disabled:opacity-50 active:translate-x-2 active:translate-y-2 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2"
        >
          {full ? `Room full (${participants.length}/${maxParticipants})` : 'Join room'}
        </button>
      </div>
    </div>
  );
}
