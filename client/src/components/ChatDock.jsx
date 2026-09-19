// client/src/components/ChatDock.jsx
import ChatPanel from './ChatPanel';
import RoomChat from './RoomChat';

const isMobile = /android|mobi/i.test(navigator.userAgent);

function Badge({ count, color }) {
  // Always render the slot, even at zero. The chevron is centred by
  // `justify-center` on the group, so an absent badge would shift it up or
  // down; an invisible placeholder keeps the group symmetric and the chevron
  // centred in every state. `aria-hidden` keeps the empty slot out of the
  // accessibility tree.
  const shown = count > 0;
  return (
    <span
      aria-hidden={!shown}
      className={`min-w-[18px] h-[18px] px-1 rounded-full text-paper text-[10px] font-bold flex items-center justify-center ${shown ? color : 'opacity-0'}`}
    >
      {shown ? (count > 99 ? '99+' : count) : ''}
    </span>
  );
}

export default function ChatDock({
  open, activeTab, onOpen, onCollapse, onSelectTab,
  dmUnread, roomUnread,
  threads, unreadByPeer, participants, activePeer,
  onOpenThread, onBack, onSendDm, onStartNewDm, dmError,
  roomMessages, onSendRoom, roomError,
}) {
  // Collapsed: slim right-edge strip. The whole strip expands — not just the
  // chevron — and the chevron is centred with the badges either side, so it
  // stays centred at any viewport height.
  if (!open) {
    return (
      <div
        onClick={onOpen}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            // Without this, Space also runs its default scroll on the page
            // behind the dock, so opening the chat jolts the room underneath.
            e.preventDefault();
            onOpen();
          }
        }}
        aria-label="Open chat"
        className="absolute top-0 bottom-0 right-0 z-40 w-9 bg-ink2 border-l-4 border-line flex flex-col items-center justify-center gap-3 cursor-pointer"
      >
        <Badge count={dmUnread} color="bg-danger" />
        <span className="text-paper/70 text-lg">◀</span>
        <Badge count={roomUnread} color="bg-blaze" />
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
      <div className="flex items-center gap-1 px-3 py-2 border-b-2 border-line shrink-0">
        <button
          onClick={() => onSelectTab('dm')}
          className={`min-w-0 flex items-center gap-2 px-2 py-1 text-xs font-bold uppercase tracking-wider border-2 border-line transition-colors duration-100 ${activeTab === 'dm' ? 'bg-electric text-paper' : 'bg-ink text-paper/60 hover:text-paper'}`}
        >
          DMs<Badge count={dmUnread} color="bg-danger" />
        </button>
        <button
          onClick={() => onSelectTab('room')}
          className={`min-w-0 flex items-center gap-2 px-2 py-1 text-xs font-bold uppercase tracking-wider border-2 border-line transition-colors duration-100 ${activeTab === 'room' ? 'bg-electric text-paper' : 'bg-ink text-paper/60 hover:text-paper'}`}
        >
          Room<Badge count={roomUnread} color="bg-blaze" />
        </button>
        <button
          onClick={onCollapse}
          aria-label="Close chat"
          className="ml-auto shrink-0 flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-paper/70 hover:text-paper"
        >
          close <span>▶</span>
        </button>
      </div>

      {activeTab === 'dm' ? (
        <ChatPanel
          threads={threads}
          unreadByPeer={unreadByPeer}
          participants={participants}
          activePeer={activePeer}
          onOpenThread={onOpenThread}
          onBack={onBack}
          onSend={onSendDm}
          onStartNewDm={onStartNewDm}
          error={dmError}
        />
      ) : (
        <RoomChat messages={roomMessages} onSend={onSendRoom} error={roomError} />
      )}
    </div>
  );
}
