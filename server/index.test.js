const request = require('supertest');

// Set env before requiring the server
process.env.LIVEKIT_API_KEY = 'testkey';
process.env.LIVEKIT_API_SECRET = 'testsecrettestsecret12'; // >= 16 chars
process.env.LIVEKIT_URL = 'http://localhost:7880';
process.env.LIVEKIT_SHARED_PASSWORD = 'roompass';

let app;

beforeAll(() => {
  app = require('./index.js');
});

describe('POST /api/join', () => {
  it('returns 400 when password is missing', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ nickname: 'alice' })
      .expect(400);

    expect(res.body.error).toMatch(/password/);
  });

  it('returns 400 when nickname is missing', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ password: 'roompass' })
      .expect(400);

    expect(res.body.error).toMatch(/nickname/);
  });

  it('returns 401 for wrong password', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ password: 'wrongpass', nickname: 'alice' })
      .expect(401);

    expect(res.body.error).toMatch(/password/);
  });

  it('returns 200 with token for correct password', async () => {
    const res = await request(app)
      .post('/api/join')
      .send({ password: 'roompass', nickname: 'alice' })
      .expect(200);

    expect(res.body.token).toBeDefined();
    expect(typeof res.body.token).toBe('string');
    expect(res.body.token.split('.').length).toBe(3); // JWT has 3 parts
  });
});

describe('GET /api/health', () => {
  it('returns ok', async () => {
    const res = await request(app)
      .get('/api/health')
      .expect(200);

    expect(res.body.status).toBe('ok');
  });
});
