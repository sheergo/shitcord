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
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS invite_codes (
      code       TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}

function createUser(db, { nickname, passwordHash }) {
  const res = db
    .prepare('INSERT INTO users (nickname, password_hash) VALUES (?, ?)')
    .run(nickname, passwordHash);
  return { id: res.lastInsertRowid };
}

const userRow = (row) =>
  row ? { id: row.id, nickname: row.nickname, password_hash: row.password_hash, created_at: row.created_at } : null;

function findUserByNickname(db, nickname) {
  return userRow(db.prepare('SELECT * FROM users WHERE nickname = ?').get(nickname));
}

function findUserById(db, id) {
  return userRow(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
}

function deleteUser(db, id) {
  const user = findUserById(db, id);
  if (!user) return null;
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return { nickname: user.nickname };
}

function listUsers(db) {
  return db.prepare('SELECT id, nickname, created_at FROM users ORDER BY nickname').all();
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

module.exports = {
  openDb, createUser, findUserByNickname, findUserById, deleteUser,
  listUsers, createInvite, consumeInvite, listInvites, revokeInvite,
};
