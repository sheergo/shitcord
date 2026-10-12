import { useState } from 'react';

const btnBase = 'w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center border-2 border-line shadow-brut-sm transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2';
const idleBtn = 'bg-ink text-paper/70 hover:text-paper';

/* ── SVG Icons ── */
const ShareIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
  </svg>
);

const MicOnIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M19 10v2a7 7 0 01-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" strokeLinecap="round" />
    <line x1="8" y1="23" x2="16" y2="23" strokeLinecap="round" />
  </svg>
);

const MicOffIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 1a3 3 0 00-3 3v3m0 5v-1a3 3 0 016 0v1" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M19 10v2a7 7 0 01-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" strokeLinecap="round" />
    <line x1="8" y1="23" x2="16" y2="23" strokeLinecap="round" />
    <line x1="1" y1="1" x2="23" y2="23" strokeLinecap="round" strokeWidth={2.4} />
  </svg>
);

const HeadphonesIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0118 0v6" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M21 19a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h3zM3 19a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3z" />
  </svg>
);

const HeadphonesOffIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 18v-6a9 9 0 0118 0v6" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M21 19a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h3zM3 19a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3z" />
    <line x1="2" y1="2" x2="22" y2="22" strokeLinecap="round" strokeWidth={2.4} />
  </svg>
);

const VolumeIcon = () => (
  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l-2.1.7A1 1 0 003 10.4v3.2a1 1 0 001.4.9l2.1.7 3.5 2.6V6.2L6.5 8.8z" />
  </svg>
);

/** Classic call-end handset — rotated 135° so it reads as hang-up. */
const HangupIcon = () => (
  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
    <g transform="rotate(135 12 12)">
      <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08c-.18-.17-.29-.42-.29-.7 0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.7l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28-.79-.74-1.69-1.36-2.67-1.85-.33-.16-.56-.5-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z" />
    </g>
  </svg>
);

export default function BottomBar({ isMuted, isDeafened, isSharing, onToggleMute, onToggleDeafen, onShareScreen, onLeave, onVolumeChange }) {
  const [volOpen, setVolOpen] = useState(false);
  const [volume, setVolume] = useState(100);

  function handleVolumeChange(value) {
    setVolume(value);
    if (onVolumeChange) onVolumeChange(value / 100);
  }

  return (
    <div className="flex items-center justify-between gap-2 sm:gap-4 py-3 px-3 sm:px-4 bg-ink2 border-t-4 border-line">
      {/* Main controls */}
      <div className="flex items-center gap-2 sm:gap-3">
        {/* Screen share */}
        <button
          onClick={onShareScreen}
          className={`${btnBase} ${isSharing ? 'bg-electric text-paper border-electric' : idleBtn}`}
          title={isSharing ? 'Stop Sharing' : 'Share Screen'}
          aria-pressed={isSharing}
        >
          <ShareIcon />
        </button>

        {/* Mic mute */}
        <button
          onClick={onToggleMute}
          className={`${btnBase} ${isMuted ? 'bg-danger text-paper border-danger' : idleBtn}`}
          title={isMuted ? 'Unmute' : 'Mute'}
          aria-pressed={isMuted}
        >
          {isMuted ? <MicOffIcon /> : <MicOnIcon />}
        </button>

        {/* Deafen */}
        <button
          onClick={onToggleDeafen}
          className={`${btnBase} ${isDeafened ? 'bg-danger text-paper border-danger' : idleBtn}`}
          title={isDeafened ? 'Undeafen' : 'Deafen'}
          aria-pressed={isDeafened}
        >
          {isDeafened ? <HeadphonesOffIcon /> : <HeadphonesIcon />}
        </button>

        {/* Master voice volume */}
        <div className="relative">
          <button
            onClick={() => setVolOpen(!volOpen)}
            className={`${btnBase} ${idleBtn}`}
            title="Master Voice Volume"
          >
            <VolumeIcon />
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
      </div>

      {/* Leave the call (not the session) — wide, red, separated on the right */}
      <button
        onClick={onLeave}
        className="h-11 sm:h-12 px-4 sm:px-5 flex items-center gap-2 bg-danger text-paper border-2 border-line shadow-brut-sm hover:brightness-110 transition-all duration-100 active:translate-x-0.5 active:translate-y-0.5 active:shadow-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2"
        title="Leave room"
      >
        <HangupIcon />
        <span className="text-xs font-bold uppercase tracking-widest">Leave</span>
      </button>
    </div>
  );
}
