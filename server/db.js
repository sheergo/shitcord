// server/db.js
const Database = require('better-sqlite3');

function openDb(dbPath) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      nickname      TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      is_admin      INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS invite_codes (
      code       TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS room_messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      uid        INTEGER NOT NULL,
      nickname   TEXT NOT NULL,
      text       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS dm_messages (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      from_uid     INTEGER NOT NULL,
      to_uid       INTEGER NOT NULL,
      text         TEXT NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      delivered_at TEXT,
      read_at      TEXT
    );
    CREATE TABLE IF NOT EXISTS room_watermarks (
      uid         INTEGER PRIMARY KEY,
      last_msg_id INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS dm_watermarks (
      uid         INTEGER NOT NULL,
      peer_uid    INTEGER NOT NULL,
      last_msg_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (uid, peer_uid)
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      uid         INTEGER NOT NULL,
      endpoint    TEXT UNIQUE NOT NULL,
      p256dh      TEXT NOT NULL,
      auth        TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // Databases created before admin roles existed keep their users table as
  // is — CREATE TABLE IF NOT EXISTS would not add the column — so backfill.
  const userCols = db.pragma('table_info(users)');
  if (!userCols.some((c) => c.name === 'is_admin')) {
    db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  }
  return db;
}

function createUser(db, { nickname, passwordHash }) {
  const res = db
    .prepare('INSERT INTO users (nickname, password_hash) VALUES (?, ?)')
    .run(nickname, passwordHash);
  return { id: res.lastInsertRowid };
}

const userRow = (row) =>
  row
    ? {
        id: row.id,
        nickname: row.nickname,
        password_hash: row.password_hash,
        created_at: row.created_at,
        is_admin: !!row.is_admin,
      }
    : null;

function findUserByNickname(db, nickname) {
  return userRow(db.prepare('SELECT * FROM users WHERE nickname = ?').get(nickname));
}

function findUserById(db, id) {
  return userRow(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
}

function deleteUser(db, id) {
  const user = findUserById(db, id);
  if (!user) return null;
  db.prepare('DELETE FROM push_subscriptions WHERE uid = ?').run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return { nickname: user.nickname };
}

function listUsers(db) {
  return db
    .prepare('SELECT id, nickname, created_at, is_admin FROM users ORDER BY nickname')
    .all()
    .map((u) => ({ ...u, is_admin: !!u.is_admin }));
}

function setUserAdmin(db, id, isAdmin) {
  const res = db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, id);
  return res.changes > 0;
}

function createInvite(db, code) {
  db.prepare('INSERT INTO invite_codes (code) VALUES (?)').run(code);
}

function consumeInvite(db, code) {
  return db.prepare('DELETE FROM invite_codes WHERE code = ?').run(code).changes > 0;
}

function listInvites(db) {
  return db.prepare('SELECT code, created_at FROM invite_codes ORDER BY created_at').all();
}

function revokeInvite(db, code) {
  return db.prepare('DELETE FROM invite_codes WHERE code = ?').run(code).changes > 0;
}

const ROOM_CHAT_LIMIT = 200;

function insertRoomMessage(db, { uid, nickname, text }) {
  const res = db
    .prepare('INSERT INTO room_messages (uid, nickname, text) VALUES (?, ?, ?)')
    .run(uid, nickname, text);
  const id = Number(res.lastInsertRowid);
  // Keep only the newest ROOM_CHAT_LIMIT messages. OFFSET 200 returns NULL
  // (→ COALESCE 0, deletes nothing) while fewer than 201 rows exist.
  db.prepare(
    `DELETE FROM room_messages WHERE id <= COALESCE(
       (SELECT id FROM room_messages ORDER BY id DESC LIMIT 1 OFFSET ${ROOM_CHAT_LIMIT}), 0)`
  ).run();
  return db.prepare('SELECT * FROM room_messages WHERE id = ?').get(id);
}

function insertDmMessage(db, { fromUid, toUid, text }) {
  const res = db
    .prepare('INSERT INTO dm_messages (from_uid, to_uid, text) VALUES (?, ?, ?)')
    .run(fromUid, toUid, text);
  return db
    .prepare('SELECT * FROM dm_messages WHERE id = ?')
    .get(Number(res.lastInsertRowid));
}

function listRoomMessages(db, limit = ROOM_CHAT_LIMIT) {
  return db
    .prepare('SELECT * FROM room_messages ORDER BY id DESC LIMIT ?')
    .all(limit);
}

function listDmThreads(db, uid, perThreadLimit = 50) {
  const rows = db
    .prepare('SELECT * FROM dm_messages WHERE from_uid = ? OR to_uid = ? ORDER BY id DESC')
    .all(uid, uid);
  const threads = new Map(); // peerUid -> thread (Map keeps insertion order = newest activity first)
  const nickCache = new Map();
  for (const row of rows) {
    const peerUid = row.from_uid === uid ? row.to_uid : row.from_uid;
    let t = threads.get(peerUid);
    if (!t) {
      if (!nickCache.has(peerUid)) {
        nickCache.set(peerUid, findUserById(db, peerUid)?.nickname || 'unknown user');
      }
      t = { peerUid, nickname: nickCache.get(peerUid), messages: [] };
      threads.set(peerUid, t);
    }
    if (t.messages.length < perThreadLimit) t.messages.push(row);
  }
  return Array.from(threads.values());
}

function markDmDelivered(db, ids) {
  const update = db.prepare(
    `UPDATE dm_messages SET delivered_at = datetime('now')
     WHERE id = ? AND delivered_at IS NULL`
  );
  const out = [];
  for (const id of ids) {
    if (update.run(id).changes > 0) {
      const { from_uid } = db.prepare('SELECT from_uid FROM dm_messages WHERE id = ?').get(id);
      out.push({ id, fromUid: from_uid });
    }
  }
  return out;
}

function setRoomWatermark(db, uid, lastMsgId) {
  db.prepare(
    `INSERT INTO room_watermarks (uid, last_msg_id) VALUES (?, ?)
     ON CONFLICT(uid) DO UPDATE SET last_msg_id = MAX(last_msg_id, excluded.last_msg_id)`
  ).run(uid, lastMsgId);
}

function getRoomWatermark(db, uid) {
  const row = db.prepare('SELECT last_msg_id FROM room_watermarks WHERE uid = ?').get(uid);
  return row ? row.last_msg_id : 0;
}

function setDmWatermark(db, uid, peerUid, lastMsgId) {
  db.prepare(
    `INSERT INTO dm_watermarks (uid, peer_uid, last_msg_id) VALUES (?, ?, ?)
     ON CONFLICT(uid, peer_uid) DO UPDATE SET last_msg_id = MAX(last_msg_id, excluded.last_msg_id)`
  ).run(uid, peerUid, lastMsgId);
}

function getDmWatermarks(db, uid) {
  return db
    .prepare('SELECT peer_uid AS peerUid, last_msg_id AS lastMsgId FROM dm_watermarks WHERE uid = ?')
    .all(uid);
}

function upsertPushSubscription(db, { uid, endpoint, p256dh, auth }) {
  db.prepare(
    `INSERT INTO push_subscriptions (uid, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       uid = excluded.uid, p256dh = excluded.p256dh, auth = excluded.auth`
  ).run(uid, endpoint, p256dh, auth);
}

function deletePushSubscription(db, endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

function listPushSubscriptions(db, uid) {
  return db.prepare('SELECT * FROM push_subscriptions WHERE uid = ?').all(uid);
}

module.exports = {
  openDb, createUser, findUserByNickname, findUserById, deleteUser,
  listUsers, setUserAdmin, createInvite, consumeInvite, listInvites, revokeInvite,
  insertRoomMessage, insertDmMessage, listRoomMessages, listDmThreads,
  markDmDelivered, setRoomWatermark, getRoomWatermark,
  setDmWatermark, getDmWatermarks,
  upsertPushSubscription, deletePushSubscription, listPushSubscriptions,
};
