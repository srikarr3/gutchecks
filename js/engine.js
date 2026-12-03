import { copyShareText, buildGameShareText, getShareBaseUrl } from './share.js';
import { playRankSound, playNewPbFanfare } from './audio.js';
import { launchConfetti } from './celebrate.js';
import { showToast } from './toast.js';
import { loadState } from './storage.js';
import { validatePlayerName, parseChallengeHash, createChallengePayload, createChallengeUrl, buildChallengeMessage } from './challenge.js';
import { openNamePromptModal } from './invite.js';

export const RANKS = {
  ATOMIC: { index: 0, tier: 'atomic', label: 'Atomic', emoji: '🟦', accurate: true },
  SWISS: { index: 1, tier: 'swiss', label: 'Swiss Watch', emoji: '🟩', accurate: true },
  QUARTZ: { index: 2, tier: 'quartz', label: 'Quartz', emoji: '🟨', accurate: true },
  WALL: { index: 3, tier: 'wall', label: 'Wall Clock', emoji: '🟧', accurate: false },
  SUNDIAL: { index: 4, tier: 'sundial', label: 'Sundial', emoji: '🟥', accurate: false },
};

/**
 * Classify a lower-is-better error metric against [atomicMax, swissMax, quartzMax, wallMax].
 */
export function classifyRank(errorVal, thresholds) {
  const [t0, t1, t2, t3] = thresholds;
  if (errorVal <= t0) return RANKS.ATOMIC;
  if (errorVal <= t1) return RANKS.SWISS;
  if (errorVal <= t2) return RANKS.QUARTZ;
  if (errorVal <= t3) return RANKS.WALL;
  return RANKS.SUNDIAL;
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const LEAGUES = [
  { name: 'Bronze', min: 0, color: '#C27C43' },
  { name: 'Silver', min: 1100, color: '#64748B' },
  { name: 'Gold', min: 1300, color: '#D99B06' },
  { name: 'Platinum', min: 1550, color: '#0891B2' },
  { name: 'Master', min: 1850, color: '#7C3AED' },
  { name: 'Grandmaster', min: 2200, color: '#E11D48' },
];

export function getLeague(elo = 1000) {
  let active = LEAGUES[0];
  for (const lg of LEAGUES) {
    if (elo >= lg.min) active = lg;
  }
  return active;
}

/**
 * Elo-inspired Adaptive Skill Engine for Endless mode.
 * Supports persisted starting Elo, streak multipliers, and League promotion callbacks.
 */
export function createAdaptiveTracker(maxTier = 10, initialElo = 1000, onEloChange = null) {
  let skill = Number.isFinite(initialElo) ? initialElo : 1000;
  let streak = 0;
  let lastDelta = 0;

  const getTier = () => {
    const raw = Math.floor((skill - 1000) / 145) + 1;
    return Math.max(1, Math.min(maxTier, raw));
  };

  return {
    get skill() { return Math.round(skill); },
    get tier() { return getTier(); },
    get league() { return getLeague(skill); },
    get difficulty() { return Math.max(0, (skill - 1000) / 1000); },
    get streak() { return streak; },
    get lastDelta() { return lastDelta; },
    record(rank) {
      if (!rank) return getTier();
      const prevLeague = getLeague(skill).name;
      const baseDeltas = [145, 80, 18, -55, -125];
      const base = baseDeltas[rank.index] ?? 0;

      if (rank.index <= 1) {
        streak += 1;
      } else if (rank.index >= 3) {
        streak = 0;
      }

      const mult = base > 0 ? 1 + Math.min(0.85, (streak - 1) * 0.18) : 1;
      lastDelta = Math.round(base * mult);
      skill = Math.max(850, Math.min(2800, skill + lastDelta));
      const nextLeague = getLeague(skill).name;
      if (typeof onEloChange === 'function') {
        onEloChange(Math.round(skill), prevLeague !== nextLeague ? nextLeague : null);
      }
      if (prevLeague !== nextLeague && lastDelta > 0) {
        showToast(`Promoted to ${nextLeague} League!`, { tone: 'accent' });
      }
      return getTier();
    },
    reset() {
      skill = 1000;
      streak = 0;
      lastDelta = 0;
    },
  };
}

export const GAMES_META = [
  {
    id: 'feel-the-time',
    name: 'Feel the Time',
    shortName: 'Time',
    tagline: 'Count hidden seconds by gut instinct.',
    instruction: 'Press Start, count in silence, then press Stop at the target.',
    colorToken: 'time',
    pbUnit: 'ms',
    higherIsBetter: false,
    formatPb: (val) => (val === null || val === undefined ? '—' : `±${Math.round(val)} ms`),
    howToPlay: {
      steps: [
        'Read the target duration (e.g. 7.30 s) and press Start.',
        'Count silently without looking at a clock, then press Stop.',
        'Classic plays 5 IST-seeded rounds (L1 → L4); Endless adapts via Elo (T1–T10).',
      ],
      cases: [
        { name: 'L1 Blank', detail: 'Pure silent internal clock estimation.' },
        { name: 'L2 Decoys', detail: 'Oscillating counters and floating shapes try to break your count.' },
        { name: 'L3 Fake Clock', detail: 'Live stopwatch runs 15–35% faster or slower than reality.' },
        { name: 'L4 Interrupt', detail: 'Random freeze overlay pauses time mid-count (pause excluded).' },
        { name: 'L5 Echo Memory', detail: 'Target flashes briefly then hides — remember both target & elapsed time.' },
        { name: 'L6 Chaos Combo', detail: 'Lying clock + visual decoys + sudden pause interrupt combined.' },
        { name: 'Target Ranges', detail: 'Endless lets you filter Short (1–5s), Mid (5–12s), or Long (12–25s).' },
      ],
      escalation: 'Hitting Swiss Watch (≤150 ms) unlocks L2–L6 and boosts your Elo Tier.',
      ranksNote: '🟦 ≤50ms · 🟩 ≤150ms · 🟨 ≤400ms · 🟧 ≤1000ms',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="20" cy="22" r="13" stroke="currentColor" stroke-width="2.75"/>
      <path d="M16 5h8M20 5v4M20 22l5.5-5.5" stroke="currentColor" stroke-width="2.75" stroke-linecap="round"/>
      <circle cx="20" cy="22" r="2" fill="currentColor"/>
    </svg>`,
  },
  {
    id: 'beat-keeper',
    name: 'Beat Keeper',
    shortName: 'Beat',
    tagline: 'Lock onto tempo and tap 8 beats solo.',
    instruction: 'Follow 4 cue beats, then tap the next 8 beats on tempo.',
    colorToken: 'beat',
    pbUnit: 'ms',
    higherIsBetter: false,
    formatPb: (val) => (val === null || val === undefined ? '—' : `±${Math.round(val)} ms`),
    howToPlay: {
      steps: [
        'Tap the pad once to start a count-in (audio clicks or visual flash).',
        'Keep the pulse going solo for 8 taps.',
        'Use Visual-Flash Mode anytime if Bluetooth/device audio adds lag.',
      ],
      cases: [
        { name: 'Pure Tempo', detail: '4 downbeat cues at 50–210 BPM, tap the next 8 beats.' },
        { name: 'Off-Beat (&)', detail: 'Hear downbeats 1–4, then tap the syncopated "&" half-beats.' },
        { name: 'Double-Time 2×', detail: 'Hear 4 slow beats, tap 8 eighth-notes at double speed.' },
        { name: 'Half-Time 0.5×', detail: 'Hear 4 fast beats, tap 8 half-time beats.' },
        { name: 'Silent Cues (3 & 4)', detail: 'Cue skips beat 3 (and 4 at high Elo) — hold rhythm across silence.' },
        { name: '3/4 Waltz', detail: '3-beat count-in before tapping your 8 beats.' },
      ],
      escalation: 'Classic showcases Tempo, Off-Beat, 2×, and Silent Cue 3; Endless mixes all styles.',
      ranksNote: '🟦 ≤15ms · 🟩 ≤30ms · 🟨 ≤55ms · 🟧 ≤90ms',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M12 33h16l-3.5-22h-9L12 33Z" stroke="currentColor" stroke-width="2.75" stroke-linejoin="round"/>
      <path d="M20 27l7-14" stroke="currentColor" stroke-width="2.75" stroke-linecap="round"/>
      <circle cx="27" cy="13" r="2.5" fill="currentColor"/>
    </svg>`,
  },
  {
    id: 'quick-count',
    name: 'Quick Count',
    shortName: 'Count',
    tagline: 'Spot exact dot counts in a split-second flash.',
    instruction: 'Watch the flash of dots, then pick the count you saw.',
    colorToken: 'count',
    pbUnit: 'dots',
    higherIsBetter: true,
    formatPb: (val) => (val === null || val === undefined ? '—' : `${val} dots`),
    howToPlay: {
      steps: [
        'Read the active filter rule (all dots, one colour, one shape, or large size).',
        'Tap Flash Dots — they appear briefly (400 ms down to 130 ms).',
        'Endless increases N after every exact hit and ends on your first miss.',
      ],
      cases: [
        { name: 'Flash Count', detail: 'Pure N-dot perception with numbered verification on reveal.' },
        { name: '2–4 Colour Filter', detail: 'Count only one target colour while ignoring up to 3 decoy colours.' },
        { name: 'Shape Filter', detail: 'Count only Triangles, Squares, or Circles among mixed shapes.' },
        { name: 'Size Filter', detail: 'Count only Large dots while ignoring small distractors.' },
        { name: 'Drifting Motion', detail: 'At Tier 7+, dots drift live during the flash.' },
      ],
      escalation: 'Use Endless mode chips to isolate Colour, Shape, Size, or play Adaptive Mix.',
      ranksNote: '🟦 Exact · 🟩 ±1 · 🟨 ±2 · 🟧 ±3–4',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="12" cy="13" r="3.5" fill="currentColor"/>
      <circle cx="27" cy="11" r="3.5" fill="currentColor"/>
      <circle cx="20" cy="21" r="3.5" fill="currentColor"/>
      <circle cx="11" cy="28" r="3.5" fill="currentColor"/>
      <circle cx="28" cy="27" r="3.5" fill="currentColor"/>
    </svg>`,
  },
  {
    id: 'split-it',
    name: 'Split It',
    shortName: 'Split',
    tagline: 'Eyeball ratios, angles, and √2 / √3 areas.',
    instruction: 'Tap or drag directly on the canvas to hit the geometric target.',
    colorToken: 'split',
    pbUnit: '%',
    higherIsBetter: false,
    formatPb: (val) => (val === null || val === undefined ? '—' : `${val.toFixed(1)}%`),
    howToPlay: {
      steps: [
        'Tap or drag directly on the canvas to estimate the target.',
        'Classic runs 5 escalating IST rounds; Endless adapts from T1 to T10.',
        'Use Endless category chips to practice Lines, Angles, 2D Centers, or Areas.',
      ],
      cases: [
        { name: 'Line Ratios', detail: 'Midpoint (50%), Thirds (1/3), 2/5, 3/8, 1/6, and Golden Ratio (φ ≈ 61.8%) on tilted segments.' },
        { name: 'Angle & Bisector', detail: 'Estimate unticked angles (8°–174°) or bisect between two given rays.' },
        { name: 'Circle Center', detail: 'Find the exact 2D center of an unmarked circle.' },
        { name: 'Triangle Centroid', detail: 'Locate the 2D center of mass inside an arbitrary triangle.' },
        { name: 'Area Scaling (√)', detail: 'Double It (√2×), Triple It (√3×), Quad It (2×), Half It (1/√2×), & Circle 2×/3×.' },
      ],
      escalation: 'Clean precision unlocks steeper tilts, 2D centroids, and √n area traps.',
      ranksNote: '🟦 ≤1.0% · 🟩 ≤2.5% · 🟨 ≤5.0% · 🟧 ≤10.0%',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M6 20h28" stroke="currentColor" stroke-width="2.75" stroke-linecap="round"/>
      <path d="M6 15v10M34 15v10" stroke="currentColor" stroke-width="2.75" stroke-linecap="round"/>
      <path d="M20 9v22" stroke="currentColor" stroke-width="2.75" stroke-linecap="round" stroke-dasharray="3 4"/>
      <circle cx="20" cy="20" r="3.5" fill="currentColor"/>
    </svg>`,
  },
  {
    id: 'hold-the-hue',
    name: 'Hold the Hue',
    shortName: 'Hue',
    tagline: 'Memorize colours and rebuild them from memory.',
    instruction: 'Study the swatch before it vanishes, then match it.',
    colorToken: 'hue',
    pbUnit: 'ΔE',
    higherIsBetter: false,
    formatPb: (val) => (val === null || val === undefined ? '—' : `${val.toFixed(1)} ΔE`),
    howToPlay: {
      steps: [
        'Study the colour swatch (or pair) before it hides.',
        'Tune Hue, Saturation, and Lightness sliders to match the target.',
        'Scored using CIE76 perceptual colour distance (ΔE*ab).',
      ],
      cases: [
        { name: 'Memory Match', detail: '3.0s → 1.5s → 700ms single-swatch recall including muted shades.' },
        { name: 'Complement 180°', detail: 'Study a colour, then dial its exact opposite across the hue wheel.' },
        { name: 'Gradient Gap', detail: 'Bridge two anchor colours by dialing the exact perceptual midpoint.' },
        { name: 'Sequence Order', detail: 'Recall 3, 4, or 5 colours in left-to-right order among tight decoys.' },
      ],
      escalation: 'High Elo cuts study time down to 0.7s, uses near-grayscale shades, and expands to 5-colour sequences.',
      ranksNote: '🟦 ≤3.0 ΔE · 🟩 ≤7.0 · 🟨 ≤14.0 · 🟧 ≤25.0',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect x="7" y="8" width="16" height="24" rx="5" fill="currentColor" opacity="0.35"/>
      <rect x="17" y="8" width="16" height="24" rx="5" stroke="currentColor" stroke-width="2.75"/>
    </svg>`,
  },
];

export const BONUS_GAMES_META = [
  {
    id: 'blind-drop',
    name: 'Blind Drop',
    shortName: 'Drop',
    isBonus: true,
    tagline: 'Predict when a hidden ball hits the target.',
    instruction: 'Watch the ball enter the tunnel, then tap when it hits the green line.',
    colorToken: 'drop',
    pbUnit: 'ms',
    higherIsBetter: false,
    formatPb: (val) => (val === null || val === undefined ? '—' : `±${Math.round(val)} ms`),
    howToPlay: {
      steps: [
        'Press Launch Ball to watch it travel toward the black Blind Zone.',
        'Track its motion inside the tunnel and tap when it crosses the green gate.',
        'Pick any physics curve directly in Endless or let Adaptive Mix choose.',
      ],
      cases: [
        { name: 'Linear', detail: 'Constant velocity — steady internal rhythm.' },
        { name: 'Gravity', detail: 'Ball accelerates into the tunnel (t^1.6 to t^2.05).' },
        { name: 'Friction', detail: 'Ball decelerates smoothly inside the tunnel (t^0.52).' },
        { name: 'Pendulum Ease', detail: 'Smooth S-curve: speeds up in the middle, glides at the ends.' },
        { name: 'Wall Rebound', detail: 'Bounces off the far right wall and hits the gate on the return!' },
      ],
      escalation: 'Higher Elo shrinks the visible runway from 46% down to 14%.',
      ranksNote: '🟦 ≤35ms · 🟩 ≤80ms · 🟨 ≤160ms · 🟧 ≤320ms',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect x="8" y="13" width="24" height="14" rx="5" fill="currentColor" opacity="0.22" stroke="currentColor" stroke-width="2.5"/>
      <circle cx="11" cy="8" r="3.5" fill="currentColor"/>
      <path d="M8 33h24" stroke="currentColor" stroke-width="2.75" stroke-linecap="round"/>
      <circle cx="29" cy="33" r="2.5" fill="currentColor"/>
    </svg>`,
  },
  {
    id: 'balance-point',
    name: 'Balance Point',
    shortName: 'Balance',
    isBonus: true,
    tagline: 'Find the exact center of mass on a beam.',
    instruction: 'Tap where the fulcrum balances all weights on the beam.',
    colorToken: 'balance',
    pbUnit: '%',
    higherIsBetter: false,
    formatPb: (val) => (val === null || val === undefined ? '—' : `${val.toFixed(1)}%`),
    howToPlay: {
      steps: [
        'Check each block’s weight (or visual size) and distance from the ends.',
        'Tap along the beam to place the fulcrum under the center of mass.',
        'Classic runs 5 escalating rounds; Endless unlocks Mystery & Lift physics.',
      ],
      cases: [
        { name: 'Standard Weights', detail: '2 to 7 numbered blocks with varied torque leverage.' },
        { name: 'Mystery Mass', detail: 'Numbers hidden — judge each block’s mass purely by its area.' },
        { name: '↑ Lift Balloon', detail: 'Upward buoyancy block pulls up while weights push down.' },
        { name: 'Weighted Beam', detail: 'Tapered plank has built-in heavy mass on one side.' },
      ],
      escalation: 'Solved rounds add up to 7 blocks and combine Mystery Mass with upward Lift.',
      ranksNote: '🟦 ≤1.0% · 🟩 ≤2.5% · 🟨 ≤5.0% · 🟧 ≤10.0%',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M6 21h28" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
      <rect x="8" y="11" width="8" height="8" rx="2" fill="currentColor"/>
      <rect x="25" y="14" width="6" height="5" rx="1.5" fill="currentColor" opacity="0.7"/>
      <path d="M20 22l-5 10h10l-5-10Z" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>
    </svg>`,
  },
  {
    id: 'which-is-bigger',
    name: 'Which Is Bigger?',
    shortName: 'Bigger',
    isBonus: true,
    tagline: 'Spot the larger shape area in a split second.',
    instruction: 'Compare both shapes and tap whichever one has the larger area.',
    colorToken: 'bigger',
    pbUnit: 'ms',
    higherIsBetter: false,
    formatPb: (val) => (val === null || val === undefined ? '—' : `${Math.round(val)} ms`),
    howToPlay: {
      steps: [
        'Two contrasting shapes appear side by side.',
        'Tap the shape with the larger total area as fast as possible (or use ← / →).',
        'Wrong picks score Sundial; fast accurate picks climb your Elo.',
      ],
      cases: [
        { name: 'Basic Polygons', detail: 'Circles, squares, equilateral triangles, diamonds & tilted rectangles.' },
        { name: 'Hollow Ring', detail: 'Donut ring area (outer minus inner hole) vs solid shapes.' },
        { name: '4-Dot Cluster', detail: 'Compare 4 smaller circles combined (4πr²) against a single large shape.' },
        { name: 'L-Shape Polyomino', detail: 'Tilted L-bars challenging mental area integration.' },
      ],
      escalation: 'Higher Elo shrinks area gaps from 35% down to 3.5%.',
      ranksNote: '🟦 ≤650ms · 🟩 ≤1100ms · 🟨 ≤1700ms · 🟧 >1700ms',
    },
    iconSvg: `<svg viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <circle cx="13" cy="20" r="8" stroke="currentColor" stroke-width="2.75"/>
      <rect x="23" y="11" width="12" height="18" rx="3" fill="currentColor" opacity="0.28" stroke="currentColor" stroke-width="2.75"/>
    </svg>`,
  },
];

export const ALL_GAMES_META = [...GAMES_META, ...BONUS_GAMES_META];

export function getGameMeta(gameId) {
  return ALL_GAMES_META.find((g) => g.id === gameId);
}

/**
 * Helper to create DOM elements concisely.
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') {
      node.className = v;
    } else if (k === 'text') {
      node.textContent = v;
    } else if (k === 'html') {
      node.innerHTML = v;
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'dataset' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        node.dataset[dk] = dv;
      }
    } else {
      node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

/**
 * Build the shared focused game shell.
 */
export function createGameShell({
  container,
  meta,
  mode,
  onModeChange,
  onBack,
  onShowInfo,
}) {
  container.innerHTML = '';

  const root = el('div', {
    class: `game-view accent-${meta.colorToken}`,
  });

  const backBtn = el('button', {
    type: 'button',
    class: 'btn btn-ghost btn-sm',
    onClick: onBack,
  }, [
    el('span', { text: '←', 'aria-hidden': 'true' }),
    el('span', { text: 'Arcade' }),
  ]);

  const classicBtn = el('button', {
    type: 'button',
    class: `seg-btn ${mode === 'classic' ? 'is-active' : ''}`,
    text: 'Classic',
    onClick: () => mode !== 'classic' && onModeChange('classic'),
  });

  const endlessBtn = el('button', {
    type: 'button',
    class: `seg-btn ${mode === 'endless' ? 'is-active' : ''}`,
    text: 'Endless',
    onClick: () => mode !== 'endless' && onModeChange('endless'),
  });

  const modeSwitch = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Game Mode' }, [
    classicBtn,
    endlessBtn,
  ]);

  const infoBtn = onShowInfo
    ? el('button', {
        type: 'button',
        class: 'icon-btn info-icon-btn',
        'aria-label': `How to play ${meta.name}`,
        title: `How to play ${meta.name}`,
        text: '?',
        onClick: () => onShowInfo(meta),
      })
    : null;

  const roundBadge = el('span', { class: 'hud-pill', text: 'Round 1' });
  const pbBadge = el('span', { class: 'hud-pill hud-pill-muted', text: 'PB: —' });
  const streakBadge = el('span', { class: 'hud-pill hud-pill-warm', text: 'Streak: 0' });

  const header = el('header', { class: 'game-topbar' }, [
    el('div', { class: 'game-topbar-left', style: 'display:flex;align-items:center;gap:6px;' }, [backBtn, infoBtn]),
    el('div', { class: 'game-topbar-center' }, [modeSwitch]),
    el('div', { class: 'game-topbar-right' }, [roundBadge, pbBadge, streakBadge]),
  ]);

  const titleRow = el('div', { class: 'game-heading' }, [
    el('div', { class: 'game-heading-icon', html: meta.iconSvg }),
    el('div', { class: 'game-heading-text' }, [
      el('h1', { class: 'game-title', text: meta.name }),
      el('p', { class: 'game-instruction', text: meta.instruction }),
    ]),
  ]);

  const subbar = el('div', { class: 'game-subbar' });
  const stage = el('main', { class: 'game-stage' });

  root.append(header, titleRow, subbar, stage);
  container.appendChild(root);

  return {
    root,
    stage,
    subbar,
    setInstruction(text) {
      titleRow.querySelector('.game-instruction').textContent = text;
    },
    setHud({ roundText, pbText, streakText }) {
      if (roundText !== undefined) roundBadge.textContent = roundText;
      if (pbText !== undefined) pbBadge.textContent = `PB: ${pbText}`;
      if (streakText !== undefined) streakBadge.textContent = `Streak: ${streakText}`;
    },
  };
}

/**
 * Common Result Card rendered inside the game stage after every attempt.
 */
export function renderResultCard({
  rank,
  headline,
  subline,
  metrics = [], // [{ label, value, highlight? }]
  isNewPb = false,
  pbText = '',
  runStreak = 0,
  feedback = '',
  visualEl = null,
  primaryActionLabel = 'Next Round',
  onPrimaryAction,
  secondaryActionLabel = null,
  onSecondaryAction = null,
  shareText = null,
  challengeUrl = null,
  challengeResult = null, // { won: boolean, text: string }
  onShareFallback = null,
}) {
  const rankBadge = el('div', { class: `rank-pill rank-${rank.tier}` }, [
    el('span', { class: 'rank-emoji', text: rank.emoji, 'aria-hidden': 'true' }),
    el('span', { text: rank.label }),
  ]);

  const badges = [rankBadge];
  if (isNewPb) {
    badges.push(el('span', { class: 'badge-pb', text: 'New Personal Best!' }));
  } else if (pbText) {
    badges.push(el('span', { class: 'badge-muted', text: `Best: ${pbText}` }));
  }
  if (runStreak > 0) {
    badges.push(el('span', { class: 'badge-streak', text: `${runStreak} accurate in a row` }));
  }

  const challengeBanner = challengeResult
    ? el('div', {
        class: `challenge-outcome ${challengeResult.won ? 'is-win' : 'is-loss'}`,
        text: challengeResult.text,
      })
    : null;

  const metricsGrid = metrics.length
    ? el('div', { class: 'result-metrics' }, metrics.map((m) =>
        el('div', { class: `metric-box ${m.highlight ? 'is-highlight' : ''}` }, [
          el('span', { class: 'metric-label', text: m.label }),
          el('span', { class: 'metric-value', text: m.value }),
        ])
      ))
    : null;

  const actions = [];
  const primaryBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-lg',
    text: primaryActionLabel,
    onClick: () => {
      if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'instant' });
      onPrimaryAction();
    },
  });
  actions.push(primaryBtn);

  if (secondaryActionLabel && onSecondaryAction) {
    actions.push(el('button', {
      type: 'button',
      class: 'btn btn-secondary btn-lg',
      text: secondaryActionLabel,
      onClick: onSecondaryAction,
    }));
  }

  if (shareText) {
    const baseShareText = shareText.includes('\n')
      ? shareText
      : [
          shareText.split(' | ')[0],
          `${rank.emoji} ${rank.label} · ${headline}`,
          metrics.length ? metrics.map((m) => `${m.label}: ${m.value}`).join(' · ') : subline,
          runStreak > 0 ? `Accurate Streak: ${runStreak} · Play: ${getShareBaseUrl()}` : `Play: ${getShareBaseUrl()}`,
        ].filter(Boolean).join('\n');

    const richShareText = challengeResult?.text
      ? (() => {
          const lines = baseShareText.split('\n');
          lines.splice(Math.min(2, lines.length), 0, `⚔️ ${challengeResult.text}`);
          return lines.join('\n');
        })()
      : baseShareText;

    const shareBtn = el('button', {
      type: 'button',
      class: 'btn btn-secondary btn-lg',
      text: 'Share Result',
    });
    shareBtn.addEventListener('click', async () => {
      const res = await copyShareText(richShareText, { onFallback: onShareFallback });
      if (res.ok) {
        showToast('Result card copied!', { tone: 'success' });
        const orig = shareBtn.textContent;
        shareBtn.textContent = 'Copied!';
        setTimeout(() => { shareBtn.textContent = orig; }, 1800);
      }
    });
    actions.push(shareBtn);
  }

  if (challengeUrl) {
    const duelBtn = el('button', {
      type: 'button',
      class: 'btn btn-secondary btn-lg',
      text: 'Challenge Friend',
    });
    const performChallengeCopy = async (senderName) => {
      const hashIdx = challengeUrl.indexOf('#');
      const parsed = hashIdx >= 0 ? parseChallengeHash(challengeUrl.slice(hashIdx)) : null;
      const finalUrl = parsed
        ? createChallengeUrl(createChallengePayload({ ...parsed, sender: senderName }))
        : challengeUrl;
      const gMeta = parsed ? getGameMeta(parsed.gameId) : null;
      const msg = buildChallengeMessage({
        gameName: gMeta ? gMeta.name : 'GUT CHECK',
        metricText: headline,
        url: finalUrl,
        sender: senderName,
      });
      const res = await copyShareText(msg, { onFallback: onShareFallback });
      if (res.ok) {
        showToast(`Challenge link copied as ${senderName}!`, { tone: 'accent' });
        duelBtn.textContent = 'Challenge Copied!';
        setTimeout(() => { duelBtn.textContent = 'Challenge Friend'; }, 2000);
      }
    };
    duelBtn.addEventListener('click', () => {
      const curName = loadState().settings.playerName;
      const check = validatePlayerName(curName);
      const modalRoot = typeof document !== 'undefined' ? document.getElementById('modal-root') : null;
      if (!check.valid && modalRoot) {
        openNamePromptModal({
          modalRoot,
          title: 'Enter Your Name to Challenge',
          subtitle: 'Your friend will see your name on the short duel link.',
          confirmLabel: 'Copy Challenge',
          onConfirm: (cleaned) => { performChallengeCopy(cleaned); },
        });
      } else {
        performChallengeCopy(check.valid ? check.cleaned : 'Player');
      }
    });
    actions.push(duelBtn);
  }

  const card = el('div', { class: 'result-card anim-pop' }, [
    challengeBanner,
    el('div', { class: 'result-badges' }, badges),
    el('div', { class: 'result-headline', text: headline }),
    subline ? el('p', { class: 'result-subline', text: subline }) : null,
    metricsGrid,
    visualEl ? el('div', { class: 'result-visual' }, [visualEl]) : null,
    feedback ? el('p', { class: 'result-feedback', text: feedback }) : null,
    el('div', { class: 'result-actions' }, actions),
  ]);

  // Tactile audio + celebratory confetti + keep viewport anchored at top on mobile
  queueMicrotask(() => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
    if (isNewPb) playNewPbFanfare();
    else playRankSound(rank.tier);
    if (rank.tier === 'atomic' || isNewPb) {
      launchConfetti(card.parentElement || card, { count: isNewPb ? 32 : 22 });
    }
  });

  return card;
}

/**
 * Common Daily Set Summary Card shown after completing all 5 Daily rounds.
 */
export function renderDailySummaryCard({
  meta,
  dayNumber,
  emojis = [],
  summaryStat,
  roundRows = [], // [{ label, value, emoji }]
  extraNote = '',
  extraEl = null,
  dailyStreak = 1,
  shareText,
  onShareFallback,
  onPlayEndless,
  onBackHome,
}) {
  const grid = el('div', { class: 'daily-emoji-grid', 'aria-label': 'Round accuracy grid' },
    emojis.map((em) => el('span', { class: 'daily-emoji-cell', text: em }))
  );

  const rowsList = el('div', { class: 'daily-round-list' },
    roundRows.map((r) =>
      el('div', { class: 'daily-round-row' }, [
        el('span', { class: 'daily-round-label', text: r.label }),
        el('span', { class: 'daily-round-val' }, [
          el('span', { text: r.value }),
          el('span', { text: ` ${r.emoji}` }),
        ]),
      ])
    )
  );

  const finalShareText = (shareText && shareText.includes('\n'))
    ? shareText
    : buildGameShareText({
        gameName: meta.name,
        mode: 'classic',
        emojis,
        summary: summaryStat,
        rounds: roundRows,
        biasNote: extraNote,
        streak: dailyStreak,
        dayNumber,
      });

  const shareBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-lg',
    text: 'Copy Share Card',
  });
  shareBtn.addEventListener('click', async () => {
    const res = await copyShareText(finalShareText, { onFallback: onShareFallback });
    if (res.ok) {
      showToast('Classic score card copied!', { tone: 'success' });
      shareBtn.textContent = 'Copied to Clipboard!';
      setTimeout(() => { shareBtn.textContent = 'Copy Share Card'; }, 2000);
    }
  });

  const card = el('div', { class: 'result-card daily-summary-card anim-pop' }, [
    el('span', { class: 'badge-pb', text: `Classic #${dayNumber} IST Complete` }),
    el('h2', { class: 'result-headline', text: summaryStat }),
    grid,
    extraNote ? el('p', { class: 'result-subline', text: extraNote }) : null,
    rowsList,
    extraEl,
    el('p', {
      class: 'streak-calm-note',
      text: `${meta.name} Classic streak: ${dailyStreak} ${dailyStreak === 1 ? 'day' : 'days'}. Next IST set drops at 00:00 IST.`,
    }),
    el('div', { class: 'result-actions' }, [
      shareBtn,
      el('button', {
        type: 'button',
        class: 'btn btn-secondary btn-lg',
        text: 'Play Endless',
        onClick: onPlayEndless,
      }),
      el('button', {
        type: 'button',
        class: 'btn btn-ghost btn-lg',
        text: 'Back to Arcade',
        onClick: onBackHome,
      }),
    ]),
  ]);

  queueMicrotask(() => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
    playNewPbFanfare();
    launchConfetti(card.parentElement || card, { count: 36 });
  });

  return card;
}

/**
 * Reusable signed trend sparkline SVG (used in Feel the Time bias profile).
 */
export function createSignedSparklineSvg(values, { width = 320, height = 74, maxAbs = 25 } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'bias-sparkline');
  svg.setAttribute('aria-label', 'Historical timing bias trend');

  const padX = 10;
  const padY = 10;
  const midY = height / 2;
  const usableW = width - padX * 2;
  const usableH = (height - padY * 2) / 2;

  // Center zero line
  const zeroLine = document.createElementNS(ns, 'line');
  zeroLine.setAttribute('x1', padX);
  zeroLine.setAttribute('x2', width - padX);
  zeroLine.setAttribute('y1', midY);
  zeroLine.setAttribute('y2', midY);
  zeroLine.setAttribute('stroke', 'currentColor');
  zeroLine.setAttribute('stroke-opacity', '0.22');
  zeroLine.setAttribute('stroke-dasharray', '4 4');
  svg.appendChild(zeroLine);

  if (!values || values.length === 0) return svg;

  const clampedMax = Math.max(maxAbs, ...values.map((v) => Math.abs(v)), 5);
  const pts = values.map((v, idx) => {
    const x = values.length === 1 ? width / 2 : padX + (idx / (values.length - 1)) * usableW;
    // Negative bias (fast) goes slightly above or below? Put fast (-) below, slow (+) above or vice versa; label clearly in UI.
    const y = midY - Math.max(-1, Math.min(1, v / clampedMax)) * usableH;
    return { x, y, v };
  });

  if (pts.length > 1) {
    const path = document.createElementNS(ns, 'path');
    const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'var(--accent)');
    path.setAttribute('stroke-width', '2.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
  }

  for (const p of pts) {
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', p.x.toFixed(1));
    dot.setAttribute('cy', p.y.toFixed(1));
    dot.setAttribute('r', pts.length > 20 ? '2.5' : '3.5');
    dot.setAttribute('fill', Math.abs(p.v) <= 2 ? 'var(--rank-swiss)' : 'var(--accent)');
    svg.appendChild(dot);
  }

  return svg;
}

/**
 * 5-Axis Gut Radar SVG chart showing player strengths across core senses.
 */
export function createGutRadarSvg(axes, { size = 210 } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('class', 'gut-radar-svg');
  svg.setAttribute('aria-label', '5-axis intuition radar chart');

  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.34;
  const count = axes.length;

  const ptAt = (idx, scale) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / count;
    return {
      x: cx + Math.cos(angle) * radius * scale,
      y: cy + Math.sin(angle) * radius * scale,
    };
  };

  // Concentric pentagon rings
  for (const ringScale of [0.33, 0.66, 1.0]) {
    const pts = axes.map((_, i) => {
      const p = ptAt(i, ringScale);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    }).join(' ');
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', pts);
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', 'currentColor');
    poly.setAttribute('stroke-opacity', ringScale === 1 ? '0.24' : '0.12');
    poly.setAttribute('stroke-width', '1.25');
    svg.appendChild(poly);
  }

  // Axis spokes + labels
  axes.forEach((ax, i) => {
    const outer = ptAt(i, 1);
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', cx);
    line.setAttribute('y1', cy);
    line.setAttribute('x2', outer.x.toFixed(1));
    line.setAttribute('y2', outer.y.toFixed(1));
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-opacity', '0.14');
    svg.appendChild(line);

    const lblPt = ptAt(i, 1.24);
    const txt = document.createElementNS(ns, 'text');
    txt.setAttribute('x', lblPt.x.toFixed(1));
    txt.setAttribute('y', (lblPt.y + 3).toFixed(1));
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('font-size', '10.5');
    txt.setAttribute('font-weight', '800');
    txt.setAttribute('fill', 'currentColor');
    txt.setAttribute('opacity', '0.82');
    txt.textContent = ax.label;
    svg.appendChild(txt);
  });

  // Data polygon
  const dataPts = axes.map((ax, i) => {
    const p = ptAt(i, Math.max(0.1, Math.min(1, ax.value)));
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(' ');
  const shape = document.createElementNS(ns, 'polygon');
  shape.setAttribute('points', dataPts);
  shape.setAttribute('fill', 'var(--accent)');
  shape.setAttribute('fill-opacity', '0.26');
  shape.setAttribute('stroke', 'var(--accent)');
  shape.setAttribute('stroke-width', '2.5');
  shape.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(shape);

  axes.forEach((ax, i) => {
    const p = ptAt(i, Math.max(0.1, Math.min(1, ax.value)));
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', p.x.toFixed(1));
    dot.setAttribute('cy', p.y.toFixed(1));
    dot.setAttribute('r', '3.5');
    dot.setAttribute('fill', 'var(--accent)');
    svg.appendChild(dot);
  });

  return svg;
}
