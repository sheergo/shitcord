import { useState, useRef, useCallback } from 'react';

export default function ScreenShareViewer({ screenTrack, onVolumeChange }) {
  const [volume, setVolume] = useState(100);
  const containerRef = useRef(null);

  const handleVolumeChange = useCallback((value) => {
    setVolume(value);
    if (onVolumeChange) {
      onVolumeChange(value / 100);
    }
  }, [onVolumeChange]);

  const toggleFullscreen = useCallback(() => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      containerRef.current.requestFullscreen();
    }
  }, []);

  if (!screenTrack || !screenTrack.dataUrl) {
    return (
      <div className="flex-1 flex items-center justify-center bg-gray-900 rounded-lg m-4 border border-gray-800">
        <div className="text-center">
          <p className="text-5xl mb-3">{'📺'}</p>
          <p className="text-gray-500 text-sm">No one is sharing their screen</p>
        </div>
      </div>
    );
  }

  const showOverlay = screenTrack.hasAudio;

  return (
    <div ref={containerRef} className="flex-1 m-4 rounded-lg overflow-hidden bg-black border border-gray-800 relative group">
      <img
        src={screenTrack.dataUrl}
        alt="Screen share"
        className="w-full h-full object-contain"
      />

      {/* Overlay bar at bottom — visible on hover or when audio is active */}
      <div className={`absolute bottom-0 left-0 right-0 flex items-center gap-3 px-4 py-2 bg-black/70 transition-opacity ${showOverlay ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
        {/* Screen audio volume (only when sharing with audio) */}
        {showOverlay && (
          <div className="flex items-center gap-2" title="Screen audio volume">
            <span className="text-sm">{'🔊'}</span>
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="w-20 h-1 bg-gray-600 rounded-lg appearance-none cursor-pointer accent-indigo-500"
            />
          </div>
        )}

        {/* Spacer */}
        <div className="flex-1" />

        {/* Show who's sharing */}
        <span className="text-xs text-gray-400 truncate max-w-[120px]">{screenTrack.from}</span>

        {/* Fullscreen button */}
        <button
          onClick={toggleFullscreen}
          className="p-1.5 rounded hover:bg-white/20 transition-colors"
          title="Fullscreen"
        >
          <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
          </svg>
        </button>
      </div>
    </div>
  );
}
