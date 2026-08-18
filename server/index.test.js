process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_PASSWORD = 'adminpass';
process.env.DB_PATH = ':memory:';

const request = require('supertest');

let app;
beforeAll(() => {
  app = require('./index.js');
});

describe('GET /api/health', () => {
  it('returns ok', async () => {
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body.status).toBe('ok');
  });
});
