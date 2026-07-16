import { useState, useEffect } from 'react';

export default function Controls({ isMuted, onToggleMute, onShareScreen, isSharing, onLeave }) {
  const [volume, setVolume] = useState(100);

  // Apply volume to all audio elements when it changes
  useEffect(() => {
    document.querySelectorAll('audio').forEach((a) => {
      a.volume = volume / 100;
    });
  }, [volume]);

  return (
    <div className="flex items-center justify-center gap-4 py-4 px-4 bg-gray-900 border-t border-gray-800">
      <button
        onClick={onToggleMute}
        className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${
          isMuted
            ? 'bg-red-600 hover:bg-red-500'
            : 'bg-gray-700 hover:bg-gray-600'
        }`}
        title={isMuted ? 'Unmute' : 'Mute'}
      >
        {isMuted ? '🔇' : '🎤'} {isMuted ? 'Unmute' : 'Mute'}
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
          onChange={(e) => setVolume(Number(e.target.value))}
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
