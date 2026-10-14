process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_PASSWORD = 'adminpass';
process.env.DB_PATH = ':memory:';
// The reap arithmetic IS this file's subject, so the beat is compressed from
// the real 15-30s to 100ms. Every wait below is written against that number.
process.env.WS_HEARTBEAT_MS = '100';
process.env.WS_MAX_BUFFERED_KB = '64';

const { WebSocket } = require('ws');
const { createUser } = require('./db');
const { signUserToken } = require('./auth');

let app, server, wss, url;
let userSeq = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeUser(nickname) {
  const { id } = createUser(app._db, { nickname, passwordHash: 'x' });
  return { id, nickname, token: signUserToken({ uid: id, nickname }) };
}

// `autoPong: false` is the whole trick: a real browser answers protocol pings
// by itself, so a client that never pongs is how we simulate the stalled
// connection this heartbeat exists to catch.
function connect(token, { autoPong = true } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { autoPong });
    const client = { ws, inbox: [], waiters: [], binary: [] };
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        client.binary.push(data);
        return;
      }
      const msg = JSON.parse(data.toString());
      const i = client.waiters.findIndex((w) => w(msg));
      if (i >= 0) client.waiters.splice(i, 1);
      else client.inbox.push(msg);
    });
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', token })));
    client.waitFor = (type, timeoutMs = 3000) =>
      new Promise((res, rej) => {
        const idx = client.inbox.findIndex((m) => m.type === type);
        if (idx >= 0) return res(client.inbox.splice(idx, 1)[0]);
        let t;
        const waiter = (m) => {
          if (m.type !== type) return false;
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
    // Resolves with the close code, or rejects if the socket outlives the
    // timeout — the two outcomes under test.
    client.waitForClose = (timeoutMs = 3000) =>
      new Promise((res, rej) => {
        if (ws.readyState === WebSocket.CLOSED) return res(1006);
        const t = setTimeout(() => rej(new Error('socket was never closed')), timeoutMs);
        ws.once('close', (code) => {
          clearTimeout(t);
          res(code);
        });
      });
    resolve(client);
  });
}

async function connectJoined(nickname) {
  const user = makeUser(`${nickname}_${++userSeq}`);
  const client = await connect(user.token);
  await client.waitFor('joined');
  await client.waitFor('chat-state');
  return { user, client };
}

// The server-side socket that owns this client, matched by port. `_socket` is
// private ws API, but there is no public way to correlate the two ends.
function serverSide(client) {
  const localPort = client.ws._socket.localPort;
  for (const s of wss.clients) {
    if (s._socket && s._socket.remotePort === localPort) return s;
  }
  throw new Error(`no server-side socket for local port ${localPort}`);
}

// Reaping is loud on purpose; one test asserts the message, the rest only
// care that it happened, so the log is captured rather than printed.
let warnSpy;
beforeEach(() => { warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warnSpy.mockRestore(); });

beforeAll(async () => {
  app = require('./index.js');
  const created = app.createServer(0);
  server = created.server;
  wss = created.wss;
  await new Promise((r) => server.once('listening', r));
  url = `ws://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  for (const ws of wss.clients) ws.terminate();
  await new Promise((r) => wss.close(r));
  await new Promise((r) => server.close(r));
});

describe('websocket liveness heartbeat', () => {
  // Beats land at 100/200/300ms after the server starts. A silent client used
  // to die on the SECOND beat after it connected (<=200ms); it must now
  // survive three and die on the fourth (300-400ms). 250ms is the window that
  // separates the two rules.
  it('reaps a silent socket only after three missed beats, not one', async () => {
    const user = makeUser(`silent_${++userSeq}`);
    const client = await connect(user.token, { autoPong: false });
    await client.waitFor('joined');

    await sleep(250);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);

    await client.waitForClose(1000);
    expect(client.ws.readyState).toBe(WebSocket.CLOSED);
  });

  it('counts any inbound frame as proof of life, so a talking client survives a lost pong', async () => {
    const user = makeUser(`chatty_${++userSeq}`);
    const client = await connect(user.token, { autoPong: false });
    await client.waitFor('joined');

    // Never answers a ping, but keeps talking. Silence would have reaped this
    // socket several times over.
    const ticker = setInterval(() => {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      }
    }, 40);

    await sleep(700);
    clearInterval(ticker);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    client.ws.close();
  });

  it('names the reaped user and how long it had been silent', async () => {
    const user = makeUser(`doomed_${++userSeq}`);
    const client = await connect(user.token, { autoPong: false });
    await client.waitFor('joined');
    await client.waitForClose(1000);

    const reaped = warnSpy.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.includes('heartbeat'));
    expect(reaped).toBeDefined();
    expect(reaped).toContain(user.nickname);
    expect(reaped).toMatch(/silent/i);
    expect(reaped).toMatch(/3 missed beats/);
  });
});

describe('audio relay backpressure', () => {
  async function enterRoom(client) {
    client.ws.send(JSON.stringify({ type: 'enter-room' }));
    await client.waitFor('entered-room');
  }

  it('skips a congested peer but keeps relaying to the rest', async () => {
    const { client: sender } = await connectJoined('sender');
    const { client: congested } = await connectJoined('congested');
    const { client: healthy } = await connectJoined('healthy');
    await enterRoom(sender);
    await enterRoom(congested);
    await enterRoom(healthy);

    // A peer whose link has stalled: its server-side send buffer is deep, so
    // every relayed frame would queue behind it and be heard seconds late.
    Object.defineProperty(serverSide(congested), 'bufferedAmount', {
      value: 1024 * 1024,
      configurable: true,
    });

    sender.ws.send(Buffer.from([1, 2, 3, 4]));

    await sleep(300); // loopback delivery is immediate; this is slack, not a race

    expect(healthy.binary.length).toBeGreaterThan(0);
    expect(congested.binary.length).toBe(0);

    sender.ws.close(); congested.ws.close(); healthy.ws.close();
  });
});
