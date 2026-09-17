// client/src/components/RoomChat.jsx
import { useState, useEffect, useRef } from 'react';
import ChatMessage from './ChatMessage';
import { userColor } from '../utils/userColor';

export default function RoomChat({ open, onToggle, messages, unreadCount, onSend, error }) {
  const [text, setText] = useState('');
  const listRef = useRef(null);

  // Keep the list scrolled to the newest message while open.
  useEffect(() => {
    if (open && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [open, messages.length]);

  function submit() {
    const t = text.trim();
    if (!t) return;
    onSend(t);
    setText('');
  }

  return (
    <div className="shrink-0 border-t-4 border-line bg-ink2">
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-2 px-4 py-2 text-left"
        aria-expanded={open}
        aria-label="Toggle room chat"
      >
        <span className={`inline-block transition-transform duration-100 ${open ? 'rotate-90' : ''}`}>▶</span>
        <span className="text-xs font-bold uppercase tracking-wider text-paper/80">Room Chat</span>
        {unreadCount > 0 && (
          <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-danger text-paper text-[10px] font-bold flex items-center justify-center">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
      {open && (
        <div className="flex flex-col px-3 pb-3" style={{ maxHeight: '30vh' }}>
          <div ref={listRef} className="overflow-y-auto py-2">
            {messages.length === 0 ? (
              <p className="text-xs text-paper/40 uppercase tracking-widest text-center py-4">No messages yet</p>
            ) : (
              messages.map((m) => (
                <ChatMessage
                  key={m.id}
                  nickname={m.nickname}
                  text={m.text}
                  mine={m.mine}
                  color={userColor(m.nickname)}
                />
              ))
            )}
          </div>
          {error && <p className="text-[11px] text-danger px-1 pb-1">{error}</p>}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={1000}
              placeholder="Message the room..."
              className="flex-1 min-w-0 bg-ink border-2 border-line text-paper text-sm px-3 py-2 focus:outline-none focus:border-blaze"
            />
            <button
              type="submit"
              disabled={!text.trim()}
              className="px-4 py-2 bg-electric text-paper text-xs font-bold uppercase tracking-wider border-2 border-line shadow-brut-sm disabled:opacity-40 disabled:pointer-events-none active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
            >
              Send
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
