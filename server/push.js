// server/push.js
// Web Push wrapper. Kept separate from index.js so the send path is unit
// testable without a live socket registry.
const webPush = require('web-push');

const BODY_LIMIT = 120;

let configured = false;

// Returns false when VAPID keys are absent OR malformed, so the server can
// start (and the test suite can run) without push configured.
// setVapidDetails validates key lengths and the subject URL and THROWS on bad
// values — unguarded, a push misconfiguration becomes a boot crash.
function configurePush({ publicKey, privateKey, subject }) {
  if (!publicKey || !privateKey || !subject) return false;
  try {
    webPush.setVapidDetails(subject, publicKey, privateKey);
  } catch {
    return false;
  }
  configured = true;
  return true;
}

function isConfigured() {
  return configured;
}

function buildDmPayload({ fromNickname, text, fromUid }) {
  const body = typeof text === 'string' ? text : '';
  return {
    title: fromNickname,
    body: body.length > BODY_LIMIT ? body.slice(0, BODY_LIMIT) : body,
    // One notification per sender: a rapid back-and-forth replaces rather
    // than stacks on the lock screen.
    tag: `dm-${fromUid}`,
    data: { peer: fromNickname, peerUid: fromUid },
  };
}

// 'ok'    — delivered to the push service
// 'gone'  — subscription is dead (404/410): caller must delete the row
// 'error' — transient; leave the row alone
async function sendPush(subscription, payload) {
  if (!configured) return 'error';
  try {
    await webPush.sendNotification(subscription, JSON.stringify(payload));
    return 'ok';
  } catch (err) {
    const status = err && err.statusCode;
    if (status === 404 || status === 410) return 'gone';
    // Spec §7: "Log and drop". Without this the failure is invisible — a
    // contract violation here silently disables push for every device, and
    // Task 8's on-device check cannot tell "not subscribed" from "send failing".
    console.warn('[push] send failed', status || (err && err.message), subscription.endpoint);
    return 'error';
  }
}

module.exports = { configurePush, isConfigured, buildDmPayload, sendPush };
