export default function StatsPanel({ voiceStats, screenStats, visible, onToggle }) {
  if (!visible) {
    return (
      <button
        onClick={onToggle}
        className="fixed bottom-10 right-2 z-50 px-2 py-1 text-[10px] bg-gray-800/80 text-gray-500 rounded hover:bg-gray-700/80 hover:text-gray-300 transition-colors"
        title="Show stats"
      >
        {'📊'}
      </button>
    );
  }

  return (
    <>
      {/* Backdrop click to close */}
      <div className="fixed inset-0 z-40" onClick={onToggle} />

      {/* Stats panel */}
      <div className="fixed bottom-4 right-4 z-50 w-56 bg-gray-900/95 border border-gray-700 rounded-lg shadow-xl p-3 text-xs">
        <div className="flex items-center justify-between mb-2">
          <span className="font-semibold text-gray-300">Stats</span>
          <button
            onClick={onToggle}
            className="text-gray-500 hover:text-gray-300 text-sm leading-none"
          >
            {'×'}
          </button>
        </div>

        {/* Voice stats */}
        <div className="mb-3">
          <div className="text-gray-500 uppercase tracking-wider text-[10px] mb-1">Voice</div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-gray-400">
            <span>Packets</span>
            <span className="text-right text-gray-200">{voiceStats.packets.toLocaleString()}</span>
            <span>KB/s</span>
            <span className="text-right text-gray-200">{voiceStats.kbps}</span>
            <span>Total</span>
            <span className="text-right text-gray-200">{voiceStats.totalMB} MB</span>
          </div>
        </div>

        {/* Screen stats */}
        <div>
          <div className="text-gray-500 uppercase tracking-wider text-[10px] mb-1">Screen</div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-gray-400">
            <span>Packets</span>
            <span className="text-right text-gray-200">{screenStats.packets.toLocaleString()}</span>
            <span>FPS</span>
            <span className="text-right text-gray-200">{screenStats.fps}</span>
            <span>KB/s</span>
            <span className="text-right text-gray-200">{screenStats.kbps}</span>
            <span>Total</span>
            <span className="text-right text-gray-200">{screenStats.totalMB} MB</span>
          </div>
        </div>
      </div>
    </>
  );
}
