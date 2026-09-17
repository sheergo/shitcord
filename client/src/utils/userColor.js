// Deterministic nickname → color mapping. Every client computes the same
// color for the same nickname, so each user looks identical everywhere
// (grid, room chat, DMs) on every device.
export const USER_COLORS = [
  '#5865F2', '#57F287', '#FEE75C', '#EB459E', '#ED4245', '#FAA61A',
  '#45C9F0', '#9B59B6', '#1ABC9C', '#E67E22', '#3498DB', '#2ECC71',
];

// djb2 string hash
function hashNickname(nickname) {
  let h = 5381;
  for (let i = 0; i < nickname.length; i++) {
    h = ((h << 5) + h + nickname.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function userColor(nickname) {
  return USER_COLORS[hashNickname(nickname) % USER_COLORS.length];
}
