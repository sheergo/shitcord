import { useState } from 'react';

export default function BottomBar({ isMuted, isDeafened, isSharing, micLevel, onToggleMute, onToggleDeafen, onShareScreen, onLeave, onVolumeChange }) {
  const [volOpen, setVolOpen] = useState(false);
  const [volume, setVolume] = useState(100);

  function handleVolumeChange(value) {
    setVolume(value);
    if (onVolumeChange) onVolumeChange(value / 100);
  }

  return (
    <div className="flex items-center justify-center gap-6 py-3 px-4 bg-gray-900 border-t border-gray-800">
      {/* Screen share */}
      <button
        onClick={onShareScreen}
        className={`p-2.5 rounded-xl transition-colors ${
          isSharing
            ? 'bg-green-700 hover:bg-green-600 text-white'
            : 'bg-gray-800 hover:bg-gray-700 text-gray-300'
        }`}
        title={isSharing ? 'Stop Sharing' : 'Share Screen'}
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
        </svg>
      </button>

      {/* Mic level indicator */}
      <div className="flex flex-col items-center" title={`Mic level: ${micLevel || 0}`}>
        <div className="w-12 h-1.5 bg-gray-800 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-150"
            style={{
              width: `${Math.min(100, micLevel || 0)}%`,
              backgroundColor: (micLevel || 0) < 20 ? '#22c55e' : (micLevel || 0) < 60 ? '#eab308' : '#ef4444',
            }}
          />
        </div>
      </div>

      {/* Volume */}
      <div className="relative">
        <button
          onClick={() => setVolOpen(!volOpen)}
          className="p-2.5 rounded-xl bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors"
          title="Master Voice Volume"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M17.95 6.05a8 8 0 010 11.9M6.5 8.8l-2.1.7A1 1 0 003 10.4v3.2a1 1 0 001.4.9l2.1.7 3.5 2.6V6.2L6.5 8.8z" />
          </svg>
        </button>
        {volOpen && (
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 p-2 bg-gray-800 border border-gray-700 rounded-lg shadow-xl">
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="w-24 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
              orient="vertical"
            />
          </div>
        )}
      </div>

      {/* Leave */}
      <button
        onClick={onLeave}
        className="p-2.5 rounded-xl bg-gray-800 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
        title="Leave Room"
      >
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M16 8l2-2m0 0l2-2m-2 2l-2-2m2 2v12M8 4H6a2 2 0 00-2 2v12a2 2 0 002 2h2" />
        </svg>
      </button>
    </div>
  );
}
