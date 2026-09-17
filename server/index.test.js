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
