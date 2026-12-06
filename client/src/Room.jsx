import { useCallback, useState, useRef, useMemo, useEffect } from 'react';
import useRoom from './hooks/useRoom';
import UserGrid from './components/UserGrid';
import ScreenView from './components/ScreenView';
import StreamPane from './components/StreamPane';
import BottomBar from './components/BottomBar';
import Lobby from './components/Lobby';
import StatsPanel from './StatsPanel';
import ChatDock from './components/ChatDock';
import SettingsMenu from './components/SettingsMenu';
import useChat from './hooks/useChat';
import { userColor } from './utils/userColor';
import { pushSupport, enablePush, syncExistingSubscription } from './push';
import { ENTER_PIP_EVENT } from './utils/events';

// The local user's nickname, from the JWT payload. This is the same technique
// useChat uses for its own identity (its helper is module-private), and it is
// the reliable marker here: the roster's `isLocal` entry is pruned by
// leaveVoice and only restored on the next roster snapshot, so a user sitting
// in the lobby after "Leave room" no longer has one to read.
function nicknameFromToken(token) {
  try {
    // JWT payloads are base64url — normalize before atob (atob mishandles -/_)
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    // Decode as UTF-8 so non-ASCII nicknames survive (atob yields latin1).
    return JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))),
    ).nickname;
  } catch {
    return null;
  }
}

export default function Room({ token, onLeave }) {
  const {
    participants, isMuted, toggleMute, connectionState, connectionError,
    inRoom, enterRoom, leaveVoice, endSession,
    roomError, notice, dismissNotice, online,
    screenTrack, isSharingScreen, startScreenShare, stopScreenShare,
    setRemoteVolume, isDeafened, toggleDeafen, setUserVolume, toggleUserMute, isUserMuted,
    getUserVolume, setScreenAudioVolume, audioLevels, voiceStats, screenStats,
    setScreenVideoHandler, setScreenAudioEnabled,
    sendJson, setChatHandler, pipActive, kickUser,
  } = useRoom(token);

  const chat = useChat({ sendJson, setChatHandler, token });

  const [viewingShare, setViewingShare] = useState(null);
  const [screenVol, setScreenVol] = useState(100);

  const participantsMerged = useMemo(() => {
    // Admins get a kick action on everyone who isn't themselves or an admin
    // (the server enforces the same rules; this only decides what to show).
    const iAmAdmin = !!participants.find((p) => p.isLocal)?.isAdmin;
    return participants.map((p) => ({
      ...p,
      color: userColor(p.nickname),
      audioLevel: audioLevels[p.nickname] ?? 0,
      isMuted: p.isLocal ? isMuted : (p.muted || isUserMuted(p.nickname)),
      isDeafened: p.isLocal ? isDeafened : false,
      canKick: iAmAdmin && !p.isLocal && !p.isAdmin,
    }));
  }, [participants, audioLevels, isMuted, isDeafened, isUserMuted]);

  // The hook keeps the local user in the roster in both states (the in-room
  // grid needs them there), but a lobby user is NOT in the room — the lobby
  // card, its count and its room-full gate must see only the occupants.
  const roomOccupants = participants.filter((p) => !p.isLocal);
  // The hook's online list holds every authenticated socket — us included. The
  // DM picker must not offer a conversation with ourselves: startNewDm would
  // build a self-thread whose every send the server rejects.
  const selfNickname = useMemo(() => nicknameFromToken(token), [token]);
  const otherOnline = online.filter((u) => u.nickname !== selfNickname);
  // The lobby card only needs the sharer's name; the flag itself rides on the
  // roster (server roster + screen-started/-stopped).
  const screenSharer = participants.find((p) => p.isSharing);
  const activeScreenShare = screenSharer ? { nickname: screenSharer.nickname } : null;

  const handleStreamPaneRef = useCallback((node) => {
    if (node?.canvas) {
      const canvas = node.canvas;
      const ctx = canvas.getContext('2d');
      setScreenVideoHandler({
        renderFrame(frame) {
          if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
            canvas.width = frame.displayWidth;
            canvas.height = frame.displayHeight;
          }
          ctx.drawImage(frame, 0, 0);
        },
        clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); },
      });
    }
  }, [setScreenVideoHandler]);

  const hasScreenShare = !!(viewingShare && screenTrack);

  const prevHasTrack = useRef(false);
  const hasTrack = !!screenTrack;
  if (!hasTrack && prevHasTrack.current && viewingShare) {
    setTimeout(() => { setViewingShare(null); setScreenAudioEnabled(false); }, 0);
  }
  prevHasTrack.current = hasTrack;

  const handleClickShare = useCallback((p) => {
    if (p.isSharing) { setViewingShare(p.nickname); setScreenAudioEnabled(true); }
  }, [setScreenAudioEnabled]);

  const handleCloseStream = useCallback(() => {
    setViewingShare(null); setScreenAudioEnabled(false);
  }, [setScreenAudioEnabled]);

  const handleShareScreen = useCallback(() => {
    isSharingScreen ? stopScreenShare() : startScreenShare();
  }, [isSharingScreen, startScreenShare, stopScreenShare]);

  // Full teardown — the error/disconnected screens' buttons and the settings
  // menu's "Log out" both leave the app entirely.
  const handleLogOut = useCallback(() => { endSession(); onLeave(); }, [endSession, onLeave]);
  // The bottom bar's Leave: drop the call, stay signed in in the lobby.
  const handleLeaveRoom = useCallback(() => { leaveVoice(); }, [leaveVoice]);
  const handleToggleMute = useCallback((p) => {
    p.isLocal ? toggleMute() : toggleUserMute(p.nickname);
  }, [toggleMute, toggleUserMute]);

  const handleKick = useCallback(async (p) => {
    if (!window.confirm(`Kick ${p.nickname} from the room?`)) return;
    try {
      await kickUser(p.uid);
    } catch (err) {
      window.alert(err.message || 'Kick failed');
    }
  }, [kickUser]);

  const handleSetUserVolume = useCallback((nickname, vol) => {
    setUserVolume(nickname, vol);
  }, [setUserVolume]);

  const [showStats, setShowStats] = useState(false);

  // Remembered for the session, not persisted — see the spec's persistence rules.
  const [chatTab, setChatTab] = useState('dm');

  const [pushState, setPushState] = useState(() => pushSupport());
  const [pushBusy, setPushBusy] = useState(false);
  // Whether the browser actually holds a subscription. The control is gated on
  // THIS, not on Notification.permission: a granted permission with nothing
  // behind it (a failed enable — e.g. the server has no VAPID key configured
  // yet) must leave the control on screen, because the grant is one-shot and
  // gating on permission would hide the control permanently.
  const [pushSubscribed, setPushSubscribed] = useState(null);
  // Blocked and "install first" both need to say something; a working prompt
  // needs no banner.
  const [showPushHint, setShowPushHint] = useState(() => {
    const s = pushSupport();
    return s === 'denied' || s === 'ios-install';
  });
  useEffect(() => {
    if (pushState !== 'ready') return;
    syncExistingSubscription(token).then(setPushSubscribed).catch(() => setPushSubscribed(false));
  }, [pushState, token]);

  // Re-derive support state after a tap, so an in-session denial shows its
  // banner at once rather than only after a reload.
  const refreshPushState = useCallback(() => {
    const next = pushSupport();
    setPushState(next);
    setShowPushHint(next === 'denied' || next === 'ios-install');
  }, []);

  const handleEnablePush = useCallback(async () => {
    setPushBusy(true);
    try {
      const ok = await enablePush(token);
      setPushSubscribed(ok);
    } catch {
      // Leave the control in place; the user can retry.
    } finally {
      refreshPushState();
      setPushBusy(false);
    }
  }, [token, refreshPushState]);

  // The room tab's active state drives the read watermark, so it must follow
  // the tab — including when the dock is closed, where no tab is active.
  useEffect(() => {
    chat.setRoomChatActive(chat.panelOpen && chatTab === 'room');
  }, [chat.panelOpen, chatTab, chat.setRoomChatActive]);

  // A notification tap can reach the app two ways: the worker opens
  // `/?dm=<uid>` when no window existed, or posts `open-dm` to an
  // already-open one. Both land on the same DM thread.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const dm = params.get('dm');
    if (!dm) return;
    const peerUid = Number(dm);
    if (!Number.isInteger(peerUid)) return;
    chat.openThread(peerUid);
    chat.openPanel();
    setChatTab('dm');
    // Strip it so a reload does not reopen the thread.
    params.delete('dm');
    const qs = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''));
  }, [chat.openThread, chat.openPanel]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    function onMessage(event) {
      const msg = event.data;
      if (!msg || msg.type !== 'open-dm') return;
      if (Number.isInteger(msg.peerUid)) {
        chat.openThread(msg.peerUid);
        chat.openPanel();
        setChatTab('dm');
      }
    }
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [chat.openThread, chat.openPanel]);

  // One-time warning for platforms without PiP: mobile browsers pause calls
  // when the tab is hidden, and there is no escape hatch there.
  const [showBgWarning, setShowBgWarning] = useState(false);
  // Android can keep the call alive in background via picture-in-picture.
  const canKeepAlivePiP =
    /android/i.test(navigator.userAgent) && document.pictureInPictureEnabled;
  const bgWarnedRef = useRef(false);
  // Dismissing the banner shouldn't make it nag; a fresh PiP entry resets
  // this so a later dismissal warns again.
  const [bgDismissed, setBgDismissed] = useState(false);
  useEffect(() => {
    if (canKeepAlivePiP) return; // PiP platforms are handled below
    // Other mobile: warn once after the first hide while in the room.
    // (Hiding while still connecting never rendered the banner before.)
    if (connectionState !== 'connected') return;
    // Connected no longer means in the call: a hide while sitting in the lobby
    // must not burn the one-time warning the call needs.
    if (!inRoom) return;
    function onVis() {
      if (document.visibilityState === 'hidden' && !bgWarnedRef.current) {
        bgWarnedRef.current = true;
        setShowBgWarning(true);
      }
    }
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [canKeepAlivePiP, connectionState, inRoom]);
  useEffect(() => {
    if (pipActive) setBgDismissed(false);
  }, [pipActive]);
  // PiP platforms: the keepalive window is entered automatically at join,
  // so the only time to speak up is when it isn't up — the user swiped it
  // away, or auto-entry was refused for lack of a gesture.
  const showPipWarning =
    canKeepAlivePiP && connectionState === 'connected' && !pipActive;
  const showBanner = !bgDismissed && (showPipWarning || showBgWarning);

  if (connectionState === 'connecting') {
    return (
      <div className="flex items-center justify-center h-full bg-ink p-4">
        <div className="text-center bg-ink2 border-4 border-line shadow-brut px-10 py-8">
          <div className="animate-spin text-4xl mb-4">⏳</div>
          <p className="text-sm font-bold uppercase tracking-widest text-paper/70">Connecting to room...</p>
        </div>
      </div>
    );
  }

  // Retrying on its own. Deliberately not the CALL INTERRUPTED screen: that
  // one offers a Rejoin button, and pressing it mid-retry would fight the
  // reconnect the user is already getting for free.
  if (connectionState === 'reconnecting') {
    return (
      <div className="flex items-center justify-center h-full bg-ink p-4">
        <div className="text-center max-w-sm bg-ink2 border-4 border-blaze shadow-brut px-10 py-8">
          <div className="animate-spin text-4xl mb-4">🔄</div>
          <p className="font-display text-lg text-blaze mb-2">RECONNECTING</p>
          <p className="text-paper/60 text-sm">
            The connection dropped. The call comes back on its own — no need to do anything.
          </p>
        </div>
      </div>
    );
  }

  if (connectionState === 'error') {
    return (
      <div className="flex items-center justify-center h-full bg-ink p-4">
        <div className="text-center max-w-sm bg-ink2 border-4 border-danger shadow-brut p-8">
          <p className="font-display text-lg text-danger mb-2">CONNECTION FAILED</p>
          <p className="text-paper/60 text-sm mb-6">{connectionError}</p>
          <button onClick={handleLogOut} className="px-6 py-2.5 bg-electric text-paper font-bold uppercase tracking-wider border-4 border-line shadow-brut-sm active:translate-x-1 active:translate-y-1 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2">
            Back to login
          </button>
        </div>
      </div>
    );
  }

  if (connectionState === 'disconnected') {
    return (
      <div className="flex items-center justify-center h-full bg-ink p-4">
        <div className="text-center max-w-sm bg-ink2 border-4 border-blaze shadow-brut p-8">
          <p className="font-display text-lg text-blaze mb-2">CALL INTERRUPTED</p>
          <p className="text-paper/60 text-sm mb-6">
            The connection dropped — likely because this tab was in the background.
            Mobile browsers pause calls while hidden; keep this tab open during calls.
          </p>
          <button onClick={handleLogOut} className="px-6 py-2.5 bg-electric text-paper font-bold uppercase tracking-wider border-4 border-line shadow-brut-sm active:translate-x-1 active:translate-y-1 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2">
            Rejoin room
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-ink">
      {inRoom && showBanner && (
        <div className="flex items-center justify-between gap-3 bg-blaze text-ink border-b-4 border-line px-4 py-2">
          <p className="text-xs sm:text-sm font-bold uppercase tracking-wide leading-snug">
            {showPipWarning
              ? '⚠️ The floating window is what keeps your mic alive in the background — restore it and the call survives leaving the app.'
              : '⚠️ Mobile browsers pause your mic & audio when this app is in the background — keep this tab open.'}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            {showPipWarning && (
              <button
                onClick={() =>
                  document.dispatchEvent(new CustomEvent(ENTER_PIP_EVENT))
                }
                className="px-2.5 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink text-paper border-2 border-line shadow-brut-sm active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
              >
                📌 Restore
              </button>
            )}
            <button
              onClick={() => { setShowBgWarning(false); setBgDismissed(true); }}
              className="shrink-0 w-9 h-9 flex items-center justify-center bg-ink text-paper border-2 border-line shadow-brut-sm active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
              aria-label="Dismiss"
            >
              ✕
            </button>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between px-4 py-3 bg-ink2 border-b-4 border-line">
        <div className="flex items-center gap-3">
          <span className="font-display text-lg sm:text-xl text-paper">💩 SHITCORD</span>
        </div>
        <div className="flex items-center gap-2">
          {inRoom && hasScreenShare && (
            <button onClick={handleCloseStream} className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm hover:border-blaze hover:text-blaze active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2">
              ✕ Close stream
            </button>
          )}
          {/* Stats are call-only (spec §4): the lobby gets no toggle, so no
              handler there. SettingsMenu omits the button when it is absent. */}
          <SettingsMenu
            showStats={showStats}
            onToggleStats={inRoom ? () => setShowStats((v) => !v) : null}
            pushApplicable={pushState === 'ready' && pushSubscribed === false}
            pushBusy={pushBusy}
            onEnablePush={handleEnablePush}
            onLogOut={handleLogOut}
          />
        </div>
      </div>

      {showPushHint && (pushState === 'ios-install' || pushState === 'denied') && (
        <div className="flex items-center justify-between gap-3 bg-ink2 border-b-4 border-line px-4 py-2">
          <p className="text-xs font-bold uppercase tracking-wide leading-snug text-paper/70">
            {pushState === 'ios-install'
              ? '📲 iPhone needs SHITCORD on your Home Screen before it can notify you — tap Share, then Add to Home Screen.'
              : '🔕 Notifications are blocked for this site. Enable them in your browser settings, then reload.'}
          </p>
          <button
            onClick={() => setShowPushHint(false)}
            className="shrink-0 w-9 h-9 flex items-center justify-center bg-ink text-paper border-2 border-line shadow-brut-sm active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      <div className="relative flex-1 min-h-0 overflow-hidden flex flex-col">
        {inRoom ? (
          hasScreenShare ? (
            <ScreenView
              participants={participantsMerged}
              onToggleMute={handleToggleMute}
              onToggleDeafen={toggleDeafen}
              onSetUserVolume={handleSetUserVolume}
              onToggleUserMute={toggleUserMute}
              isUserMuted={isUserMuted}
              getUserVolume={getUserVolume}
              onToggleShare={handleClickShare}
              onKick={handleKick}
              screenAudioVolume={screenVol}
              onScreenAudioVolumeChange={(v) => { setScreenVol(v); setScreenAudioVolume(v / 100); }}
            >
              <StreamPane ref={handleStreamPaneRef} dataUrl={screenTrack?.dataUrl || null} />
            </ScreenView>
          ) : (
            <UserGrid
              participants={participantsMerged}
              onToggleMute={handleToggleMute}
              onToggleDeafen={toggleDeafen}
              onSetUserVolume={handleSetUserVolume}
              onToggleUserMute={toggleUserMute}
              isUserMuted={isUserMuted}
              getUserVolume={getUserVolume}
              onClickShare={handleClickShare}
              onKick={handleKick}
            />
          )
        ) : (
          <Lobby
            participants={roomOccupants}
            maxParticipants={5}
            screenShare={activeScreenShare}
            roomError={roomError}
            notice={notice}
            onJoin={enterRoom}
            onDismissNotice={dismissNotice}
          />
        )}

        <ChatDock
          open={chat.panelOpen}
          activeTab={chatTab}
          onOpen={chat.openPanel}
          onCollapse={chat.togglePanel}
          onSelectTab={setChatTab}
          dmUnread={chat.dmUnread}
          roomUnread={chat.unreadRoom}
          threads={chat.threads}
          unreadByPeer={chat.unreadByPeer}
          participants={otherOnline}
          activePeer={chat.activePeer}
          onOpenThread={chat.openThread}
          onBack={chat.backToList}
          onSendDm={chat.sendDm}
          onStartNewDm={chat.startNewDm}
          dmError={chat.sendError}
          roomMessages={chat.roomMessages}
          onSendRoom={chat.sendRoomChat}
          roomError={chat.sendError}
        />
      </div>

      {inRoom && (
        <BottomBar
          isMuted={isMuted} isDeafened={isDeafened} isSharing={isSharingScreen}
          onToggleMute={toggleMute} onToggleDeafen={toggleDeafen}
          onShareScreen={handleShareScreen} onLeave={handleLeaveRoom}
          onVolumeChange={(g) => setRemoteVolume(g)}
        />
      )}

      <div className="fixed bottom-1 left-2 z-50 pointer-events-none">
        <span className="text-[10px] text-paper/30 select-none font-mono">{__APP_VERSION__}</span>
      </div>

      <StatsPanel voiceStats={voiceStats} screenStats={screenStats}
        visible={inRoom && showStats} onToggle={() => setShowStats((v) => !v)} />
    </div>
  );
}
