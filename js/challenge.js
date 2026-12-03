/**
 * Short, human-readable Friend Challenge URLs (#duel=...) + Player Name Validation.
 * Keeps backward compatibility with legacy #c=... base64 links.
 */

import { hashString } from './random.js';

const GAME_TO_CODE = {
  'feel-the-time': 'ft',
  'beat-keeper': 'bk',
  'quick-count': 'qc',
  'split-it': 'sp',
  'hold-the-hue': 'hh',
  'blind-drop': 'bd',
  'balance-point': 'bp',
  'which-is-bigger': 'wb',
  'sprint': 'sr',
};

const CODE_TO_GAME = Object.fromEntries(
  Object.entries(GAME_TO_CODE).map(([id, code]) => [code, id])
);

const HIGHER_IS_BETTER = new Set(['quick-count', 'sprint']);

export function validatePlayerName(raw) {
  const cleaned = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) {
    return { valid: false, cleaned: '', error: 'Please enter your name (2–18 characters).' };
  }
  if (cleaned.length < 2) {
    return { valid: false, cleaned, error: 'Name must be at least 2 characters.' };
  }
  if (cleaned.length > 18) {
    return { valid: false, cleaned: cleaned.slice(0, 18), error: 'Name must be 18 characters or less.' };
  }
  if (!/^[A-Za-z0-9 _-]+$/.test(cleaned)) {
    return { valid: false, cleaned, error: 'Use only letters, numbers, spaces, hyphens (-), or underscores (_).' };
  }
  return { valid: true, cleaned, error: '' };
}

export function makeShortSeed(rawSeed) {
  const s = String(rawSeed || '');
  if (/^[a-z0-9]{4,8}$/i.test(s)) return s.toLowerCase();
  const h = hashString(s || `${Date.now()}-${Math.random()}`);
  return h.toString(36).padStart(6, '0').slice(0, 6);
}

function toBase64UrlDecode(b64) {
  const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function createChallengePayload({ gameId, seed, targetMetric, higherIsBetter, label = '', sender = '' }) {
  const nameCheck = validatePlayerName(sender);
  return {
    g: gameId,
    s: makeShortSeed(seed),
    m: Number(Number(targetMetric).toFixed(1)),
    h: higherIsBetter !== undefined ? (higherIsBetter ? 1 : 0) : (HIGHER_IS_BETTER.has(gameId) ? 1 : 0),
    l: String(label).slice(0, 40),
    n: nameCheck.valid ? nameCheck.cleaned : 'Player',
  };
}

export function createChallengeUrl(payload) {
  const code = GAME_TO_CODE[payload.g];
  const base = typeof window !== 'undefined'
    ? `${window.location.origin}${window.location.pathname}`
    : './';
  if (!code) return base;

  const seed = makeShortSeed(payload.s);
  const metric = Number(Number(payload.m).toFixed(1));
  const senderSlug = encodeURIComponent(String(payload.n || 'Player').trim().replace(/\s+/g, '_'));
  return `${base}#duel=${code}~${seed}~${metric}~${senderSlug}`;
}

export function buildChallengeMessage({ gameName, metricText, url, sender }) {
  const who = validatePlayerName(sender).cleaned || 'A friend';
  const stat = metricText ? ` (${metricText})` : '';
  return `${who} challenged you in ${gameName}${stat} on GUT CHECK!\nPlay the exact same round: ${url}`;
}

/**
 * Formats a named duel verdict showing who beat whom and both players' scores.
 */
export function resolveChallengeResult(challenge, won, myScoreText, targetScoreText) {
  if (!challenge) return null;
  const sender = validatePlayerName(challenge.sender).cleaned || challenge.sender || 'Challenger';
  const oppCheck = validatePlayerName(challenge.opponent);
  const opponent = oppCheck.valid ? oppCheck.cleaned : 'You';
  const scoreSummary = `(${opponent}: ${myScoreText} vs ${sender}: ${targetScoreText})`;
  const text = won
    ? `${opponent} beat ${sender}! ${scoreSummary}`
    : `${sender} beat ${opponent}! ${scoreSummary}`;
  return { won: Boolean(won), opponent, sender, text };
}

export function parseChallengeHash(hashStr = typeof window !== 'undefined' ? window.location.hash : '') {
  if (!hashStr) return null;

  // 1. New short readable format: #duel=sp~4k9x2p~1.2~Srikar
  const duelMatch = hashStr.match(/duel=([a-z]{2})~([a-z0-9]{3,12})~(-?\d+(?:\.\d+)?)~([A-Za-z0-9_%\-+.]+)/i);
  if (duelMatch) {
    const gameId = CODE_TO_GAME[duelMatch[1].toLowerCase()];
    const metric = Number(duelMatch[3]);
    if (!gameId || !Number.isFinite(metric)) return null;
    let sender = 'A friend';
    try {
      sender = decodeURIComponent(duelMatch[4]).replace(/_/g, ' ').trim();
    } catch {
      sender = duelMatch[4].replace(/_/g, ' ');
    }
    const nameCheck = validatePlayerName(sender);
    return {
      gameId,
      seed: duelMatch[2],
      targetMetric: metric,
      higherIsBetter: HIGHER_IS_BETTER.has(gameId),
      label: '',
      sender: nameCheck.valid ? nameCheck.cleaned : 'A friend',
      scores: null,
    };
  }

  // 2. Legacy base64 format: #c=...
  if (hashStr.includes('c=')) {
    try {
      const match = hashStr.match(/c=([A-Za-z0-9\-_]+)/);
      if (!match) return null;
      const data = JSON.parse(toBase64UrlDecode(match[1]));
      if (!data || typeof data !== 'object' || !GAME_TO_CODE[data.g]) return null;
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

  return null;
}

export function clearChallengeHash() {
  if (typeof window !== 'undefined' && window.history && window.location.hash) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
}
