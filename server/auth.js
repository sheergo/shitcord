// server/auth.js
const argon2 = require('argon2');
const jwt = require('jsonwebtoken');

const SECRET = () => process.env.JWT_SECRET;
if (!SECRET()) throw new Error('JWT_SECRET env var is required');

async function hashPassword(password) {
  return argon2.hash(password); // argon2id by default
}

async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

function signUserToken({ uid, nickname }) {
  return jwt.sign({ uid, nickname, room: 'lobby' }, SECRET(), { expiresIn: '24h' });
}

function signAdminToken() {
  return jwt.sign({ role: 'admin' }, SECRET(), { expiresIn: '15m' });
}

function verifyToken(token) {
  try {
    return jwt.verify(token, SECRET());
  } catch {
    return null;
  }
}

function createRateLimiter(max, windowMs) {
  const hits = new Map(); // key -> { count, resetAt }
  return {
    check(key) {
      const now = Date.now();
      const entry = hits.get(key);
      if (!entry || now >= entry.resetAt) {
        hits.set(key, { count: 1, resetAt: now + windowMs });
        return { ok: true, retryAfterMs: 0 };
      }
      if (entry.count < max) {
        entry.count += 1;
        return { ok: true, retryAfterMs: 0 };
      }
      return { ok: false, retryAfterMs: entry.resetAt - now };
    },
  };
}

module.exports = {
  hashPassword, verifyPassword, signUserToken,
  signAdminToken, verifyToken, createRateLimiter,
};
