// Short UI sounds (chat, join/leave). One shared <audio> per kind so repeated
// plays don't stack elements.
//
// iOS Safari refuses HTMLAudioElement.play() unless the element has been played
// inside a real user-gesture handler. Chrome is lenient — it grants the page
// autoplay permission after any interaction (sticky activation) — so playing
// from a WebSocket handler worked there and was silent on iPhone, with the
// rejection swallowed by a .catch and nothing in the console.
//
// Two consequences shape this module:
//   1. Elements are created EAGERLY, at import time. unlockAudio() can only
//      prime elements that already exist when the user taps Join — creating
//      them lazily on first message (as this code used to) is too late, even
//      though the tap happened first.
//   2. unlockAudio() must be called SYNCHRONOUSLY inside the gesture handler,
//      before any await. JoinForm's login fetch is an await, so priming after
//      it would fall outside the gesture and be ignored.
//
// Cache busting: the mp3s live in public/, so Vite copies them verbatim and the
// URL is identical on every build. Cloudflare (and the browser) then keep
// serving the pre-deploy bytes for the whole cache TTL, while the JS bundle
// updates instantly because its filename carries a content hash. Appending the
// build version makes the URL change per deploy, same as the bundle name does.
// nginx ignores the query string, so the file still resolves normally.

const SOURCES = {
  room: 'assets/msg_received.mp3',
  dm: 'assets/msg_received_DM.mp3',
  inchat: 'assets/inchat_message_received.mp3',
  join: 'assets/join_chat.mp3',
  leave: 'assets/exit_chat.mp3',
};

const elements = new Map();
const VERSION = __APP_VERSION__;

for (const [key, src] of Object.entries(SOURCES)) {
  const el = new Audio();
  // Order matters: `muted` must be set BEFORE `src` for iOS to treat this
  // element as one it may play without a blip. Priming audibly would fire
  // every sound at once on join.
  el.muted = true;
  el.playsInline = true;
  el.preload = 'auto';
  el.src = `${import.meta.env.BASE_URL}${src}?v=${VERSION}`;
  elements.set(key, el);
}

const VOLUME_KEY = 'shitcord_sound_volume';

// Read fresh each time rather than cached at import, so two tabs of the app
// don't disagree about the setting.
export function getSoundVolume() {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (raw === null) return 100;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 100;
  } catch {
    return 100;   // private mode / storage disabled
  }
}

export function setSoundVolume(percent) {
  const v = Math.min(100, Math.max(0, Math.round(Number(percent) || 0)));
  try {
    localStorage.setItem(VOLUME_KEY, String(v));
  } catch { /* private mode — the setting just won't persist */ }
}

// Play a registered sound. Safe from anywhere — including a WebSocket handler —
// once unlockAudio() has run.
export function playSound(key) {
  const el = elements.get(key);
  if (!el) return;
  try {
    el.volume = getSoundVolume() / 100;
    el.muted = false;
    el.currentTime = 0;
  } catch {
    // Metadata not loaded yet — currentTime isn't settable. play() below still
    // applies; the sound just starts from wherever the element is.
  }
  el.play().catch(() => { /* still locked, or the file failed to decode */ });
}

// Prime every element for later programmatic playback. Call SYNCHRONOUSLY from
// a user-gesture handler and before any await — the play() calls must be issued
// inside the gesture itself for iOS to honour them.
export function unlockAudio() {
  for (const el of elements.values()) {
    try {
      // Deliberately not awaited: awaiting would return control to the event
      // loop and put the remaining play() calls outside the gesture.
      const started = el.play();
      const release = () => {
        try {
          el.pause();
          el.currentTime = 0;
        } catch { /* ignore */ }
        el.muted = false;
      };
      if (started && typeof started.then === 'function') {
        started.then(release).catch(() => { el.muted = false; });
      } else {
        release();
      }
    } catch {
      el.muted = false;
    }
  }
}
