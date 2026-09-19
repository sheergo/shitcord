// Web Push subscription plumbing. Reads no globals except navigator/window
// feature checks, so the caller supplies the token.

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

export function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}

// What the UI can offer this visitor.
export function pushSupport() {
  // Guard all three globals, not just the two feature flags. Firefox keeps
  // `PushManager` while dropping the `Notification` global when web
  // notifications are disabled at browser level, so reading
  // `Notification.permission` below would be a ReferenceError — thrown during
  // Room's render, and there is no error boundary in this app.
  if (!('serviceWorker' in navigator)
      || !('PushManager' in window)
      || !('Notification' in window)) {
    // iOS can never push from a Safari tab — it needs the installed PWA.
    if (isIos() && !isStandalone()) return 'ios-install';
    return 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  return 'ready';
}

export async function enablePush(token) {
  if (pushSupport() !== 'ready') return false;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return false;

  const registration = await navigator.serviceWorker.ready;
  const res = await fetch('/api/push/key');
  const { key } = await res.json();
  if (!key) return false;

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key),
  });
  // Named `saveRes`, not `res`: `res` above already holds the /api/push/key
  // response in this same function scope, and redeclaring it is a SyntaxError.
  const saveRes = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(subscription.toJSON()),
  });
  if (!saveRes.ok) return false;
  return true;
}

// Called on every launch: if a subscription already exists it is re-POSTed,
// which re-syncs the server after the browser rotates an endpoint. Upsert on
// the server makes this idempotent.
export async function syncExistingSubscription(token) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  if (Notification.permission !== 'granted') return false;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return false;
  await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(subscription.toJSON()),
  });
  return true;
}
