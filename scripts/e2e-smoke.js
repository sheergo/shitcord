// scripts/e2e-smoke.js — admin invite → browser register → lobby → join the call → reload persists → admin delete → kicked to login
// Requires: playwright-core (a devDependency) and Chrome at /usr/bin/google-chrome.
// Start the backend with ADMIN_PASSWORD=adminpass JWT_SECRET=devsecret DB_PATH=:memory: APP_ORIGIN=http://localhost:5173,
// the client dev server on :5173, then: ADMIN_PASSWORD=adminpass node scripts/e2e-smoke.js
const { chromium } = require('playwright-core');

const API = 'http://localhost:3001';
const APP = 'http://localhost:5173';

async function main() {
  // 1. Admin login
  const loginRes = await fetch(`${API}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
  });
  const { token: adminToken } = await loginRes.json();
  if (!adminToken) throw new Error(`admin login failed: ${loginRes.status}`);

  // 2. Create invite
  const invRes = await fetch(`${API}/api/admin/invites`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const { code } = await invRes.json();
  if (!code) throw new Error(`invite creation failed: ${invRes.status}`);

  // 3. Register in the browser and land in the room
  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(`${APP}/?invite=${code}`, { waitUntil: 'networkidle' });
  await page.fill('#nickname', 'E2EUser');
  await page.fill('#password', 'hunter22');
  await page.fill('#confirm', 'hunter22');
  await page.click('button[type="submit"]');

  // 4. Registering lands in the LOBBY — the call is a separate, deliberate
  // step since the lobby split — so join it before claiming to be in a room.
  // The room is then identified by its own controls: the old "1 ONLINE" badge
  // this used to look for no longer exists anywhere in the client, which is
  // what made this check fail silently rather than loudly.
  const joinRoom = page.getByText('Join room', { exact: true });
  const leaveRoom = page.locator('button[title="Leave room"]');
  let inRoom = false;
  try {
    await joinRoom.waitFor({ state: 'visible', timeout: 15000 });
    await joinRoom.click();
    await leaveRoom.waitFor({ state: 'visible', timeout: 15000 });
    inRoom = true;
  } catch {
    /* fall through; the assertions below report what happened */
  }

  // 5. Reload → token persists → back to the lobby (no nickname field). The
  // reload drops the socket, and membership lives on the socket, so the call
  // has to be rejoined — the lobby, not the room, is the correct landing.
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  const persisted = await page.evaluate(() => !document.querySelector('#nickname'));

  // 6. Back into the call, so the delete below happens while in the room.
  try {
    await joinRoom.waitFor({ state: 'visible', timeout: 15000 });
    await joinRoom.click();
    await leaveRoom.waitFor({ state: 'visible', timeout: 15000 });
  } catch {
    /* the assertions below report what happened */
  }

  // 7. Admin deletes the user → the call drops → back at login. Polled rather
  // than slept through: the socket closes, the client retries once, and the
  // rejoin is refused, so the screen lands a beat after the delete instead of
  // instantly — a fixed wait either flakes or wastes time.
  const usersRes = await fetch(`${API}/api/admin/users`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const { users } = await usersRes.json();
  const user = users.find((u) => u.nickname === 'E2EUser');
  await fetch(`${API}/api/admin/users/${user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  // Either screen is a valid signal — 'disconnected' offers "Rejoin room" and
  // 'error' offers "Back to login" — so accept both and click whichever is up.
  const rejoin = page.getByText('Rejoin room', { exact: true });
  const backToLogin = page.getByText('Back to login', { exact: true });
  let dropped = false;
  const dropDeadline = Date.now() + 15000;
  while (Date.now() < dropDeadline) {
    dropped = await page.evaluate(() => {
      const t = document.body.innerText;
      return t.includes('CONNECTION FAILED') || t.includes('CALL INTERRUPTED');
    });
    if (dropped) break;
    await page.waitForTimeout(200);
  }
  if (await rejoin.count()) {
    await rejoin.click();
  } else if (await backToLogin.count()) {
    await backToLogin.click();
  }
  await page.waitForTimeout(1000);
  const kicked = await page.evaluate(() => !!document.querySelector('#nickname'));

  console.log(JSON.stringify({ inRoom, persisted, dropped, kicked, pageErrors }, null, 2));
  await browser.close();
  if (!inRoom || !persisted || !kicked || pageErrors.length) process.exit(1);
}

main().catch((e) => { console.error('SMOKE FAIL', e); process.exit(1); });
