// scripts/e2e-smoke.js — admin invite → browser register → room → reload persists → admin delete → kicked to login
// Requires: playwright-core (declared in the root package.json) and Google Chrome.
// Start the backend with ADMIN_PASSWORD=adminpass JWT_SECRET=devsecret DB_PATH=:memory: APP_ORIGIN=http://localhost:5173,
// the client dev server on :5173, then: ADMIN_PASSWORD=adminpass npm run e2e
// Set CHROME_PATH if Chrome is not installed in Playwright's standard location.
const { chromium } = require("playwright-core");

const API = "http://localhost:3001";
const APP = "http://localhost:5173";

async function main() {
  // 1. Admin login
  const loginRes = await fetch(`${API}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
  });
  const { token: adminToken } = await loginRes.json();
  if (!adminToken) throw new Error(`admin login failed: ${loginRes.status}`);

  // 2. Create invite
  const invRes = await fetch(`${API}/api/admin/invites`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const { code } = await invRes.json();
  if (!code) throw new Error(`invite creation failed: ${invRes.status}`);

  // 3. Register in the browser and land in the room
  const launchOptions = process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: "chrome" };
  const browser = await chromium.launch({
    ...launchOptions,
    args: [
      "--no-sandbox",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  });
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  await page.goto(`${APP}/?invite=${code}`, { waitUntil: "networkidle" });
  await page.fill("#nickname", "E2EUser");
  await page.fill("#password", "hunter22");
  await page.fill("#confirm", "hunter22");
  await page.click('button[type="submit"]');

  // Registration lands in the lobby. Join the room to exercise the call UI.
  await page
    .getByRole("button", { name: "Join room" })
    .waitFor({ timeout: 10000 });
  await page.getByRole("button", { name: "Join room" }).click();
  await page.getByTitle("Leave room").waitFor({ timeout: 15000 });
  const inRoom = await page.getByTitle("Leave room").isVisible();

  // 4. Simulate a session saved under the pre-rename keys, then reload.
  // The old keys must migrate to shitcord_* and the session must survive.
  await page.evaluate(() => {
    const token = localStorage.getItem("shitcord_token");
    localStorage.removeItem("shitcord_token");
    localStorage.removeItem("shitcord_nickname");
    localStorage.removeItem("shitcord_muted");
    localStorage.removeItem("shitcord_deafened");
    localStorage.removeItem("shitcord_user_volumes");
    localStorage.setItem("voxroom_token", token);
    localStorage.setItem("voxroom_nickname", "E2EUser");
    localStorage.setItem("voxroom_muted", "true");
    localStorage.setItem("voxroom_deafened", "true");
    localStorage.setItem(
      "voxroom_user_volumes",
      JSON.stringify({ Milo: { gain: 0.5, muted: false } }),
    );
  });
  await page.reload({ waitUntil: "networkidle" });
  await page
    .getByRole("button", { name: "Join room" })
    .waitFor({ timeout: 15000 });
  const persisted = await page.evaluate(
    () => !document.querySelector("#nickname"),
  );
  const migrated = await page.evaluate(() => ({
    token: !!localStorage.getItem("shitcord_token"),
    muted: localStorage.getItem("shitcord_muted") === "true",
    deafened: localStorage.getItem("shitcord_deafened") === "true",
    volumes: !!localStorage.getItem("shitcord_user_volumes"),
    oldSessionKeysGone:
      !localStorage.getItem("voxroom_token") &&
      !localStorage.getItem("voxroom_muted") &&
      !localStorage.getItem("voxroom_deafened") &&
      !localStorage.getItem("voxroom_user_volumes"),
  }));

  // 6. Back into the call, so the delete below happens while in the room.
  try {
    await joinRoom.waitFor({ state: "visible", timeout: 15000 });
    await joinRoom.click();
    await leaveRoom.waitFor({ state: "visible", timeout: 15000 });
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
  const user = users.find((u) => u.nickname === "E2EUser");
  await fetch(`${API}/api/admin/users/${user.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${adminToken}` },
  });

  // Either screen is a valid signal — 'disconnected' offers "Rejoin room" and
  // 'error' offers "Back to login" — so accept both and click whichever is up.
  const rejoin = page.getByText("Rejoin room", { exact: true });
  const backToLogin = page.getByText("Back to login", { exact: true });
  let dropped = false;
  const dropDeadline = Date.now() + 15000;
  while (Date.now() < dropDeadline) {
    dropped = await page.evaluate(() => {
      const t = document.body.innerText;
      return t.includes("CONNECTION FAILED") || t.includes("CALL INTERRUPTED");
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
  const kicked = await page.evaluate(
    () => !!document.querySelector("#nickname"),
  );
  // The login form is the first place the nickname is read; it must migrate
  // the old key and prefill the input from it.
  const nicknameMigrated = await page.evaluate(() => {
    const input = document.querySelector("#nickname");
    return (
      !!input &&
      input.value === "E2EUser" &&
      localStorage.getItem("shitcord_nickname") === "E2EUser" &&
      !localStorage.getItem("voxroom_nickname")
    );
  });

  console.log(
    JSON.stringify(
      {
        inRoom,
        persisted,
        migrated,
        nicknameMigrated,
        dropped,
        kicked,
        pageErrors,
      },
      null,
      2,
    ),
  );
  await browser.close();
  if (
    !inRoom ||
    !persisted ||
    !migrated.token ||
    !migrated.muted ||
    !migrated.deafened ||
    !migrated.volumes ||
    !migrated.oldSessionKeysGone ||
    !nicknameMigrated ||
    !dropped ||
    !kicked ||
    pageErrors.length
  )
    process.exit(1);
}

main().catch((e) => {
  console.error("SMOKE FAIL", e);
  process.exit(1);
});
