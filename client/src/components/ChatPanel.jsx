// client/src/components/ChatPanel.jsx
import { useState, useEffect, useRef } from 'react';
import ChatMessage from './ChatMessage';
import { userColor } from '../utils/userColor';

const isMobile = /android|mobi/i.test(navigator.userAgent);

export default function ChatPanel({
  open, onToggle, threads, unreadByPeer, totalUnread,
  participants, activePeer, onOpenThread, onBack, onSend, onStartNewDm, error,
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [text, setText] = useState('');
  const listRef = useRef(null);

  const activeThread = threads.find((t) => t.peerUid === activePeer) || null;

  // Auto-scroll the open thread to its newest message.
  useEffect(() => {
    if (activeThread && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [activeThread, activeThread ? activeThread.messages.length : 0]);

  function submit() {
    const t = text.trim();
    if (!t || !activeThread) return;
    onSend(activeThread.peerUid, t);
    setText('');
  }

  // Collapsed: slim right-edge tab with the chevron + total unread badge.
  if (!open) {
    return (
      <div className="absolute top-0 bottom-0 right-0 z-40 w-9 bg-ink2 border-l-4 border-line flex flex-col items-center justify-between py-2">
        <button
          onClick={onToggle}
          aria-label="Open messages"
          className="w-8 h-8 flex items-center justify-center text-paper/70 hover:text-paper"
        >
          <span>◀</span>
        </button>
        {totalUnread > 0 && (
          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-danger text-paper text-[10px] font-bold flex items-center justify-center">
            {totalUnread > 99 ? '99+' : totalUnread}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      className={
        isMobile
          ? 'absolute inset-0 z-40 bg-ink2 border-l-4 border-line flex flex-col'
          : 'absolute top-0 bottom-0 right-0 z-40 bg-ink2 border-l-4 border-line flex flex-col w-[20%] min-w-[260px] max-w-[340px]'
      }
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b-2 border-line shrink-0">
        {activeThread ? (
          <>
            <button onClick={onBack} className="w-8 h-8 flex items-center justify-center text-paper/70 hover:text-paper" aria-label="Back to conversations">◀</button>
            <span className="text-sm font-bold uppercase tracking-wider text-paper truncate">{activeThread.nickname}</span>
          </>
        ) : (
          <>
            <span className="text-xs font-bold uppercase tracking-wider text-paper/80">Messages</span>
            <button
              onClick={() => setPickerOpen((v) => !v)}
              className="w-8 h-8 flex items-center justify-center text-paper/70 hover:text-paper"
              aria-label="New conversation"
            >
              ＋
            </button>
          </>
        )}
        <button onClick={onToggle} className="ml-auto w-8 h-8 flex items-center justify-center text-paper/70 hover:text-paper" aria-label="Close messages">
          <span>▶</span>
        </button>
      </div>

      {activeThread ? (
        <>
          <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-2">
            {activeThread.messages.length === 0 ? (
              <p className="text-xs text-paper/40 uppercase tracking-widest text-center py-4">Say hi 👋</p>
            ) : (
              activeThread.messages.map((m) => (
                <ChatMessage
                  key={m.id}
                  nickname={m.nickname}
                  text={m.text}
                  mine={m.mine}
                  color={userColor(m.nickname)}
                  ticks={m.mine ? m.ticks : null}
                />
              ))
            )}
          </div>
          {error && <p className="text-[11px] text-danger px-3 pb-1">{error}</p>}
          <form className="flex gap-2 px-3 py-2 border-t-2 border-line shrink-0" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={1000}
              placeholder={`Message ${activeThread.nickname}...`}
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
        </>
      ) : (
        <div className="flex-1 overflow-y-auto">
          {pickerOpen && (
            <div className="border-b-2 border-line p-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-paper/50 px-1 pb-1">Start a conversation</p>
              {participants.length === 0 ? (
                <p className="text-xs text-paper/40 px-1 py-2">No one else in the room</p>
              ) : (
                participants.map((p) => (
                  <button
                    key={p.nickname}
                    onClick={() => { setPickerOpen(false); onStartNewDm(p); }}
                    className="w-full flex items-center gap-2 px-2 py-1.5 text-left text-sm text-paper hover:bg-ink"
                  >
                    <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: userColor(p.nickname) }} />
                    <span className="truncate">{p.nickname}</span>
                  </button>
                ))
              )}
            </div>
          )}
          {threads.length === 0 ? (
            <p className="text-xs text-paper/40 uppercase tracking-widest text-center py-6 px-3">No conversations yet</p>
          ) : (
            threads.map((t) => {
              const unread = unreadByPeer[t.peerUid] || 0;
              const last = t.messages[t.messages.length - 1];
              return (
                <button
                  key={t.peerUid}
                  onClick={() => onOpenThread(t.peerUid)}
                  className="w-full flex items-center gap-2 px-3 py-2.5 text-left border-b border-line/50 hover:bg-ink"
                >
                  <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: userColor(t.nickname) }} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-bold text-paper truncate">{t.nickname}</span>
                    {last && (
                      <span className={`block text-xs truncate ${last.mine ? 'text-paper/40' : 'text-paper/60'}`}>
                        {last.mine ? 'You: ' : ''}{last.text}
                      </span>
                    )}
                  </span>
                  {unread > 0 && (
                    <span className="shrink-0 min-w-[18px] h-[18px] px-1 rounded-full bg-danger text-paper text-[10px] font-bold flex items-center justify-center">
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
