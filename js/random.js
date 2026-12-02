/**
 * Deterministic IST (Indian Standard Time, UTC+05:30) seeded randomness for GUT CHECK.
 * Ensures identical Classic daily challenges at 00:00 IST regardless of device locale.
 */

const IST_OFFSET_MS = 5.5 * 3600 * 1000; // +05:30
const EPOCH_IST_DAY_MS = Date.UTC(2026, 10, 1, 0, 0, 0); // 2026-11-01 IST

function toIstShiftedDate(date = new Date()) {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

export function getIstDateKey(date = new Date()) {
  const ist = toIstShiftedDate(date);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getPreviousIstDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d - 1));
  const py = prev.getUTCFullYear();
  const pm = String(prev.getUTCMonth() + 1).padStart(2, '0');
  const pd = String(prev.getUTCDate()).padStart(2, '0');
  return `${py}-${pm}-${pd}`;
}

export function getDayNumber(date = new Date()) {
  const ist = toIstShiftedDate(date);
  const istMidnight = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  return Math.max(1, Math.floor((istMidnight - EPOCH_IST_DAY_MS) / 86400000) + 1);
}

export function getIstResetCountdown(now = new Date()) {
  const ist = toIstShiftedDate(now);
  const nextMidnightIst = Date.UTC(
    ist.getUTCFullYear(),
    ist.getUTCMonth(),
    ist.getUTCDate() + 1,
    0,
    0,
    0
  );
  const diffSec = Math.max(0, Math.floor((nextMidnightIst - ist.getTime()) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);
  const seconds = diffSec % 60;
  return {
    hours,
    minutes,
    seconds,
    formatted: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
  };
}

/**
 * 32-bit FNV-1a + Murmur finalizer string hash.
 */
export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Mulberry32 PRNG returning floats in [0, 1).
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSeededRng(seedKey) {
  const next = mulberry32(typeof seedKey === 'number' ? seedKey : hashString(seedKey));

  return {
    next,
    range(min, max) {
      return min + next() * (max - min);
    },
    int(min, maxInclusive) {
      return Math.floor(next() * (maxInclusive - min + 1)) + min;
    },
    pick(list) {
      return list[Math.floor(next() * list.length)];
    },
    shuffle(list) {
      const copy = list.slice();
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
  };
}

export function createDailyRng(gameId, dateKey = getIstDateKey()) {
  return createSeededRng(`gutcheck:ist:${dateKey}:${gameId}`);
}

/**
 * High-entropy PRNG for Endless mode using crypto.getRandomValues when available.
 */
export function createEntropyRng() {
  let seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      seed = (seed ^ buf[0]) >>> 0;
    }
  } catch {
    // Fallback to timestamp + Math.random seed
  }
  return createSeededRng(seed);
}
