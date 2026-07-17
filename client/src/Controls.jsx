import { useState } from 'react';

export default function Controls({ isMuted, onToggleMute, isDeafened, onToggleDeafen, onShareScreen, isSharing, onLeave, onVolumeChange }) {
  const [volume, setVolume] = useState(100);

  function handleVolumeChange(value) {
    setVolume(value);
    if (onVolumeChange) {
      onVolumeChange(value / 100);
    }
  }

  return (
    <div className="flex items-center justify-center gap-4 py-4 px-4 bg-gray-900 border-t border-gray-800">
      <button
        onClick={onToggleMute}
        className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
          isMuted || isDeafened
            ? 'bg-red-600 hover:bg-red-500'
            : 'bg-gray-700 hover:bg-gray-600'
        }`}
        title={isMuted ? 'Unmute' : 'Mute'}
      >
        {isMuted || isDeafened ? '🔇' : '🎤'} {isMuted ? 'Unmute' : 'Mute'}
      </button>

      <button
        onClick={onToggleDeafen}
        className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
          isDeafened
            ? 'bg-red-600 hover:bg-red-500'
            : 'bg-gray-700 hover:bg-gray-600'
        }`}
        title={isDeafened ? 'Undeafen' : 'Deafen'}
      >
        {isDeafened ? '🔇' : '🎧'} {isDeafened ? 'Deafened' : 'Deafen'}
      </button>

      <button
        onClick={onShareScreen}
        className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
          isSharing
            ? 'bg-green-700 hover:bg-green-600'
            : 'bg-gray-700 hover:bg-gray-600'
        }`}
        title={isSharing ? 'Stop Sharing' : 'Share Screen'}
      >
        {'📺'} {isSharing ? 'Stop' : 'Share Screen'}
      </button>

      <div className="flex items-center gap-2" title="Volume">
        <span className="text-sm text-gray-400">{'🔊'}</span>
        <input
          type="range"
          min="0"
          max="100"
          value={volume}
          onChange={(e) => handleVolumeChange(Number(e.target.value))}
          className="w-20 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
        />
      </div>

      <button
        onClick={onLeave}
        className="flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-gray-700 hover:bg-red-600 transition-colors"
        title="Leave room"
      >
        {'🚪'} Leave
      </button>
    </div>
  );
}
