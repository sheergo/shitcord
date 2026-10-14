// scripts/e2e-reconnect.js — the browser recovers a dropped voice socket on its own.
//
// Requires Chrome at /usr/bin/google-chrome and playwright-core (a devDependency).
// Run with: node scripts/e2e-reconnect.js
//
// Unlike e2e-smoke.js this starts the backend in-process, because the test has
// to terminate a socket from the server side — which is exactly what a stalled
// link looks like from the client — and then watch the client come back with
// no click, no reload, and no CALL INTERRUPTED.
const { spawn } = require('child_process');
const path = require('path');
const { chromium } = require('playwright-core');

process.env.JWT_SECRET = 'devsecret';
process.env.ADMIN_PASSWORD = 'adminpass';
process.env.DB_PATH = ':memory:';
process.env.APP_ORIGIN = 'http://localhost:5173';

const API = 'http://localhost:3001';
const APP = 'http://localhost:5173';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Poll rather than sleep a fixed span: the reconnect backoff means the moment
// the client comes back is the thing under test, not a constant.
async function until(label, fn, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await sleep(50);
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function waitForHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error(`${url} never came up`);
}

async function main() {
  const app = require('../server/index.js');
  const { server, wss } = app.createServer(3001);
  await new Promise((r) => server.once('listening', r));

  // What the server sees is the real assertion: a screen that says "in room"
  // proves nothing about whether audio is flowing again.
  const startedAt = Date.now();
  let connections = 0;
  let binaryFrames = 0;
  // Timestamped because React StrictMode mounts effects twice in dev, so the
  // raw count starts at 2. Only sockets opened after the drop are reconnects.
  const connectionTimes = [];
  wss.on('connection', (ws) => {
    connections += 1;
    connectionTimes.push(Date.now() - startedAt);
    ws.on('message', (data, isBinary) => { if (isBinary) binaryFrames += 1; });
  });

  const vite = spawn('npm', ['run', 'dev'], {
    cwd: path.join(__dirname, '..', 'client'),
    stdio: 'ignore',
    detached: true,
  });
  const stopVite = () => { try { process.kill(-vite.pid); } catch { /* already gone */ } };

  let browser;
  try {
    await waitForHttp(APP, 30000);

    // 1. An account with an invite, same path e2e-smoke.js uses.
    const loginRes = await fetch(`${API}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    });
    const { token: adminToken } = await loginRes.json();
    const invRes = await fetch(`${API}/api/admin/invites`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const { code } = await invRes.json();

    browser = await chromium.launch({
      executablePath: '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const text = () => page.evaluate(() => document.body.innerText.toLowerCase());

    await page.goto(`${APP}/?invite=${code}`, { waitUntil: 'networkidle' });
    await page.fill('#nickname', 'ReconnectUser');
    await page.fill('#password', 'hunter22');
    await page.fill('#confirm', 'hunter22');
    await page.click('button[type="submit"]');

    // 2. Lobby -> join the call.
    await until('the lobby', async () => (await text()).includes('join room'), 15000);
    await page.getByText('Join room', { exact: true }).click();

    // Audio frames arriving is the proof the call is really up: they only flow
    // once enter-room has run startCall and the mic worklet is posting frames.
    await until('audio frames', async () => binaryFrames > 0, 15000);
    const connectionsBefore = connections;
    const framesBefore = binaryFrames;

    // 3. Drop the transport the way a dying link does: no close handshake.
    const droppedAt = Date.now() - startedAt;
    for (const socket of wss.clients) socket.terminate();

    // 4. The client must say so, then put itself back without help.
    await until('the reconnecting screen', async () => (await text()).includes('reconnecting'), 8000);
    const sawReconnecting = true;

    await until(
      'the call to come back',
      async () => connections > connectionsBefore && binaryFrames > framesBefore,
      45000,
    );

    const finalText = await text();
    const recovered = !finalText.includes('reconnecting') && !finalText.includes('call interrupted');
    const reconnectSockets = connectionTimes.filter((t) => t > droppedAt);
    const reconnected = reconnectSockets.length >= 1;

    // 5. The other half of the rule: a deleted account is NOT a dropped link.
    //    The server refuses the rejoin, so the client must give up and offer
    //    the login screen rather than retry against a door that stays shut.
    const usersRes = await fetch(`${API}/api/admin/users`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const { users } = await usersRes.json();
    const me = users.find((u) => u.nickname === 'ReconnectUser');
    await fetch(`${API}/api/admin/users/${me.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    await until('the failure screen', async () => (await text()).includes('connection failed'), 15000);
    const connectionsAtFailure = connections;
    await sleep(3000); // long enough for a wrong implementation to retry twice
    const stoppedRetrying = connections === connectionsAtFailure;

    // Three would already mean the client is thrashing; one is the healthy path.
    const noThrash = reconnectSockets.length <= 3;

    console.log(JSON.stringify({
      sawReconnecting, reconnected, recovered, stoppedRetrying, noThrash, pageErrors,
      reconnectSockets, connectionsAtFailure, framesBefore, binaryFrames,
    }, null, 2));

    if (!sawReconnecting || !reconnected || !recovered || !stoppedRetrying
        || !noThrash || pageErrors.length) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('RECONNECT FAIL:', err.message);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    stopVite();
    for (const socket of wss.clients) socket.terminate();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => server.close(r));
  }
}

main().catch((e) => { console.error('RECONNECT FAIL', e); process.exitCode = 1; });
