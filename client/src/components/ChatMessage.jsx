// client/src/components/ChatMessage.jsx
export default function ChatMessage({ nickname, text, mine, color, ticks = null }) {
  return (
    <div className={`flex flex-col ${mine ? 'items-end' : 'items-start'} mb-2`}>
      {!mine && (
        <span className="text-[10px] font-bold uppercase tracking-wider ml-1 mb-0.5" style={{ color }}>
          {nickname}
        </span>
      )}
      <div
        className={`max-w-[85%] px-3 py-1.5 text-sm border-2 border-line shadow-brut-sm break-words ${
          mine ? 'bg-ink2 text-paper' : 'bg-ink text-paper'
        }`}
        style={mine ? undefined : { borderLeftColor: color, borderLeftWidth: 4 }}
      >
        <span className="whitespace-pre-wrap">{text}</span>
        {mine && ticks !== null && (
          <span className="ml-2 text-[10px] text-paper/50 align-bottom">
            {ticks === 2 ? '✓✓' : ticks === 1 ? '✓' : ''}
          </span>
        )}
      </div>
    </div>
  );
}
