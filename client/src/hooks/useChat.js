import { useState, useRef, useCallback, useEffect } from 'react';
import { playSound } from '../sounds';

// Chat sounds live in ../sounds so they can be primed by the join tap, along
// with the join/leave sounds. They previously lived here, created lazily on the
// first message — which is exactly why they were silent on iOS: a lazy element
// has never been played inside a user gesture.

function nicknameFromToken(token) {
  try {
    // JWT payloads are base64url — normalize before atob (atob mishandles -/_)
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    // Decode as UTF-8 so non-ASCII nicknames survive (atob yields latin1).
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
    );
    return JSON.parse(json).nickname;
  } catch {
    return null;
  }
}

// Append a message to its thread, moving the thread to the front
// (most recent activity first).
function upsertIncoming(list, peerUid, nickname, message) {
  const rest = list.filter((t) => t.peerUid !== peerUid);
  const existing = list.find((t) => t.peerUid === peerUid);
  const thread = existing
    ? { ...existing, messages: [...existing.messages, message] }
    : { peerUid, nickname, messages: [message] };
  return [thread, ...rest];
}

export default function useChat({ sendJson, setChatHandler, token }) {
  const [roomMessages, setRoomMessages] = useState([]);
  const [threads, setThreads] = useState([]);
  const [unreadRoom, setUnreadRoom] = useState(0);
  const [unreadByPeer, setUnreadByPeer] = useState({});
  const [panelOpen, setPanelOpen] = useState(false);
  const [roomChatOpen, setRoomChatOpen] = useState(false);
  const [activePeer, setActivePeer] = useState(null);
  const [sendError, setSendError] = useState(null);

  // The WS message handler is registered once; it reads live state through
  // refs so it never sees stale closures.
  const roomMessagesRef = useRef([]);
  const threadsRef = useRef([]);
  const unreadRoomRef = useRef(0);
  const unreadByPeerRef = useRef({});
  const openRef = useRef({ room: false, peer: null });
  const panelOpenRef = useRef(false);
  const meRef = useRef(nicknameFromToken(token));

  const commitRoom = useCallback((next) => { roomMessagesRef.current = next; setRoomMessages(next); }, []);
  const commitThreads = useCallback((next) => { threadsRef.current = next; setThreads(next); }, []);
  const commitUnreadRoom = useCallback((next) => { unreadRoomRef.current = next; setUnreadRoom(next); }, []);
  const commitUnreadByPeer = useCallback((next) => { unreadByPeerRef.current = next; setUnreadByPeer(next); }, []);

  // ---- Incoming WS handling ----

  function handleChatState(msg) {
    const meNick = meRef.current;

    const deliveredIds = [];
    const newThreads = (msg.threads || []).map((t) => {
      const messages = (t.messages || []).map((m) => {
        const mine = m.from === meNick;
        if (!mine && !m.delivered_at) deliveredIds.push(m.id);
        return {
          id: m.id,
          nickname: m.from,
          mine,
          text: m.text,
          ticks: mine ? (m.read_at ? 2 : m.delivered_at ? 1 : 0) : 0,
        };
      });
      return { peerUid: t.peerUid, nickname: t.nickname, messages: messages.reverse() };
    });

    const wm = {};
    (msg.dmWatermarks || []).forEach((w) => { wm[w.peerUid] = w.lastMsgId; });
    const unread = {};
    for (const t of newThreads) {
      const last = wm[t.peerUid] || 0;
      const n = t.messages.filter((m) => !m.mine && m.id > last).length;
      if (n > 0) unread[t.peerUid] = n;
    }

    // The thread currently on screen is read by definition. A cold-start deep
    // link opens it before this frame arrives, so without this the count above
    // sticks non-zero over messages the user is looking at — nothing else
    // clears it: handleDmMessage's "already looking" branch sends dm-read but
    // never zeroes the client count, and chat-state is only sent at join.
    const openPeer = openRef.current.peer;
    if (openPeer != null && unread[openPeer]) {
      delete unread[openPeer];
      const t = newThreads.find((x) => x.peerUid === openPeer);
      const newest = t && t.messages[t.messages.length - 1];
      if (newest) sendJson({ type: 'dm-read', peer: openPeer, lastId: newest.id });
    }

    const roomMsgs = (msg.room || [])
      .map((m) => ({ id: m.id, nickname: m.nickname, mine: m.nickname === meNick, text: m.text }))
      .reverse();
    const roomUnread = roomMsgs.filter((m) => !m.mine && m.id > (msg.roomWatermark || 0)).length;

    commitRoom(roomMsgs);
    commitThreads(newThreads);
    commitUnreadRoom(roomUnread);
    commitUnreadByPeer(unread);
    if (deliveredIds.length) sendJson({ type: 'dm-delivered', ids: deliveredIds });
  }

  function handleRoomChatMessage(msg) {
    const mine = msg.nickname === meRef.current;
    commitRoom([...roomMessagesRef.current, { id: msg.id, nickname: msg.nickname, mine, text: msg.text }]);
    if (mine) return;
    if (openRef.current.room) {
      sendJson({ type: 'room-read', lastId: msg.id });
    } else {
      commitUnreadRoom(unreadRoomRef.current + 1);
      playSound('room');
    }
  }

  function handleDmMessage(msg) {
    const m = { id: msg.id, nickname: msg.from, mine: false, text: msg.text, ticks: 0 };
    commitThreads(upsertIncoming(threadsRef.current, msg.from_uid, msg.from, m));
    sendJson({ type: 'dm-delivered', ids: [msg.id] });
    if (openRef.current.peer === msg.from_uid) {
      sendJson({ type: 'dm-read', peer: msg.from_uid, lastId: msg.id });
      // Already looking at this thread — a softer "you're in the chat" tone
      // rather than the attention-grabbing one used for a thread you're not
      // watching.
      playSound('inchat');
    } else {
      commitUnreadByPeer({
        ...unreadByPeerRef.current,
        [msg.from_uid]: (unreadByPeerRef.current[msg.from_uid] || 0) + 1,
      });
      playSound('dm');
    }
  }

  function handleDmSent(msg) {
    const m = { id: msg.id, nickname: meRef.current, mine: true, text: msg.text, ticks: 0 };
    commitThreads(upsertIncoming(threadsRef.current, msg.to_uid, msg.to, m));
  }

  function handleDmDelivered(msg) {
    const ids = new Set(msg.ids || []);
    if (!ids.size) return;
    let changed = false;
    const list = threadsRef.current.map((t) => {
      let tChanged = false;
      const messages = t.messages.map((m) => {
        if (m.mine && ids.has(m.id) && m.ticks < 1) { tChanged = true; return { ...m, ticks: 1 }; }
        return m;
      });
      if (tChanged) { changed = true; return { ...t, messages }; }
      return t;
    });
    if (changed) commitThreads(list);
  }

  function handleDmRead(msg) {
    let changed = false;
    const list = threadsRef.current.map((t) => {
      if (t.peerUid !== msg.peer) return t;
      let tChanged = false;
      const messages = t.messages.map((m) => {
        if (m.mine && m.id <= msg.lastId && m.ticks < 2) { tChanged = true; return { ...m, ticks: 2 }; }
        return m;
      });
      if (tChanged) { changed = true; return { ...t, messages }; }
      return t;
    });
    if (changed) commitThreads(list);
  }

  useEffect(() => {
    const unregister = setChatHandler((msg) => {
      switch (msg.type) {
        case 'chat-state': handleChatState(msg); break;
        case 'room-chat-message': handleRoomChatMessage(msg); break;
        case 'dm-message': handleDmMessage(msg); break;
        case 'dm-sent': handleDmSent(msg); break;
        case 'dm-delivered': handleDmDelivered(msg); break;
        case 'dm-read': handleDmRead(msg); break;
        case 'chat-error': setSendError(msg.message); break;
        default: break;
      }
    });
    return () => { if (unregister) unregister(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendJson, setChatHandler]);

  // ---- UI actions ----

  const openThread = useCallback((peerUid) => {
    openRef.current.peer = peerUid;
    setActivePeer(peerUid);
    const t = threadsRef.current.find((x) => x.peerUid === peerUid);
    if (t) {
      commitUnreadByPeer({ ...unreadByPeerRef.current, [peerUid]: 0 });
      const lastMsg = t.messages[t.messages.length - 1];
      if (lastMsg && !lastMsg.mine) {
        sendJson({ type: 'dm-read', peer: peerUid, lastId: lastMsg.id });
      }
    }
  }, [sendJson, commitUnreadByPeer]);

  const backToList = useCallback(() => {
    openRef.current.peer = null;
    setActivePeer(null);
  }, []);

  const togglePanel = useCallback(() => {
    const next = !panelOpenRef.current;
    panelOpenRef.current = next;
    setPanelOpen(next);
    // Opening lands on the thread list; closing drops the open thread too.
    // A peer's DM arriving while the panel is closed must then count as
    // unread (and must NOT be read-ACKed — that would advance the server
    // watermark and permanently swallow the unread).
    openRef.current.peer = null;
    setActivePeer(null);
  }, []);

  // Distinct from togglePanel: a notification tap must OPEN the panel, never
  // close it because it happened to be open already.
  const openPanel = useCallback(() => {
    if (panelOpenRef.current) return;
    panelOpenRef.current = true;
    setPanelOpen(true);
  }, []);

  // The room tab's active state. This is the room read watermark, so it has two
  // halves — see the spec §7. While active, arriving room messages are marked
  // read (in handleRoomChatMessage, which reads openRef.current.room). On
  // activation, anything that piled up while the tab was closed is cleared here.
  const setRoomChatActive = useCallback((active) => {
    if (openRef.current.room === active) return;
    openRef.current.room = active;
    setRoomChatOpen(active);
    if (active && unreadRoomRef.current > 0) {
      commitUnreadRoom(0);
      const msgs = roomMessagesRef.current;
      const last = msgs[msgs.length - 1];
      if (last && !last.mine) sendJson({ type: 'room-read', lastId: last.id });
    }
  }, [sendJson, commitUnreadRoom]);

  const sendRoomChat = useCallback((text) => {
    const t = (text || '').trim();
    if (!t) return;
    setSendError(null);
    sendJson({ type: 'room-chat', text: t });
  }, [sendJson]);

  const sendDm = useCallback((peerUid, text) => {
    const t = (text || '').trim();
    if (!t) return;
    const thread = threadsRef.current.find((x) => x.peerUid === peerUid);
    if (!thread) return;
    setSendError(null);
    sendJson({ type: 'dm-send', to: thread.nickname, text: t });
  }, [sendJson]);

  const startNewDm = useCallback((participant) => {
    const existing = threadsRef.current.find((t) => t.peerUid === participant.uid);
    if (existing) {
      openThread(participant.uid);
      return;
    }
    commitThreads([
      { peerUid: participant.uid, nickname: participant.nickname, messages: [] },
      ...threadsRef.current,
    ]);
    openThread(participant.uid);
  }, [openThread, commitThreads]);

  const totalUnread = unreadRoom + Object.values(unreadByPeer).reduce((a, b) => a + b, 0);

  // DM-only. The DM panel used to be handed `totalUnread`, which adds room
  // messages — so a room message incremented the DM badge too.
  const dmUnread = Object.values(unreadByPeer).reduce((a, b) => a + b, 0);

  return {
    roomMessages,
    threads,
    unreadRoom,
    unreadByPeer,
    totalUnread,
    dmUnread,
    panelOpen,
    roomChatOpen,
    activePeer,
    sendError,
    togglePanel,
    openPanel,
    setRoomChatActive,
    openThread,
    backToList,
    sendRoomChat,
    sendDm,
    startNewDm,
  };
}
