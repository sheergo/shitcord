process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_PASSWORD = 'adminpass';
process.env.DB_PATH = ':memory:';
// A real generated VAPID keypair (throwaway, test-only — no service depends
// on it). These must be VALID: setVapidDetails validates key length, so
// placeholder strings make configurePush return false, `configured` stays
// false, and sendPush short-circuits to 'error' without ever reaching
// sendNotification — which silently breaks Task 4's offline-push assertion.
process.env.VAPID_PUBLIC_KEY = 'BFT5X_fiS6N6kdSBQkZ5b1-nnMigHoc8IqByvWYxpF5sJVrfEAYXtnf2Ss-DF9hxImUUFC50qKlgVUn5mCvmUPQ';
process.env.VAPID_PRIVATE_KEY = 'zR5zex-JrO7zJR1bnagRNTOa3uD9hMy4cayw1U32DLw';
process.env.VAPID_SUBJECT = 'mailto:test@example.com';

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

const { upsertPushSubscription, listPushSubscriptions } = require('./db');

describe('push endpoints', () => {
  it('serves the vapid public key', async () => {
    const res = await request(app).get('/api/push/key').expect(200);
    expect(res.body).toEqual({ key: process.env.VAPID_PUBLIC_KEY });
  });

  it('rejects subscribe without a token', async () => {
    await request(app)
      .post('/api/push/subscribe')
      .send({ endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } })
      .expect(401);
  });

  it('rejects a malformed subscribe body', async () => {
    const u = makeUser('pushmalformed');
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ endpoint: 'https://push.example/1' })
      .expect(400);
  });

  it('stores a subscription for the caller', async () => {
    const u = makeUser('pushstore');
    await request(app)
      .post('/api/push/subscribe')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ endpoint: 'https://push.example/store', keys: { p256dh: 'k', auth: 'a' } })
      .expect(200);
    const subs = listPushSubscriptions(app._db, u.id);
    expect(subs.map((s) => s.endpoint)).toContain('https://push.example/store');
  });

  it('unsubscribe removes only that endpoint', async () => {
    const u = makeUser('pushunsub');
    upsertPushSubscription(app._db, { uid: u.id, endpoint: 'https://push.example/keep', p256dh: 'k', auth: 'a' });
    upsertPushSubscription(app._db, { uid: u.id, endpoint: 'https://push.example/drop', p256dh: 'k', auth: 'a' });
    await request(app)
      .post('/api/push/unsubscribe')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ endpoint: 'https://push.example/drop' })
      .expect(200);
    const endpoints = listPushSubscriptions(app._db, u.id).map((s) => s.endpoint);
    expect(endpoints).toEqual(['https://push.example/keep']);
  });
});

const { WebSocket } = require('ws');
const { createUser } = require('./db');
const { signUserToken } = require('./auth');

let server, wss, port;
let url;
let userSeq = 0;

function makeUser(nickname) {
  const { id } = createUser(app._db, { nickname, passwordHash: 'x' });
  return { id, nickname, token: signUserToken({ uid: id, nickname }) };
}

function connect(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const client = { ws, inbox: [], waiters: [] };
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      // Deliver to the first matching waiter; if nobody is waiting, keep it
      // in the inbox for a later waitFor. Each message is consumed at most
      // once, so successive waits for the same type see successive messages.
      const i = client.waiters.findIndex((w) => w(msg));
      if (i >= 0) {
        client.waiters.splice(i, 1);
      } else {
        client.inbox.push(msg);
      }
    });
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', token })));
    client.waitFor = (type, timeoutMs = 3000) =>
      new Promise((res, rej) => {
        const idx = client.inbox.findIndex((m) => m.type === type);
        if (idx >= 0) return res(client.inbox.splice(idx, 1)[0]);
        let t;
        const waiter = (m) => {
          if (m.type !== type) return false; // not for me — keep me waiting
          clearTimeout(t);
          res(m);
          return true;
        };
        t = setTimeout(() => {
          client.waiters = client.waiters.filter((w) => w !== waiter);
          rej(new Error(`timeout waiting for ${type}`));
        }, timeoutMs);
        client.waiters.push(waiter);
      });
    resolve(client);
  });
}

// Join a fresh user and wait for their joined + chat-state messages.
// Nicknames are suffixed: users must be unique across the whole test file
// (createUser enforces a nickname UNIQUE constraint on the shared :memory: db).
async function connectJoined(nickname) {
  const user = makeUser(`${nickname}_${++userSeq}`);
  const client = await connect(user.token);
  await client.waitFor('joined');
  await client.waitFor('chat-state');
  return { user, client };
}

beforeAll(async () => {
  const created = app.createServer(0);
  server = created.server;
  wss = created.wss;
  await new Promise((r) => server.once('listening', r));
  port = server.address().port;
  url = `ws://127.0.0.1:${port}`;
});

afterAll(async () => {
  for (const ws of wss.clients) ws.close();
  await new Promise((r) => wss.close(r));
  await new Promise((r) => server.close(r));
});

describe('chat: room', () => {
  it('broadcasts a trimmed room message to everyone and stores it', async () => {
    const { user: uA, client: a } = await connectJoined('alice');
    const { client: b } = await connectJoined('bob');
    a.ws.send(JSON.stringify({ type: 'room-chat', text: '  hello room  ' }));
    const m = await b.waitFor('room-chat-message');
    expect(m.text).toBe('hello room');
    expect(m.nickname).toBe(uA.nickname);
    expect(m.uid).toBe(uA.id);
    expect(m.id).toBeGreaterThan(0);
    const stored = app._db.prepare('SELECT * FROM room_messages').all();
    expect(stored.length).toBe(1);
    expect(stored[0].text).toBe('hello room');
    a.ws.close(); b.ws.close();
  });

  it('rejects empty text', async () => {
    const { client: a } = await connectJoined('alice');
    a.ws.send(JSON.stringify({ type: 'room-chat', text: '   ' }));
    const err = await a.waitFor('chat-error');
    expect(err.message).toMatch(/1-1000/);
    a.ws.close();
  });
});

describe('chat: dm', () => {
  it('stores a DM for an offline user and delivers it via chat-state', async () => {
    const { user: uA, client: a } = await connectJoined('alice');
    const b = makeUser('bob_offline'); // never connects
    a.ws.send(JSON.stringify({ type: 'dm-send', to: b.nickname, text: 'hi bob' }));
    const sent = await a.waitFor('dm-sent');
    expect(sent.id).toBeGreaterThan(0);
    expect(sent.to_uid).toBe(b.id);
    expect(sent.to).toBe(b.nickname);

    // b never connected before; connect it now. `connect` resolves with the
    // client object itself (not a `{ client }` wrapper).
    const bClient = await connect(b.token);
    await bClient.waitFor('joined');
    const state = await bClient.waitFor('chat-state');
    expect(state.threads.length).toBe(1);
    expect(state.threads[0].peerUid).toBe(uA.id);
    expect(state.threads[0].messages[0].text).toBe('hi bob');
    expect(state.threads[0].messages[0].from).toBe(uA.nickname);
    a.ws.close(); bClient.ws.close();
  });

  it('ticks: delivered and read notifications reach the sender', async () => {
    const { user: uA, client: a } = await connectJoined('alice');
    const { user: uB, client: b } = await connectJoined('bob');
    a.ws.send(JSON.stringify({ type: 'dm-send', to: uB.nickname, text: 'ping' }));
    const sent = await a.waitFor('dm-sent');
    const msg = await b.waitFor('dm-message');
    expect(msg.id).toBe(sent.id);

    b.ws.send(JSON.stringify({ type: 'dm-delivered', ids: [msg.id] }));
    const del = await a.waitFor('dm-delivered');
    expect(del.ids).toEqual([msg.id]);

    // The peer's devices are notified with the READER's uid as `peer`
    // (the client matches the thread by peerUid), not the payload echoed back.
    b.ws.send(JSON.stringify({ type: 'dm-read', peer: uA.id, lastId: msg.id }));
    const read = await a.waitFor('dm-read');
    expect(read).toMatchObject({ peer: uB.id, lastId: msg.id });
    a.ws.close(); b.ws.close();
  });

  it('persists the read watermark across reconnects', async () => {
    const { user: uA, client: a } = await connectJoined('alice');
    const { user: uB, client: b } = await connectJoined('bob');
    a.ws.send(JSON.stringify({ type: 'dm-send', to: uB.nickname, text: 'one' }));
    const sent = await a.waitFor('dm-sent');
    await b.waitFor('dm-message');
    b.ws.send(JSON.stringify({ type: 'dm-read', peer: uA.id, lastId: sent.id }));
    await a.waitFor('dm-read');
    b.ws.close();

    const b2 = await connect(uB.token);
    await b2.waitFor('joined');
    const state = await b2.waitFor('chat-state');
    expect(state.dmWatermarks).toEqual([{ peerUid: uA.id, lastMsgId: sent.id }]);
    a.ws.close(); b2.ws.close();
  });

  it('rejects unknown recipients and self-DMs', async () => {
    const { user: uA, client: a } = await connectJoined('alice');
    a.ws.send(JSON.stringify({ type: 'dm-send', to: 'nobody_at_all', text: 'hi' }));
    expect((await a.waitFor('chat-error')).message).toBe('no such user');
    a.ws.send(JSON.stringify({ type: 'dm-send', to: uA.nickname, text: 'me' }));
    expect((await a.waitFor('chat-error')).message).toMatch(/yourself/);
    a.ws.close();
  });

  it('advances the room watermark on room-read', async () => {
    const { client: a } = await connectJoined('alice');
    const { user: uB, client: b } = await connectJoined('bob');
    a.ws.send(JSON.stringify({ type: 'room-chat', text: 'hey' }));
    const m = await b.waitFor('room-chat-message');
    b.ws.send(JSON.stringify({ type: 'room-read', lastId: m.id }));
    b.ws.close();

    const b2 = await connect(uB.token);
    await b2.waitFor('joined');
    const state = await b2.waitFor('chat-state');
    expect(state.roomWatermark).toBe(m.id);
    a.ws.close(); b2.ws.close();
  });
});

jest.mock('web-push');
const webPush = require('web-push');

describe('dm push', () => {
  beforeEach(() => jest.clearAllMocks());

  it('pushes to an offline recipient', async () => {
    const sender = makeUser('pushsender');
    const recipient = makeUser('pushrecip');
    upsertPushSubscription(app._db, {
      uid: recipient.id, endpoint: 'https://push.example/r', p256dh: 'k', auth: 'a',
    });

    const a = await connect(sender.token);
    await a.waitFor('joined'); // connect() resolves before the socket opens
    a.ws.send(JSON.stringify({ type: 'dm-send', to: recipient.nickname, text: 'ping' }));
    await a.waitFor('dm-sent');

    // Fire-and-forget: the send is not awaited by the handler.
    await new Promise((r) => setTimeout(r, 20));
    expect(webPush.sendNotification).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(webPush.sendNotification.mock.calls[0][1]);
    expect(payload.title).toBe(sender.nickname);
    expect(payload.body).toBe('ping');
    // The subscription must be reshaped to web-push's nested `keys` contract —
    // a flat DB row throws inside the library before any network I/O, which
    // the mock cannot catch for us.
    expect(webPush.sendNotification.mock.calls[0][0]).toEqual({
      endpoint: 'https://push.example/r', keys: { p256dh: 'k', auth: 'a' },
    });
    a.ws.close();
  });

  it('does not push to a connected recipient', async () => {
    const sender = makeUser('pushsender2');
    const recipient = makeUser('pushrecip2');
    upsertPushSubscription(app._db, {
      uid: recipient.id, endpoint: 'https://push.example/r2', p256dh: 'k', auth: 'a',
    });

    const a = await connect(sender.token);
    const b = await connect(recipient.token);
    await b.waitFor('chat-state');
    a.ws.send(JSON.stringify({ type: 'dm-send', to: recipient.nickname, text: 'ping' }));
    await a.waitFor('dm-sent');
    await b.waitFor('dm-message');

    await new Promise((r) => setTimeout(r, 20));
    expect(webPush.sendNotification).not.toHaveBeenCalled();
    a.ws.close();
    b.ws.close();
  });

  it('deletes the subscription when the push service reports it gone', async () => {
    const sender = makeUser('pushsender3');
    const recipient = makeUser('pushrecip3');
    upsertPushSubscription(app._db, {
      uid: recipient.id, endpoint: 'https://push.example/dead', p256dh: 'k', auth: 'a',
    });
    webPush.sendNotification.mockRejectedValue({ statusCode: 410 });

    const a = await connect(sender.token);
    await a.waitFor('joined'); // connect() resolves before the socket opens
    a.ws.send(JSON.stringify({ type: 'dm-send', to: recipient.nickname, text: 'ping' }));
    await a.waitFor('dm-sent');

    await new Promise((r) => setTimeout(r, 20));
    expect(listPushSubscriptions(app._db, recipient.id)).toHaveLength(0);
    a.ws.close();
  });
});
