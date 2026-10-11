import UserBadge from './UserBadge';
import { useState } from 'react';

export default function ScreenView({ participants, onToggleMute, onToggleDeafen, onSetUserVolume, onToggleUserMute, isUserMuted, getUserVolume, onToggleShare, onKick, screenAudioVolume, onScreenAudioVolumeChange, children }) {
  const [volumeOpen, setVolumeOpen] = useState(false);

  return (
    <div className="flex-1 flex flex-col md:flex-row overflow-hidden min-h-0">
      {/* Participants: vertical scrollable list below the pinned stream on mobile, sidebar on md+ */}
      <div className="order-2 md:order-1 md:w-60 flex-shrink-0 flex-1 md:flex-none min-h-0 p-2 bg-ink2/60 border-t-4 md:border-t-0 md:border-r-4 border-line flex flex-col gap-2 overflow-y-auto overflow-x-hidden">
        {participants.map((p) => (
          <UserBadge
            key={p.nickname}
            participant={p}
            variant="squircle"
            onToggleMute={onToggleMute}
            onToggleDeafen={onToggleDeafen}
            onSetUserVolume={onSetUserVolume}
            onToggleUserMute={onToggleUserMute}
            isUserMuted={isUserMuted}
            getUserVolume={getUserVolume}
            onClickShare={onToggleShare}
            onKick={onKick}
          />
        ))}
      </div>

      {/* Stream + screen audio controls: pinned 50vh band on mobile, flex-1 on md+.
          The height cap lives here, never on the fullscreened StreamPane element. */}
      <div className="order-1 md:order-2 md:flex-1 h-[50vh] md:h-auto flex flex-col min-w-0 min-h-0">
        {children}

        {/* Screen audio volume bar */}
        <div className="flex items-center gap-2 px-3 py-2 bg-ink2 border-t-4 border-line">
          <button
            onClick={() => setVolumeOpen(!volumeOpen)}
            className="w-9 h-9 flex items-center justify-center border-2 border-line bg-ink text-paper/70 hover:text-paper shadow-brut-sm transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2"
            title="Screen audio volume"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l-2.1.7A1 1 0 003 10.4v3.2a1 1 0 001.4.9l2.1.7 3.5 2.6V6.2L6.5 8.8z" />
            </svg>
          </button>
          {volumeOpen && (
            <input
              type="range"
              min="0"
              max="100"
              value={screenAudioVolume}
              onChange={(e) => onScreenAudioVolumeChange(Number(e.target.value))}
              className="w-24 h-1 bg-ink cursor-pointer accent-blaze"
            />
          )}
        </div>
      </div>
    </div>
  );
}
