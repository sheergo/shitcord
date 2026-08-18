# Shitcord Accounts — Design Spec

Date: 2026-08-18 · Status: draft for review

## Context

Shitcord is a self-hosted voice chat. Today anyone with the shared room password
(`LIVEKIT_SHARED_PASSWORD`) can join with any nickname. The owner wants:

- **Invite-only permanent accounts** — the admin generates one-time invite links;
  a friend opens one, picks a nickname + password, and that account persists.
- **No self-service anything** — no email, no password reset. Forgot password →
  admin deletes the user and issues a fresh invite.
- **Minimal persistence** — only users (nickname + password hash) and outstanding
  invite codes are stored. Future text chat will be volatile (in-memory, lost on
  restart, acceptable).
- **Admin panel** — generate/revoke invites, list users, delete users.
- The shared room password goes away completely.

Friends list, nudge notifications (web-push), and text chat are **later phases**
and out of scope here; the `users` table is designed as their anchor.

## Data model (SQLite via better-sqlite3)

File: `server/data.sqlite` (gitignored). Two tables, no history:

```sql
users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nickname      TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,          -- argon2id
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

invite_codes (
  code       TEXT PRIMARY KEY,          -- 12-char crypto-random, single-use
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

- `invite_codes` holds **unused** codes only. The row is **deleted on successful
  registration** — nothing accumulates.
- Restart survives outstanding invites (chosen over in-memory so sent links don't
  die and the panel can list/revoke them).

## Server changes (express, server/index.js)

Env: `ADMIN_PASSWORD` (required), `JWT_SECRET` (required; replaces
`LIVEKIT_SHARED_PASSWORD`), `PORT` as today.

Endpoints:

| Method | Path | Body | Result |
|---|---|---|---|
| POST | `/api/register` | `{ code, nickname, password }` | Consumes code, creates user, returns `{ token }` (same shape as today's `/api/join`) |
| POST | `/api/login` | `{ nickname, password }` | `{ token }` |
| POST | `/api/admin/login` | `{ password }` | `{ adminToken }` if it matches `ADMIN_PASSWORD` |
| GET | `/api/admin/invites` | — (admin auth) | Outstanding codes + created_at |
| POST | `/api/admin/invites` | — (admin auth) | `{ code, link }` |
| DELETE | `/api/admin/invites/:code` | — (admin auth) | Revoke |
| GET | `/api/admin/users` | — (admin auth) | Users + created_at |
| DELETE | `/api/admin/users/:id` | — (admin auth) | Delete user (the "forgot password" flow) |

- User token = signed JWT carrying `{ uid, nickname }`. WS handshake verifies it
  the same way the room password was verified today. Remove the shared-password
  check from `/api/join` (the endpoint is replaced by register/login).
- Passwords hashed with **argon2id**.
- **Rate limits** (in-memory): login/register 5 attempts per 5 min per IP;
  admin login 5 per 15 min.
- Admin tokens short-lived (15 min), all `/api/admin/*` middleware-gated.

## Client changes

- **JoinForm** gains two modes:
  - Default: **Login** — nickname + password.
  - `?invite=CODE` in the URL: **Register** — nickname + password (×2), code
    prefilled; on success → token → same room flow as today.
  - A discreet **ADMIN** link opens the admin login.
- **New `AdminPanel` component**: invite generator (shows link + bare code with
  copy buttons), outstanding invite list with revoke, user list with delete.
  Rendered in place of the join form once admin-authenticated.
- Token flow unchanged downstream (Room/useRoom consume the token exactly as now).
- Remove the room-password field. `voxroom_nickname` stays as a login-form prefill
  convenience only; passwords are never stored client-side.
- After this deploy, everyone (including the admin) re-registers via an invite;
  the old shared password stops working everywhere.

## Edge cases

- Registration with an already-taken nickname → error "nickname taken".
- Invalid/used code → error "invalid invite code" (code deleted on use, so used =
  unknown).
- Login lockout message mentions waiting or asking the admin.
- Admin deletes a user mid-call: server drops that user's WS on next message
  (session token fails verification). Acceptable for phase 1.

## Out of scope (later phases)

- Friends list + friend requests (new `friendships` table)
- Web-push "nudge" notifications (VAPID + `push_subscriptions` per user; needs
  service worker; cert already OK)
- Text chat (volatile, in-memory; messages over the existing WS relay)
