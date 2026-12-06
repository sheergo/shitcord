// Browser preferences were originally saved under a "voxroom_" prefix. All
// reads go through here so those values migrate to the current "shitcord_"
// keys on first use; writes only ever target the new prefix.
const PREFIX = 'shitcord_';
const LEGACY_PREFIX = 'voxroom_';

export function getStorage(key) {
  try {
    const value = localStorage.getItem(PREFIX + key);
    if (value !== null) return value;

    const legacy = localStorage.getItem(LEGACY_PREFIX + key);
    if (legacy === null) return null;

    localStorage.setItem(PREFIX + key, legacy);
    localStorage.removeItem(LEGACY_PREFIX + key);
    return legacy;
  } catch {
    return null; // private mode / storage disabled
  }
}

export function setStorage(key, value) {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch { /* private mode — the setting just won't persist */ }
}

export function removeStorage(key) {
  try {
    localStorage.removeItem(PREFIX + key);
    localStorage.removeItem(LEGACY_PREFIX + key);
  } catch { /* private mode / storage disabled */ }
}
