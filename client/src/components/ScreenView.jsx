import UserBadge from './UserBadge';
import { useState } from 'react';

export default function ScreenView({ participants, onToggleMute, onToggleDeafen, screenAudioVolume, onScreenAudioVolumeChange, children }) {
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
          />
        ))}
      </div>

      {/* Stream + screen audio controls */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Stream */}
        {children}

        {/* Screen audio volume bar (when screen has audio) */}
        <div className="flex items-center gap-2 px-3 py-1.5 bg-gray-900 border-t border-gray-800">
          <button
            onClick={() => setVolumeOpen(!volumeOpen)}
            className="text-sm text-gray-400 hover:text-gray-200 transition-colors"
            title="Screen audio volume"
          >
            {'🔊'}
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
