import { useState } from 'react';

const btnBase = 'w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center border-2 border-line shadow-brut-sm transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2';

export default function BottomBar({ isMuted, isDeafened, isSharing, micLevel, onToggleMute, onToggleDeafen, onShareScreen, onLeave, onVolumeChange }) {
  const [volOpen, setVolOpen] = useState(false);
  const [volume, setVolume] = useState(100);

  function handleVolumeChange(value) {
    setVolume(value);
    if (onVolumeChange) onVolumeChange(value / 100);
  }

  return (
    <div className="flex items-center justify-center gap-2 sm:gap-4 py-3 px-3 bg-ink2 border-t-4 border-line">
      {/* Screen share */}
      <button
        onClick={onShareScreen}
        className={`${btnBase} ${isSharing ? 'bg-electric text-paper' : 'bg-ink text-paper/70 hover:text-paper'}`}
        title={isSharing ? 'Stop Sharing' : 'Share Screen'}
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
        </svg>
      </button>

      {/* Mic level indicator */}
      <div className="flex flex-col items-center" title={`Mic level: ${micLevel || 0}`}>
        <div className="w-12 h-2 bg-ink border border-line">
          <div
            className="h-full transition-all duration-150"
            style={{
              width: `${Math.min(100, micLevel || 0)}%`,
              backgroundColor: (micLevel || 0) < 20 ? '#2E5BFF' : (micLevel || 0) < 60 ? '#FF6B35' : '#FF3B30',
            }}
          />
        </div>
      </div>

      {/* Volume */}
      <div className="relative">
        <button
          onClick={() => setVolOpen(!volOpen)}
          className={`${btnBase} bg-ink text-paper/70 hover:text-paper`}
          title="Master Voice Volume"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l-2.1.7A1 1 0 003 10.4v3.2a1 1 0 001.4.9l2.1.7 3.5 2.6V6.2L6.5 8.8z" />
          </svg>
        </button>
        {volOpen && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 p-3 bg-ink2 border-2 border-line shadow-brut">
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="w-24 h-1 bg-ink cursor-pointer accent-blaze"
              orient="vertical"
            />
          </div>
        )}
      </div>

      {/* Leave */}
      <button
        onClick={onLeave}
        className={`${btnBase} bg-ink text-paper/70 hover:bg-danger hover:text-paper hover:border-danger`}
        title="Leave Room"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M16 8l2-2m0 0l2-2m-2 2l-2-2m2 2v12M8 4H6a2 2 0 00-2 2v12a2 2 0 002 2h2" />
        </svg>
      </button>
    </div>
  );
}
