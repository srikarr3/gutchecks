/**
 * Zero-backend Friend Challenge encoding/decoding via URL hash (#c=...).
 * Lets users send exact seeded rounds to friends and compare scores locally.
 */

const VALID_GAMES = new Set([
  'feel-the-time',
  'beat-keeper',
  'quick-count',
  'split-it',
  'hold-the-hue',
  'blind-drop',
  'balance-point',
  'which-is-bigger',
  'sprint',
]);

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64) {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function createChallengePayload({ gameId, seed, targetMetric, higherIsBetter = false, label = '', sender = '', scores = null }) {
  const payload = {
    g: gameId,
    s: String(seed).slice(0, 48),
    m: Number(Number(targetMetric).toFixed(2)),
    h: higherIsBetter ? 1 : 0,
    l: String(label).slice(0, 64),
    n: String(sender || 'A friend').slice(0, 24),
  };
  if (Array.isArray(scores) && scores.length > 0) {
    payload.r = scores.slice(0, 5).map((v) => Number(Number(v).toFixed(2)));
  }
  return payload;
}

export function createChallengeUrl(payload) {
  const encoded = toBase64Url(JSON.stringify(payload));
  const base = typeof window !== 'undefined'
    ? `${window.location.origin}${window.location.pathname}`
    : './';
  return `${base}#c=${encoded}`;
}

export function parseChallengeHash(hashStr = typeof window !== 'undefined' ? window.location.hash : '') {
  if (!hashStr || !hashStr.includes('c=')) return null;
  try {
    const match = hashStr.match(/c=([A-Za-z0-9\-_]+)/);
    if (!match) return null;
    const data = JSON.parse(fromBase64Url(match[1]));
    if (!data || typeof data !== 'object' || !VALID_GAMES.has(data.g)) return null;
    if (typeof data.m !== 'number' || !Number.isFinite(data.m)) return null;
    return {
      gameId: data.g,
      seed: String(data.s || 'duel'),
      targetMetric: data.m,
      higherIsBetter: Boolean(data.h),
      label: String(data.l || ''),
      sender: String(data.n || 'A friend'),
      scores: Array.isArray(data.r) ? data.r : null,
    };
  } catch {
    return null;
  }
}

export function clearChallengeHash() {
  if (typeof window !== 'undefined' && window.history && window.location.hash) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
}
