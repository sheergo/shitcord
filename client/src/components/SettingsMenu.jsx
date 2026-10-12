// client/src/components/SettingsMenu.jsx
import { useState, useEffect, useRef } from 'react';
import { getSoundVolume, setSoundVolume } from '../sounds';

export default function SettingsMenu({
  showStats, onToggleStats, pushApplicable, pushBusy, onEnablePush, onLogOut,
}) {
  const [open, setOpen] = useState(false);
  const [volume, setVolume] = useState(() => getSoundVolume());
  const rootRef = useRef(null);

  // Close on outside click and on Escape. pointerdown rather than click so the
  // menu is gone before any click handler underneath reacts.
  useEffect(() => {
    if (!open) return;
    function onDown(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    }
    function onKey(e) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-label="Settings"
        aria-expanded={open}
        className="px-3 py-1.5 text-xs font-bold uppercase tracking-wider bg-ink border-2 border-line shadow-brut-sm hover:border-blaze hover:text-blaze active:translate-x-0.5 active:translate-y-0.5 active:shadow-none transition-all duration-100"
      >
        ⚙
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 z-50 w-60 bg-ink2 border-4 border-line shadow-brut p-3 flex flex-col gap-3">
          {/* Stats are call-only (spec §4) — Room omits onToggleStats outside
              the room, so the button simply isn't offered in the lobby. */}
          {onToggleStats && (
            <button
              onClick={onToggleStats}
              aria-pressed={showStats}
              className="w-full text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-paper/80 hover:text-paper border-2 border-line bg-ink"
            >
              📊 {showStats ? 'Hide stats' : 'Show stats'}
            </button>
          )}

          {pushApplicable && (
            <button
              onClick={onEnablePush}
              disabled={pushBusy}
              className="w-full text-left px-2 py-1.5 text-xs font-bold uppercase tracking-wider text-paper/80 hover:text-paper border-2 border-line bg-ink disabled:opacity-50"
            >
              🔔 Enable notifications
            </button>
          )}

          {/* iOS ignores HTMLMediaElement.volume outright — Apple's docs: "the
              audio level is always under the user's physical control ... the
              volume property is not settable in JavaScript". So this slider is
              deliberately inert on iPhone; the hardware buttons govern there.
              It works on desktop and Android. A future maintainer should not
              read the silence as a bug — muting via `muted` does work on iOS. */}
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-paper/60">
              Notification volume — {volume}%
            </span>
            <input
              type="range"
              min="0"
              max="100"
              value={volume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                setSoundVolume(v);
              }}
              className="w-full accent-blaze"
            />
          </label>

          {onLogOut && (
            <button
              onClick={() => { setOpen(false); onLogOut(); }}
              className="w-full text-left text-xs font-bold uppercase tracking-wider text-danger hover:underline px-1 py-1.5"
            >
              Log out
            </button>
          )}
        </div>
      )}
    </div>
  );
}
