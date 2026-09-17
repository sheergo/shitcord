import { useCallback, useState, useRef, useMemo, useEffect } from 'react';
import useRoom from './hooks/useRoom';
import UserGrid from './components/UserGrid';
import ScreenView from './components/ScreenView';
import StreamPane from './components/StreamPane';
import BottomBar from './components/BottomBar';
import StatsPanel from './StatsPanel';
import RoomChat from './components/RoomChat';
import ChatPanel from './components/ChatPanel';
import useChat from './hooks/useChat';
import { userColor } from './utils/userColor';

export default function Room({ token, onLeave }) {
  const {
    participants, isMuted, toggleMute, connectionState, connectionError,
    leaveRoom, screenTrack, isSharingScreen, startScreenShare, stopScreenShare,
    setRemoteVolume, isDeafened, toggleDeafen, setUserVolume, toggleUserMute, isUserMuted,
    getUserVolume, setScreenAudioVolume, audioLevels, voiceStats, screenStats,
    setScreenVideoHandler, setScreenAudioEnabled,
    sendJson, setChatHandler,
  } = useRoom(token);

  const chat = useChat({ sendJson, setChatHandler, token });

  const [viewingShare, setViewingShare] = useState(null);
  const [screenVol, setScreenVol] = useState(100);

  const participantsMerged = useMemo(() => {
    return participants.map((p) => ({
      ...p,
      color: userColor(p.nickname),
      audioLevel: audioLevels[p.nickname] ?? 0,
      isMuted: p.isLocal ? isMuted : (p.muted || isUserMuted(p.nickname)),
      isDeafened: p.isLocal ? isDeafened : false,
    }));
  }, [participants, audioLevels, isMuted, isDeafened, isUserMuted]);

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

  const handleLeave = useCallback(() => { leaveRoom(); onLeave(); }, [leaveRoom, onLeave]);
  const handleToggleMute = useCallback((p) => {
    p.isLocal ? toggleMute() : toggleUserMute(p.nickname);
  }, [toggleMute, toggleUserMute]);

  const handleSetUserVolume = useCallback((nickname, vol) => {
    setUserVolume(nickname, vol);
  }, [setUserVolume]);

  const [showStats, setShowStats] = useState(false);

  // One-time warning: mobile browsers pause calls when the tab is hidden.
  const [showBgWarning, setShowBgWarning] = useState(false);
  // Android can keep the call alive in background via picture-in-picture.
  const canKeepAlivePiP =
    /android/i.test(navigator.userAgent) && document.pictureInPictureEnabled;
  const bgWarnedRef = useRef(false);
  useEffect(() => {
    // Android + PiP: show the banner proactively once the room connects,
    // so the keep-call-alive button is available before locking the screen.
    if (canKeepAlivePiP && connectionState === 'connected') {
      setShowBgWarning(true);
      return;
    }
    // Other mobile: warn once after the first hide while in the room.
    // (Hiding while still connecting never rendered the banner before.)
    if (connectionState !== 'connected') return;
    function onVis() {
      if (document.visibilityState === 'hidden' && !bgWarnedRef.current) {
        bgWarnedRef.current = true;
        setShowBgWarning(true);
      }
    }
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [canKeepAlivePiP, connectionState]);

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

  if (connectionState === 'error') {
    return (
      <div className="flex items-center justify-center h-full bg-ink p-4">
        <div className="text-center max-w-sm bg-ink2 border-4 border-danger shadow-brut p-8">
          <p className="font-display text-lg text-danger mb-2">CONNECTION FAILED</p>
          <p className="text-paper/60 text-sm mb-6">{connectionError}</p>
          <button onClick={handleLeave} className="px-6 py-2.5 bg-electric text-paper font-bold uppercase tracking-wider border-4 border-line shadow-brut-sm active:translate-x-1 active:translate-y-1 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2">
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
          <button onClick={handleLeave} className="px-6 py-2.5 bg-electric text-paper font-bold uppercase tracking-wider border-4 border-line shadow-brut-sm active:translate-x-1 active:translate-y-1 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2">
            Rejoin room
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-ink">
      {showBgWarning && (
        <div className="flex items-center justify-between gap-3 bg-blaze text-ink border-b-4 border-line px-4 py-2">
          <p className="text-xs sm:text-sm font-bold uppercase tracking-wide leading-snug">
            ⚠️ Mobile browsers pause your mic &amp; audio when this app is in the
            background —{' '}
            {canKeepAlivePiP
              ? 'tap 📌 Keep call alive, then lock the screen.'
              : 'keep this tab open.'}{' '}
            The screen stays awake during calls.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            {canKeepAlivePiP && (
              <button
                onClick={() =>
                  document.dispatchEvent(new CustomEvent('voxroom-enter-pip'))
                }
                className="px-2.5 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink text-paper border-2 border-line shadow-brut-sm active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
              >
                📌 Keep call alive
              </button>
            )}
            <button
              onClick={() => setShowBgWarning(false)}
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
          <span className="text-xs sm:text-sm font-bold uppercase tracking-wider border-2 border-line bg-ink text-paper/70 px-2 py-1">
            {participants.length} online
          </span>
        </div>
        <div className="flex items-center gap-2">
          {hasScreenShare && (
            <button onClick={handleCloseStream} className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm hover:border-blaze hover:text-blaze active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2">
              ✕ Close stream
            </button>
          )}
          <button
            onClick={() => setShowStats((v) => !v)}
            className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm hover:border-blaze hover:text-blaze active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100 focus-visible:outline focus-visible:outline-4 focus-visible:outline-blaze focus-visible:outline-offset-2"
            title={showStats ? 'Hide stats' : 'Show stats'}
            aria-pressed={showStats}
          >
            📊 Stats
          </button>
        </div>
      </div>

      <div className="relative flex-1 min-h-0 overflow-hidden flex flex-col">
        {hasScreenShare ? (
          <ScreenView
            participants={participantsMerged}
            onToggleMute={handleToggleMute}
            onToggleDeafen={toggleDeafen}
            onSetUserVolume={handleSetUserVolume}
            onToggleUserMute={toggleUserMute}
            isUserMuted={isUserMuted}
            getUserVolume={getUserVolume}
            onToggleShare={handleClickShare}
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
          />
        )}

        <ChatPanel
          open={chat.panelOpen}
          onToggle={chat.togglePanel}
          threads={chat.threads}
          unreadByPeer={chat.unreadByPeer}
          totalUnread={chat.totalUnread}
          participants={participantsMerged.filter((p) => !p.isLocal)}
          activePeer={chat.activePeer}
          onOpenThread={chat.openThread}
          onBack={chat.backToList}
          onSend={chat.sendDm}
          onStartNewDm={chat.startNewDm}
          error={chat.sendError}
        />
      </div>

      <RoomChat
        open={chat.roomChatOpen}
        onToggle={chat.toggleRoomChat}
        messages={chat.roomMessages}
        unreadCount={chat.unreadRoom}
        onSend={chat.sendRoomChat}
        error={chat.sendError}
      />

      <BottomBar
        isMuted={isMuted} isDeafened={isDeafened} isSharing={isSharingScreen}
        onToggleMute={toggleMute} onToggleDeafen={toggleDeafen}
        onShareScreen={handleShareScreen} onLeave={handleLeave}
        onVolumeChange={(g) => setRemoteVolume(g)}
      />

      <div className="fixed bottom-1 left-2 z-50 pointer-events-none">
        <span className="text-[10px] text-paper/30 select-none font-mono">{__APP_VERSION__}</span>
      </div>

      <StatsPanel voiceStats={voiceStats} screenStats={screenStats}
        visible={showStats} onToggle={() => setShowStats((v) => !v)} />
    </div>
  );
}
