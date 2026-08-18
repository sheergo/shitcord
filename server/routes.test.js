process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_PASSWORD = 'adminpass';
process.env.DB_PATH = ':memory:';
process.env.RATE_LIMIT_MAX = '1000'; // the suite hits the API many times from one IP

const request = require('supertest');
const { createInvite, listInvites } = require('./db');

const app = require('./index.js'); // sets app._db at require time

let inviteCounter = 0;
function newInvite() {
  const code = `invite-${++inviteCounter}`;
  createInvite(app._db, code);
  return code;
}

async function registerAndLogin(overrides = {}) {
  const nickname = overrides.nickname || 'alice';
  const res = await request(app)
    .post('/api/register')
    .send({ code: newInvite(), nickname, password: 'hunter22' })
    .expect(200);
  return { token: res.body.token, nickname };
}

// Tests share one in-memory DB per file (app._db); reset it before each test so
// every test starts from a clean slate (the brief's tests register 'alice'
// repeatedly and each expects a fresh DB, like Task 1's freshDb() per test).
beforeEach(() => {
  app._db.prepare('DELETE FROM users').run();
  app._db.prepare('DELETE FROM invite_codes').run();
});

describe('POST /api/register', () => {
  it('registers with a valid code and returns a token', async () => {
    const { token } = await registerAndLogin();
    expect(token.split('.').length).toBe(3);
  });

  it('rejects a reused code', async () => {
    const code = newInvite();
    await request(app)
      .post('/api/register')
      .send({ code, nickname: 'alice', password: 'hunter22' })
      .expect(200);
    const res = await request(app)
      .post('/api/register')
      .send({ code, nickname: 'bob', password: 'hunter22' })
      .expect(401);
    expect(res.body.error).toMatch(/invite/);
  });

  it('rejects a taken nickname', async () => {
    await registerAndLogin();
    const res = await request(app)
      .post('/api/register')
      .send({ code: newInvite(), nickname: 'alice', password: 'hunter22' })
      .expect(409);
    expect(res.body.error).toMatch(/nickname taken/);
  });

  it('rejects short passwords', async () => {
    const res = await request(app)
      .post('/api/register')
      .send({ code: newInvite(), nickname: 'carol', password: 'short' })
      .expect(400);
    expect(res.body.error).toMatch(/8/);
  });

  it('concurrent same-nickname registration yields one 200 and one 409', async () => {
    const [a, b] = await Promise.all([
      request(app)
        .post('/api/register')
        .send({ code: newInvite(), nickname: 'racer', password: 'hunter22' }),
      request(app)
        .post('/api/register')
        .send({ code: newInvite(), nickname: 'racer', password: 'hunter22' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it("concurrent same-nickname registration doesn't burn the loser's invite", async () => {
    const codeA = newInvite();
    const codeB = newInvite();
    const [a, b] = await Promise.all([
      request(app)
        .post('/api/register')
        .send({ code: codeA, nickname: 'racer2', password: 'hunter22' }),
      request(app)
        .post('/api/register')
        .send({ code: codeB, nickname: 'racer2', password: 'hunter22' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    // The winner's code is consumed; the loser's must be restored by the
    // transaction rollback — exactly one of the two remains.
    const remaining = listInvites(app._db).map((i) => i.code);
    expect(remaining.filter((c) => c === codeA || c === codeB)).toHaveLength(1);
  });
});

describe('POST /api/login', () => {
  it('logs in with correct credentials', async () => {
    await registerAndLogin();
    const res = await request(app)
      .post('/api/login')
      .send({ nickname: 'alice', password: 'hunter22' })
      .expect(200);
    expect(res.body.token.split('.').length).toBe(3);
  });

  it('rejects wrong password', async () => {
    await registerAndLogin();
    const res = await request(app)
      .post('/api/login')
      .send({ nickname: 'alice', password: 'wrongpass' })
      .expect(401);
    expect(res.body.error).toMatch(/wrong nickname or password/);
  });
});

describe('admin API', () => {
  async function adminToken() {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ password: 'adminpass' })
      .expect(200);
    return res.body.token;
  }

  it('rejects wrong admin password', async () => {
    await request(app).post('/api/admin/login').send({ password: 'nope' }).expect(401);
  });

  it('creates, lists, and revokes invites', async () => {
    const token = await adminToken();
    const created = await request(app)
      .post('/api/admin/invites')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(created.body.code).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(created.body.link).toContain(created.body.code);

    const list = await request(app)
      .get('/api/admin/invites')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(list.body.invites.some((i) => i.code === created.body.code)).toBe(true);

    await request(app)
      .delete(`/api/admin/invites/${created.body.code}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('lists and deletes users', async () => {
    const token = await adminToken();
    const { nickname } = await registerAndLogin({ nickname: 'deleteme' });

    const list = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const user = list.body.users.find((u) => u.nickname === nickname);
    expect(user).toBeDefined();

    const del = await request(app)
      .delete(`/api/admin/users/${user.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(del.body.nickname).toBe(nickname);
  });

  it('rejects admin routes without a token', async () => {
    await request(app).get('/api/admin/users').expect(401);
  });
});
