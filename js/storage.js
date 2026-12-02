import { getIstDateKey, getPreviousIstDateKey } from './random.js';

const STORAGE_KEY = 'gutcheck_v1';

export const GAME_IDS = [
  'feel-the-time',
  'beat-keeper',
  'quick-count',
  'split-it',
  'hold-the-hue',
];

export const BONUS_GAME_IDS = [
  'blind-drop',
  'balance-point',
  'which-is-bigger',
];

export const ALL_GAME_IDS = [...GAME_IDS, ...BONUS_GAME_IDS];

function defaultGameState() {
  return {
    personalBest: null,
    bestDailyMetric: null,
    elo: 1000,
    unlockedLevel: 1,
    currentRunStreak: 0,
    bestRunStreak: 0,
    dailyStreak: 0,
    lastDailyDate: null,
    totalPlayed: 0,
    dailyCompletions: {},
  };
}

export function createDefaultState() {
  const games = {};
  for (const id of ALL_GAME_IDS) {
    games[id] = defaultGameState();
  }
  return {
    version: 1,
    settings: {
      theme: null, // null -> follow prefers-color-scheme on first load
      sound: true,
      visualFlash: false,
      useCalibration: false,
      playerName: '',
    },
    calibration: {
      medianMs: null,
      samples: [],
      updatedAt: null,
    },
    overall: {
      dailyStreak: 0,
      bestDailyStreak: 0,
      lastDailyDate: null,
      sprintBest: 0,
      duelWins: 0,
      duelPlayed: 0,
    },
    feelTheTimeBias: [],
    games,
  };
}

let memoryFallback = null;

function readRaw() {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors
  }
  return memoryFallback;
}

function writeRaw(json) {
  memoryFallback = json;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, json);
    }
  } catch {
    // Ignore quota/private mode errors
  }
}

function mergeState(parsed) {
  const base = createDefaultState();
  if (!parsed || typeof parsed !== 'object') return base;

  base.settings = { ...base.settings, ...(parsed.settings || {}) };
  base.calibration = { ...base.calibration, ...(parsed.calibration || {}) };
  base.overall = { ...base.overall, ...(parsed.overall || {}) };
  if (Array.isArray(parsed.feelTheTimeBias)) {
    base.feelTheTimeBias = parsed.feelTheTimeBias.slice(-60);
  }
  if (parsed.games && typeof parsed.games === 'object') {
    for (const id of ALL_GAME_IDS) {
      if (parsed.games[id]) {
        base.games[id] = { ...defaultGameState(), ...parsed.games[id] };
        if (!base.games[id].dailyCompletions || typeof base.games[id].dailyCompletions !== 'object') {
          base.games[id].dailyCompletions = {};
        }
      }
    }
  }
  return base;
}

export function loadState() {
  const raw = readRaw();
  if (!raw) return createDefaultState();
  try {
    return mergeState(JSON.parse(raw));
  } catch {
    return createDefaultState();
  }
}

export function saveState(state) {
  writeRaw(JSON.stringify(state));
}

export function updateState(mutator) {
  const state = loadState();
  mutator(state);
  saveState(state);
  return state;
}

/**
 * Compute active streak value without mutating stored history.
 */
export function getActiveStreakCount(streakObj, todayKey = getIstDateKey()) {
  if (!streakObj || !streakObj.lastDailyDate || !streakObj.dailyStreak) return 0;
  const prevKey = getPreviousIstDateKey(todayKey);
  if (streakObj.lastDailyDate === todayKey || streakObj.lastDailyDate === prevKey) {
    return streakObj.dailyStreak;
  }
  return 0;
}

function bumpStreak(streakObj, todayKey) {
  const prevKey = getPreviousIstDateKey(todayKey);
  if (streakObj.lastDailyDate === todayKey) return;
  if (streakObj.lastDailyDate === prevKey) {
    streakObj.dailyStreak = (streakObj.dailyStreak || 0) + 1;
  } else {
    streakObj.dailyStreak = 1;
  }
  streakObj.lastDailyDate = todayKey;
  if ('bestDailyStreak' in streakObj) {
    streakObj.bestDailyStreak = Math.max(streakObj.bestDailyStreak || 0, streakObj.dailyStreak);
  }
}

/**
 * Prune daily completion records older than 30 entries to stay compact.
 */
function pruneCompletions(completions) {
  const keys = Object.keys(completions).sort();
  if (keys.length <= 30) return;
  for (let i = 0; i < keys.length - 30; i++) {
    delete completions[keys[i]];
  }
}

export function recordDailyCompletion(gameId, summary, todayKey = getIstDateKey()) {
  return updateState((state) => {
    const g = state.games[gameId];
    if (!g) return;
    g.dailyCompletions[todayKey] = {
      ...summary,
      completedAt: new Date().toISOString(),
    };
    pruneCompletions(g.dailyCompletions);
    bumpStreak(g, todayKey);
    bumpStreak(state.overall, todayKey);
  });
}

export function recordRoundAttempt(gameId, { isAccurate, pbCandidate, higherIsBetter = false }) {
  return updateState((state) => {
    const g = state.games[gameId];
    if (!g) return;
    g.totalPlayed += 1;
    if (isAccurate) {
      g.currentRunStreak += 1;
      g.bestRunStreak = Math.max(g.bestRunStreak, g.currentRunStreak);
    } else {
      g.currentRunStreak = 0;
    }
    if (pbCandidate !== null && pbCandidate !== undefined && Number.isFinite(pbCandidate)) {
      if (g.personalBest === null) {
        g.personalBest = pbCandidate;
      } else if (higherIsBetter ? pbCandidate > g.personalBest : pbCandidate < g.personalBest) {
        g.personalBest = pbCandidate;
      }
    }
  });
}

export function recordTimeBiasSample(sample) {
  return updateState((state) => {
    state.feelTheTimeBias.push({
      targetMs: sample.targetMs,
      actualMs: sample.actualMs,
      errorMs: sample.errorMs,
      biasPct: sample.biasPct,
      level: sample.level || 1,
      ts: Date.now(),
    });
    if (state.feelTheTimeBias.length > 60) {
      state.feelTheTimeBias = state.feelTheTimeBias.slice(-60);
    }
  });
}

export function computeTimeBiasSummary(samples) {
  if (!samples || samples.length === 0) {
    return {
      count: 0,
      avgBiasPct: 0,
      avgErrorMs: 0,
      direction: 'neutral', // 'fast' | 'slow' | 'neutral'
      label: 'Play a round to reveal your internal clock bias.',
      shortLabel: 'No bias data yet',
    };
  }
  const count = samples.length;
  const avgBiasPct = samples.reduce((sum, s) => sum + s.biasPct, 0) / count;
  const avgErrorMs = samples.reduce((sum, s) => sum + s.errorMs, 0) / count;
  const absPct = Math.abs(avgBiasPct);

  // Negative errorMs means user stopped early -> internal clock thinks time passed faster -> runs fast
  if (absPct < 0.5) {
    return {
      count,
      avgBiasPct,
      avgErrorMs,
      direction: 'neutral',
      label: 'Your internal clock is dead-on calibrated (within 0.5%).',
      shortLabel: 'Internal clock is dead-on',
    };
  }
  const direction = avgBiasPct < 0 ? 'fast' : 'slow';
  const rounded = absPct >= 10 ? Math.round(absPct) : Number(absPct.toFixed(1));
  return {
    count,
    avgBiasPct,
    avgErrorMs,
    direction,
    label: `Your internal clock runs ${rounded}% ${direction}.`,
    shortLabel: `Your internal clock runs ${rounded}% ${direction}`,
  };
}

export function getDailyProgress(state, todayKey = getIstDateKey()) {
  const completedIds = GAME_IDS.filter((id) => Boolean(state.games[id]?.dailyCompletions?.[todayKey]));
  return {
    completedIds,
    remainingIds: GAME_IDS.filter((id) => !completedIds.includes(id)),
    completedCount: completedIds.length,
    totalCount: GAME_IDS.length,
    isAllComplete: completedIds.length === GAME_IDS.length,
  };
}

export function getEffectiveCalibrationMs(state) {
  if (!state?.settings?.useCalibration) return 0;
  const med = state?.calibration?.medianMs;
  return typeof med === 'number' && Number.isFinite(med) && med > 0 ? med : 0;
}

export function resetAllData() {
  const fresh = createDefaultState();
  saveState(fresh);
  return fresh;
}

export function updateGameElo(gameId, newElo) {
  return updateState((state) => {
    const g = state.games[gameId];
    if (g && Number.isFinite(newElo)) {
      g.elo = Math.max(800, Math.min(2800, Math.round(newElo)));
    }
  });
}

export function recordSprintBest(score) {
  let isNewBest = false;
  updateState((state) => {
    const prev = state.overall.sprintBest || 0;
    if (score > prev) {
      state.overall.sprintBest = score;
      isNewBest = true;
    }
  });
  return isNewBest;
}

export function recordDuelResult(won) {
  return updateState((state) => {
    state.overall.duelPlayed = (state.overall.duelPlayed || 0) + 1;
    if (won) state.overall.duelWins = (state.overall.duelWins || 0) + 1;
  });
}

/**
 * Compute an overall Arcade Gut Rating (0-1000), archetype title, radar axes, and earned badges.
 */
export function computeGutProfile(state, todayKey = getIstDateKey()) {
  const g = state.games || {};
  const scoreForLower = (pb, perfect, floor) => {
    if (pb === null || pb === undefined) return 0;
    if (pb <= perfect) return 200;
    if (pb >= floor) return 25;
    return Math.round(200 - ((pb - perfect) / (floor - perfect)) * 175);
  };

  const timePts = scoreForLower(g['feel-the-time']?.personalBest, 40, 1200);
  const beatPts = scoreForLower(g['beat-keeper']?.personalBest, 12, 120);
  const countPb = g['quick-count']?.personalBest;
  const countPts = countPb ? Math.min(200, Math.max(30, countPb * 14)) : 0;
  const splitPts = scoreForLower(g['split-it']?.personalBest, 0.8, 12);
  const huePts = scoreForLower(g['hold-the-hue']?.personalBest, 2.5, 30);

  const rating = timePts + beatPts + countPts + splitPts + huePts;
  const radarAxes = [
    { label: 'Time', value: Math.max(0.12, timePts / 200) },
    { label: 'Rhythm', value: Math.max(0.12, beatPts / 200) },
    { label: 'Vision', value: Math.max(0.12, countPts / 200) },
    { label: 'Geometry', value: Math.max(0.12, splitPts / 200) },
    { label: 'Colour', value: Math.max(0.12, huePts / 200) },
  ];
  const totalPlayed = ALL_GAME_IDS.reduce((s, id) => s + (g[id]?.totalPlayed || 0), 0);
  const dailyDone = getDailyProgress(state, todayKey).completedCount;

  let title = 'Curious Rookie';
  if (rating >= 860) title = 'Quantum Intuition';
  else if (rating >= 700) title = 'Calibrated Savant';
  else if (rating >= 500) title = 'Sharp Sensor';
  else if (rating >= 260) title = 'Warming Up';

  const badges = [
    {
      id: 'atomic-clock',
      name: 'Atomic Pulse',
      desc: '≤50 ms in Feel the Time',
      earned: g['feel-the-time']?.personalBest !== null && g['feel-the-time']?.personalBest <= 50,
    },
    {
      id: 'metronome',
      name: 'Human Metronome',
      desc: '≤15 ms drift in Beat Keeper',
      earned: g['beat-keeper']?.personalBest !== null && g['beat-keeper']?.personalBest <= 15,
    },
    {
      id: 'eagle-eye',
      name: 'Eagle Eye',
      desc: 'Reach 10+ dots in Quick Count',
      earned: (g['quick-count']?.personalBest || 0) >= 10,
    },
    {
      id: 'euclid',
      name: 'Laser Caliper',
      desc: '≤1.0% error in Split It',
      earned: g['split-it']?.personalBest !== null && g['split-it']?.personalBest <= 1.0,
    },
    {
      id: 'tetrachromat',
      name: 'Tetrachromat',
      desc: '≤3.0 ΔE in Hold the Hue',
      earned: g['hold-the-hue']?.personalBest !== null && g['hold-the-hue']?.personalBest <= 3.0,
    },
    {
      id: 'daily-sweep',
      name: 'Daily Sweep',
      desc: 'Complete all 5 Classic games',
      earned: dailyDone === GAME_IDS.length || Object.keys(g['feel-the-time']?.dailyCompletions || {}).some((d) =>
        GAME_IDS.every((id) => Boolean(g[id]?.dailyCompletions?.[d]))
      ),
    },
  ];

  return {
    rating,
    title,
    radarAxes,
    sprintBest: state.overall?.sprintBest || 0,
    totalPlayed,
    badges,
    earnedCount: badges.filter((b) => b.earned).length,
  };
}
