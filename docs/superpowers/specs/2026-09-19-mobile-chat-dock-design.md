# Mobile layout and the unified chat dock — design

Mobile cleanup for the room view. Split into two pieces that happen to arrive
together: the chat surfaces consolidate into one dock with tabs, and the top
bar sheds controls it has outgrown.

## 1. Goal

Make the room usable on a phone with a thumb. Today the room stacks up to five
horizontal bands — top bar, warning banner, call view, room-chat box, bottom
bar — and on a small screen the call view is what gets squeezed. Chat lives in
two unrelated places (a right-edge DM panel and a bottom room-chat box) with
two badges that double-count.

## 2. Non-goals

- No server changes. Nothing in the push or PiP work is touched.
- No redesign of the call view itself (grid, screen-share view, participant
  tiles), beyond the room-chat box leaving the layout.
- No change to voice volume, which keeps its own control in the bottom bar.
- No new dependencies.

## 3. Structure

The existing `ChatPanel` (175 lines, DM threads and thread view) and
`RoomChat` (78 lines, room messages) stay as they are, minus their outer
chrome. A new **`ChatDock`** owns the dock itself — the collapsed strip, the
chevron, the badges, the tabs — and renders whichever body is active inside it.

```
collapsed                        open
┌──┐                             ┌──────────────────────┐
│🔴│  DM badge (red)             │ DMs │ Room chat  ✕ │
│▼ │  chevron, vertically centred├──────────────────────┤
│🟠│  room badge (orange)        │                      │
└──┘                             │  thread list /       │
whole strip is clickable         │  thread view, or     │
                                 │  room messages       │
                                 └──────────────────────┘
```

Composition rather than merging: one component owning tab behaviour, two
owning their own content. `RoomChat`'s bottom box is removed from `Room.jsx`
entirely — the room tab is now the only place room chat appears.

## 4. The dock

**Collapsed.** A narrow strip pinned to the right edge. Contains, top to
bottom: the DM badge, a vertically-centred chevron, the room badge. The whole
strip is a click target that expands the dock — not just the chevron.

Badges show a count and are hidden at zero, capped at `99+`, matching how the
existing badges render. The DM badge is red, the room badge orange.

**Open.** A header carrying the two tabs and a close control, then the active
body. The header is the only new chrome; the tab bodies are the existing
components.

**On mobile** the open dock is `absolute inset-0` — full-screen, as the DM
panel is today. Because the bottom room-chat box no longer exists, this now
covers the whole call view rather than most of it, which is the intended
outcome.

**On desktop** it keeps today's behaviour: a right-hand column
(`w-[20%] min-w-[260px] max-w-[340px]`), so the call stays visible beside it.

## 5. Top bar

Loses two things and gains one:

- **Removed:** the online-count badge.
- **Removed:** the 🔔 Notify / 📲 Enable buttons.
- **Added:** a **⚙️ cog** opening a dropdown.

The dropdown holds, in order: **Stats** (the existing toggle), **Enable
notifications** (shown only when notifications are applicable and not yet
enabled), and a **notification-volume slider**. The dropdown closes on outside
click and on Escape.

Close-stream stays in the top bar. It's tied to what you're currently viewing,
not to settings, so it doesn't belong behind a cog.

**Why Enable-notifications is here and not in the warning banner:** the banner
is conditional and dismissible. A user who dismisses it would have no way back
to enabling notifications — the same dead-end shape this project already hit
once with the push enable control. The banner may still *nudge* ("on iPhone?
install to get notified"), but the control that does the work lives
permanently in the cog.

## 6. Warning banner

Structurally unchanged. It continues to appear for the PiP keep-alive warning
(with Restore) and the iOS install / blocked-permission hints. Its existing
dismiss behaviour is unaffected.

## 7. Unread counts

A live bug this design fixes. `useChat.js:266` computes:

```js
const totalUnread = unreadRoom + Object.values(unreadByPeer).reduce((a, b) => a + b, 0);
```

`Room.jsx` hands that combined figure to `ChatPanel` as its badge, while
`RoomChat` separately shows `unreadRoom`. So a room message lights up **both**
badges, and the DM badge counts messages that aren't DMs.

After this change:
- **DM badge** = the sum of `unreadByPeer` — DMs only.
- **Room badge** = `unreadRoom`.

`useChat` should expose a DM-only total (or `ChatDock` sums `unreadByPeer`
itself); `ChatPanel` stops consuming `totalUnread` for its badge.

### The room read watermark

The existing open flag does two jobs, and both follow the room tab's active
state:

```js
if (openRef.current.room) {
  sendJson({ type: 'room-read', lastId: msg.id });   // looking at it — mark read
} else {
  commitUnreadRoom(unreadRoomRef.current + 1);        // not looking — count it
}
```

So `roomChatOpen` becomes **"the dock is expanded and the room tab is active"**
— the same condition, just derived from the dock instead of the old bottom box.

Two parts, and the second is the one that gets forgotten:

1. **While the room tab is active**, an arriving room message is marked read and
   does not increment the badge.
2. **On switching to the room tab**, any unread accumulated while you were away
   must be cleared and `room-read` sent — exactly what `toggleRoomChat` does
   today (`useChat.js:229`). Gating only the incoming path would leave old
   unread stuck at a non-zero badge no matter how long you sat in the tab.

## 8. Notification volume

One new persisted setting, stored in `localStorage` alongside the existing
mute/deafen flags.

- Governs the five UI sounds: `room`, `dm`, `inchat`, `join`, `leave`.
- Deliberately **not** the voice call — that keeps its existing control.
- Applied in `sounds.js` at play time, so one place governs all of them.
- Default **100%**, matching today's behaviour. Changing it must not affect
  already-primed elements' unlocked state.

## 9. Tab state

- The dock remembers the last-used tab across close/open, within the session.
- A **DM notification tap forces the DMs tab**, overriding the remembered tab,
  so the tap lands on the conversation it is about. This applies to both
  deep-link entry paths built earlier — the `?dm=` cold start and the
  `open-dm` postMessage.
- There is no room-tab equivalent, and none is needed: push is DMs-only
  (`2026-09-19-push-notifications-design.md` §2), so no notification can ever
  refer to a room message.
- Closing and reopening by hand does **not** override the remembered tab.
- The dock's **open/collapsed state is not persisted** — a reload starts
  collapsed, matching today's `panelOpen` behaviour.
- The notification-volume setting **is** persisted, being an explicit user
  preference rather than transient UI state.

## 10. The close control

The collapse control is a **labelled** chevron: the word **"close chat"** (or
just "close") sits beside it, so the chevron's purpose is stated rather than
inferred. Confirmed with the requester — this is a text label for the existing
chevron, **not** a second button doing the same job.

**Implementation settled on "close"**, the shorter of the two wordings the
requester offered. Measured reason: the two-word label wraps to two lines at the
dock's minimum width, and the one-line form fits the header row without the
overflow that pushed the control past the viewport edge. The longer form is
equally acceptable per the section above; it would just need more header width
than the dock's 260px floor guarantees.

So the two states read:

- **Collapsed strip:** chevron pointing outward, unlabelled, whole strip
  clickable. Expanding is the obvious reading of the glyph, and a label there
  would compete with the badges for a very narrow strip.
- **Open header:** the same chevron with its "close chat" label, sitting with
  the tabs. Clicking the label or the chevron collapses the dock.

## 11. Files

| File | Change |
|---|---|
| `client/src/components/ChatDock.jsx` | **New.** Dock chrome: collapsed strip, chevron, badges, tabs, close. |
| `client/src/components/SettingsMenu.jsx` | **New.** The cog dropdown: Stats, Enable notifications, volume slider. |
| `client/src/Room.jsx` | Drop online count, drop `<RoomChat>`, add the cog, pass room messages and both counts to the dock. |
| `client/src/components/ChatPanel.jsx` | Becomes the DM tab body; stop using `totalUnread` for its badge. |
| `client/src/components/RoomChat.jsx` | Becomes the room tab body; drop its collapsed/open chrome. |
| `client/src/hooks/useChat.js` | Expose a DM-only unread total. Keep `roomChatOpen` and route the room tab's active state through it — it drives the room read watermark, so the tab must set the same flag the old box did. |
| `client/src/sounds.js` | Apply the persisted notification volume at play time. |
| `client/src/components/BottomBar.jsx` | Untouched — voice volume stays here. |

## 12. Testing

`client/` has no test runner, so this is verified by hand — the same situation
as the service-worker work. There is nothing here worth inventing a test
harness for, since the logic is layout and local state.

Manual checks, in order of what's most likely to be wrong:

1. **Counts are separate.** Send a room message with the dock closed: only the
   orange badge increments. Send a DM: only the red one does.
2. **Both entry paths land on the right tab.** A DM notification tap opens the
   DMs tab on that thread, from both a cold start (`?dm=`) and a warm window
   (`open-dm` postMessage). A room message does **not** open the room tab — §9
   establishes that push is DMs-only, so no notification can refer to a room
   message; an arriving room message only increments the room badge.
3. **The strip is fully clickable**, and the chevron is vertically centred at
   several viewport heights.
4. **Volume** persists across a reload and affects all five sounds — including
   the two that fire from WebSocket events (`join`, `dm`), which is also the
   standing check on the iOS unlock fix.
5. **Mobile full-screen, desktop column.** Rotating or resizing crosses over
   cleanly.
6. The cog dropdown closes on outside click and Escape, and Stats still
   toggles the stats panel.

## 13. Risks

- **Battle-testing the click target.** If the whole strip is clickable, every
  child (badges, chevron) must not swallow the click, and any future button
  added to the strip must stop propagation deliberately.
- **The room read watermark** (§7). `roomChatOpen` drives whether room messages
  are marked read, and it is the most likely place for a regression, because it
  has two halves that fail differently. Forget the incoming half and the badge
  ticks up while you're reading the tab. Forget the on-switch half and the badge
  freezes at a stale count that never clears. Both are silent — nothing errors,
  and only manual testing on a second account surfaces them.
