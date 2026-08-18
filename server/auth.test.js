// server/auth.test.js
process.env.JWT_SECRET = 'test-secret';
const {
  hashPassword, verifyPassword, signUserToken,
  signAdminToken, verifyToken, createRateLimiter,
} = require('./auth');

describe('passwords', () => {
  it('hashes and verifies with argon2id', async () => {
    const hash = await hashPassword('hunter22');
    expect(hash).not.toContain('hunter22');
    expect(await verifyPassword(hash, 'hunter22')).toBe(true);
    expect(await verifyPassword(hash, 'wrong')).toBe(false);
  });
});

describe('tokens', () => {
  it('round-trips a user token', () => {
    const token = signUserToken({ uid: 7, nickname: 'alice' });
    const payload = verifyToken(token);
    expect(payload.uid).toBe(7);
    expect(payload.nickname).toBe('alice');
  });

  it('round-trips an admin token and rejects bad tokens', () => {
    expect(verifyToken(signAdminToken()).role).toBe('admin');
    expect(verifyToken('garbage.token.here')).toBeNull();
  });
});

describe('rate limiter', () => {
  it('allows max requests then blocks until the window resets', () => {
    const limiter = createRateLimiter(2, 60_000);
    expect(limiter.check('ip1').ok).toBe(true);
    expect(limiter.check('ip1').ok).toBe(true);
    const third = limiter.check('ip1');
    expect(third.ok).toBe(false);
    expect(third.retryAfterMs).toBeGreaterThan(0);
    expect(limiter.check('ip2').ok).toBe(true); // other keys unaffected
  });
});
