import UserBadge from './UserBadge';
import { useState } from 'react';

export default function ScreenView({ participants, onToggleMute, onToggleDeafen, onSetUserVolume, onToggleUserMute, isUserMuted, getUserVolume, onToggleShare, screenAudioVolume, onScreenAudioVolumeChange, children }) {
  const [volumeOpen, setVolumeOpen] = useState(false);

  return (
    <div className="flex-1 flex overflow-hidden min-h-0">
      {/* Left sidebar — user squares */}
      <div className="w-44 flex-shrink-0 p-2 space-y-2 overflow-y-auto border-r border-gray-800 bg-gray-900/50">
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
          />
        ))}
      </div>

      {/* Stream + screen audio controls */}
      <div className="flex-1 flex flex-col min-w-0">
        {children}

        {/* Screen audio volume bar */}
        <div className="flex items-center gap-2 px-3 py-1.5 bg-gray-900 border-t border-gray-800">
          <button
            onClick={() => setVolumeOpen(!volumeOpen)}
            className="text-sm text-gray-400 hover:text-gray-200 transition-colors"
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
              className="w-24 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
          )}
        </div>
      </div>
    </div>
  );
}
