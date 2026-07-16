export default function Controls({ isMuted, onToggleMute, onShareScreen, isSharing, onLeave }) {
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
