// scripts/e2e-smoke.js — admin invite → browser register → room → reload persists → admin delete → kicked to login
// Requires: playwright-core (`npm i -D playwright-core` if not already installed) and Chrome at /usr/bin/google-chrome.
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
  try {
    await page.waitForSelector('text=online', { timeout: 10000 });
  } catch {
    /* fall through; the assertions below report what happened */
  }
  await page.waitForTimeout(2000);
  // The online badge is CSS-uppercased ("1 ONLINE"), so compare case-insensitively.
  const inRoom = await page.evaluate(() => document.body.innerText.toLowerCase().includes('1 online'));

  // 4. Reload → token persists → straight to the room (no nickname field)
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  const persisted = await page.evaluate(() => !document.querySelector('#nickname'));

  // 5. Admin deletes the user → the call drops → Rejoin → back at login
  const usersRes = await fetch(`${API}/api/admin/users`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const { users } = await usersRes.json();
  const user = users.find((u) => u.nickname === 'E2EUser');
  await fetch(`${API}/api/admin/users/${user.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  await page.waitForTimeout(2000);
  // The client's onclose may surface 'disconnected' ("Rejoin room") OR 'error'
  // ("Back to login") — accept either screen as the kicked signal.
  const interrupted = await page.evaluate(() => document.body.innerText.includes('CALL INTERRUPTED'));
  const failed = await page.evaluate(() => document.body.innerText.includes('CONNECTION FAILED'));
  const dropped = interrupted || failed;
  if (interrupted) {
    await page.getByText('Rejoin room', { exact: true }).click();
    await page.waitForTimeout(1000);
  } else if (failed) {
    await page.getByText('Back to login', { exact: true }).click();
    await page.waitForTimeout(1000);
  }
  const kicked = await page.evaluate(() => !!document.querySelector('#nickname'));

  console.log(JSON.stringify({ inRoom, persisted, dropped, kicked, pageErrors }, null, 2));
  await browser.close();
  if (!inRoom || !persisted || !kicked || pageErrors.length) process.exit(1);
}

main().catch((e) => { console.error('SMOKE FAIL', e); process.exit(1); });
