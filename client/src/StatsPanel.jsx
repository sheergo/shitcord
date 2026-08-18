export default function StatsPanel({ voiceStats, screenStats, visible, onToggle }) {
  if (!visible) {
    return (
      <button
        onClick={onToggle}
        className="fixed bottom-10 right-2 z-50 w-9 h-9 flex items-center justify-center bg-ink2/90 border-2 border-line text-paper/50 hover:text-paper shadow-brut-sm transition-colors focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze"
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
      <div className="fixed bottom-4 right-4 z-50 w-64 bg-ink2 border-2 border-line shadow-brut p-3 text-xs font-mono">
        <div className="flex items-center justify-between mb-2">
          <span className="font-bold uppercase tracking-wider text-paper">Stats</span>
          <button
            onClick={onToggle}
            className="text-paper/50 hover:text-danger text-sm leading-none focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze"
          >
            {'×'}
          </button>
        </div>

        {/* Voice stats */}
        <div className="mb-3">
          <div className="text-paper/50 uppercase tracking-wider text-[10px] font-bold mb-1">Voice</div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-paper/60">
            <span>Packets</span>
            <span className="text-right text-paper">{voiceStats.packets.toLocaleString()}</span>
            <span>KB/s</span>
            <span className="text-right text-paper">{voiceStats.kbps}</span>
            <span>Total</span>
            <span className="text-right text-paper">{voiceStats.totalMB} MB</span>
          </div>
        </div>

        {/* Screen stats */}
        <div>
          <div className="text-paper/50 uppercase tracking-wider text-[10px] font-bold mb-1">Screen</div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-paper/60">
            <span>Packets</span>
            <span className="text-right text-paper">{screenStats.packets.toLocaleString()}</span>
            <span>FPS</span>
            <span className="text-right text-paper">{screenStats.fps}</span>
            <span>KB/s</span>
            <span className="text-right text-paper">{screenStats.kbps}</span>
            <span>Total</span>
            <span className="text-right text-paper">{screenStats.totalMB} MB</span>
          </div>
        </div>
      </div>
    </>
  );
}
