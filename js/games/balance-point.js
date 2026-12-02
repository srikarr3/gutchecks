import {
  classifyRank,
  el,
  renderResultCard,
  renderDailySummaryCard,
  createAdaptiveTracker,
} from '../engine.js';
import { createDailyRng, createSeededRng, createEntropyRng, getDayNumber, getIstDateKey } from '../random.js';
import {
  loadState,
  updateGameElo,
  recordRoundAttempt,
  recordDailyCompletion,
  getActiveStreakCount,
} from '../storage.js';
import { buildGameShareText } from '../share.js';
import { createChallengePayload, createChallengeUrl } from '../challenge.js';

const BALANCE_THRESHOLDS = [1.0, 2.5, 5.0, 10.0];
const BEAM_LEFT = 45;
const BEAM_RIGHT = 355;
const BEAM_LEN = BEAM_RIGHT - BEAM_LEFT;
const BLOCK_COLORS = ['#3B6EF5', '#F25F4C', '#10B981', '#8B5CF6', '#F59E0B'];

const BAL_MODES = [
  { id: 'auto', label: 'Adaptive Mix' },
  { id: 'standard', label: 'Weights' },
  { id: 'mystery', label: 'Mystery Mass' },
  { id: 'lift', label: '↑ Lift Balloon' },
  { id: 'heavybeam', label: 'Weighted Beam' },
];

function buildWeightsChallenge(rng, roundIdx, tier = 1, isClassic = false, forcedMode = 'auto') {
  const modePick = forcedMode !== 'auto'
    ? forcedMode
    : (isClassic
        ? (roundIdx === 4 ? 'lift' : (roundIdx === 3 ? 'heavybeam' : 'standard'))
        : (tier >= 7 ? rng.pick(['mystery', 'lift', 'heavybeam']) : (tier >= 4 ? rng.pick(['mystery', 'heavybeam', 'standard']) : 'standard')));

  const count = isClassic
    ? (roundIdx < 2 ? 2 : (roundIdx < 4 ? 3 : 4))
    : Math.min(7, Math.max(2, tier <= 1 ? 2 : (tier === 2 ? 3 : (tier <= 4 ? 4 : (tier <= 6 ? 5 : 6)))));
  const maxMass = isClassic ? 8 : (tier >= 5 ? 14 : (tier >= 3 ? 11 : (tier === 2 ? 8 : 6)));
  const hideLabels = modePick === 'mystery' || (!isClassic && tier >= 4 && modePick !== 'standard');
  const hasLift = modePick === 'lift' || (!isClassic && tier >= 7 && modePick === 'auto');
  const beamWeight = modePick === 'heavybeam' ? rng.pick([-4, 4]) : 0; // +4 = right-heavy plank, -4 = left-heavy plank

  const blocks = [];
  const usedPos = [];
  for (let i = 0; i < count; i++) {
    let pos = rng.range(0.06, 0.94);
    for (let t = 0; t < 20; t++) {
      if (usedPos.every((p) => Math.abs(p - pos) > (count >= 6 ? 0.11 : 0.15))) break;
      pos = rng.range(0.06, 0.94);
    }
    usedPos.push(pos);
    const isLift = hasLift && i === count - 1;
    const mass = isLift ? -rng.int(2, 5) : rng.int(1, maxMass);
    blocks.push({ pos, mass, isLift, color: BLOCK_COLORS[i % BLOCK_COLORS.length] });
  }
  const beamMass = Math.abs(beamWeight);
  const beamCom = beamWeight > 0 ? 0.72 : (beamWeight < 0 ? 0.28 : 0.5);
  const totalMass = blocks.reduce((s, b) => s + b.mass, 0) + beamMass;
  const torqueSum = blocks.reduce((s, b) => s + b.mass * b.pos, 0) + beamMass * beamCom;
  const rawCom = totalMass !== 0 ? torqueSum / totalMass : 0.5;
  const comPos = Math.max(0.04, Math.min(0.96, rawCom));
  return { blocks, totalMass, comPos, hideLabels, hasLift, beamWeight };
}

function buildDailyRounds(dateKey) {
  const rng = createDailyRng('balance-point', dateKey);
  return Array.from({ length: 5 }, (_, i) => buildWeightsChallenge(rng, i, 1, true));
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

export function mountBalancePoint({ shell, meta, mode, challenge = null, onSwitchMode, onBackHome, onShareFallback }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyRounds = buildDailyRounds(todayKey);
  const adaptive = createAdaptiveTracker(10, loadState().games[meta.id]?.elo || 1000, (newElo) => updateGameElo(meta.id, newElo));

  let roundIndex = 0;
  let selectedBalMode = 'auto';
  let dailyResults = [];
  let activeChallenge = challenge;

  const updateHud = () => {
    const state = loadState();
    const g = state.games[meta.id];
    shell.setHud({
      roundText: mode === 'classic' ? `Round ${Math.min(roundIndex + 1, 5)} / 5` : `Round ${roundIndex + 1} • T${adaptive.tier}`,
      pbText: meta.formatPb(g.personalBest),
      streakText: String(g.currentRunStreak || 0),
    });
  };

  const showDailySummary = (existing = null) => {
    const state = loadState();
    const g = state.games[meta.id];
    const rec = existing || g.dailyCompletions[todayKey];
    const shareText = buildGameShareText({
      gameName: meta.name,
      mode: 'classic',
      emojis: rec.emojis,
      summary: rec.summary,
      dayNumber,
    });
    shell.stage.innerHTML = '';
    shell.stage.appendChild(renderDailySummaryCard({
      meta,
      dayNumber,
      emojis: rec.emojis,
      summaryStat: rec.summary,
      roundRows: rec.rounds || [],
      dailyStreak: getActiveStreakCount(g, todayKey),
      shareText,
      onShareFallback,
      onPlayEndless: () => onSwitchMode('endless'),
      onBackHome,
    }));
  };

  const renderBeamScene = (ch, { userPos = null, showTrue = false } = {}) => {
    const svg = svgEl('svg', { viewBox: '0 0 400 260', class: 'split-svg' });
    const beamY = 160;
    const tiltDeg = userPos !== null ? Math.max(-14, Math.min(14, (ch.comPos - userPos) * 55)) : 0;
    const pivotX = userPos !== null ? BEAM_LEFT + userPos * BEAM_LEN : 200;

    const group = svgEl('g', {
      transform: userPos !== null ? `rotate(${tiltDeg.toFixed(1)} ${pivotX.toFixed(1)} ${beamY})` : '',
    });

    // Invisible tap halo
    group.appendChild(svgEl('rect', {
      x: BEAM_LEFT - 10, y: 40, width: BEAM_LEN + 20, height: 185, fill: 'transparent',
    }));

    // Beam bar (tapered/thickened half if Weighted Beam is active)
    if (ch.beamWeight) {
      const heavyLeft = ch.beamWeight < 0;
      group.appendChild(svgEl('polygon', {
        points: heavyLeft
          ? `${BEAM_LEFT},${beamY - 14} ${BEAM_RIGHT},${beamY - 3} ${BEAM_RIGHT},${beamY + 5} ${BEAM_LEFT},${beamY + 5}`
          : `${BEAM_LEFT},${beamY - 3} ${BEAM_RIGHT},${beamY - 14} ${BEAM_RIGHT},${beamY + 5} ${BEAM_LEFT},${beamY + 5}`,
        fill: 'currentColor',
      }));
    } else {
      group.appendChild(svgEl('rect', {
        x: BEAM_LEFT, y: beamY - 5, width: BEAM_LEN, height: 10, rx: 5,
        fill: 'currentColor',
      }));
    }

    // Weighted blocks (area scales with mass; lift blocks pull upward with ↑)
    for (const b of ch.blocks) {
      const bx = BEAM_LEFT + b.pos * BEAM_LEN;
      const absM = Math.abs(b.mass);
      const size = ch.hideLabels
        ? 16 + Math.sqrt(absM) * 11
        : 22 + Math.min(12, absM) * 3.0;
      const yTop = b.isLift ? beamY - 26 - size : beamY - 5 - size;
      if (b.isLift) {
        group.appendChild(svgEl('line', {
          x1: bx.toFixed(1), y1: beamY - 5, x2: bx.toFixed(1), y2: yTop + size,
          stroke: b.color, 'stroke-width': 2.5, 'stroke-dasharray': '3 3',
        }));
      }
      group.appendChild(svgEl('rect', {
        x: (bx - size / 2).toFixed(1),
        y: yTop.toFixed(1),
        width: size.toFixed(1),
        height: size.toFixed(1),
        rx: b.isLift ? size / 2 : 6,
        fill: b.color,
        stroke: '#FFFFFF',
        'stroke-width': 2,
      }));
      if (b.isLift || !ch.hideLabels || showTrue) {
        const lbl = svgEl('text', {
          x: bx.toFixed(1),
          y: (yTop + size / 2 + 4).toFixed(1),
          'text-anchor': 'middle',
          fill: '#FFFFFF',
          'font-size': 11,
          'font-weight': 900,
        });
        lbl.textContent = b.isLift ? `↑${absM}` : `${b.mass}`;
        group.appendChild(lbl);
      }
    }

    svg.appendChild(group);

    if (userPos !== null) {
      const ux = BEAM_LEFT + userPos * BEAM_LEN;
      svg.appendChild(svgEl('polygon', {
        points: `${ux},${beamY + 6} ${ux - 14},${beamY + 34} ${ux + 14},${beamY + 34}`,
        fill: '#F25F4C',
      }));
    }

    if (showTrue) {
      const tx = BEAM_LEFT + ch.comPos * BEAM_LEN;
      svg.appendChild(svgEl('polygon', {
        points: `${tx},${beamY + 6} ${tx - 12},${beamY + 32} ${tx + 12},${beamY + 32}`,
        fill: '#10B981',
        opacity: 0.9,
      }));
    }

    return svg;
  };

  const startRound = () => {
    updateHud();
    shell.subbar.innerHTML = '';

    const state = loadState();
    if (mode === 'classic' && roundIndex === 0 && !activeChallenge && state.games[meta.id].dailyCompletions[todayKey]) {
      showDailySummary(state.games[meta.id].dailyCompletions[todayKey]);
      return;
    }

    const roundSeed = activeChallenge ? activeChallenge.seed : `bal-${Date.now()}-${Math.random()}`;
    const ch = activeChallenge
      ? buildWeightsChallenge(createSeededRng(roundSeed), 2, 1, true)
      : (mode === 'classic' ? dailyRounds[roundIndex] : buildWeightsChallenge(createEntropyRng(), roundIndex, adaptive.tier, false, selectedBalMode));

    shell.setInstruction(activeChallenge
      ? `Friend Duel vs ${activeChallenge.sender}: beat ${activeChallenge.targetMetric.toFixed(1)}% error!`
      : (ch.beamWeight
          ? `Weighted Beam! Thick side of the plank adds extra mass (${ch.blocks.length} blocks).`
          : (ch.hasLift
              ? `Upward Lift! Balloon pulls up (↑) while weights push down — find the balance point.`
              : (ch.hideLabels
                  ? `Mystery Mass! Judge each block’s weight by its area (${ch.blocks.length} blocks).`
                  : `Tap along the beam to place the fulcrum under its center of mass (${ch.blocks.length} weights).`))));

    if (mode === 'endless' && !activeChallenge) {
      shell.subbar.appendChild(el('div', { class: 'level-strip' }, BAL_MODES.map((bm) =>
        el('button', {
          type: 'button',
          class: `level-chip ${selectedBalMode === bm.id ? 'is-active' : ''}`,
          text: bm.label,
          onClick: () => {
            if (selectedBalMode !== bm.id) {
              selectedBalMode = bm.id;
              startRound();
            }
          },
        })
      )));
    }

    shell.subbar.appendChild(el('span', {
      class: 'pill pill-accent',
      text: ch.beamWeight
        ? `Heavy ${ch.beamWeight < 0 ? 'Left' : 'Right'} Plank (+${Math.abs(ch.beamWeight)})`
        : (ch.hideLabels
            ? `${ch.blocks.length} Mystery Weights${ch.hasLift ? ' + ↑Lift' : ''}`
            : `${ch.blocks.length} Weights • Net ${ch.totalMass} units`),
    }));
    if (mode === 'endless') {
      shell.subbar.appendChild(el('span', { class: 'pill', text: `Tier ${adaptive.tier} • Elo ${adaptive.skill}` }));
    }

    const wrap = el('div', { class: 'split-canvas-wrap' });
    const svg = renderBeamScene(ch);
    wrap.appendChild(svg);
    shell.stage.innerHTML = '';
    shell.stage.appendChild(wrap);

    svg.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * 400;
      const userPos = Math.max(0, Math.min(1, (svgX - BEAM_LEFT) / BEAM_LEN));
      const errorPct = Math.abs(userPos - ch.comPos) * 100;

      const rank = classifyRank(errorPct, BALANCE_THRESHOLDS);
      if (mode === 'endless' && !activeChallenge) adaptive.record(rank);
      const prevPb = loadState().games[meta.id].personalBest;
      const isNewPb = prevPb === null || errorPct < prevPb;

      recordRoundAttempt(meta.id, {
        isAccurate: rank.accurate,
        pbCandidate: errorPct,
        higherIsBetter: false,
      });

      const fresh = loadState();
      const g = fresh.games[meta.id];

      if (mode === 'classic' && !activeChallenge) {
        dailyResults.push({
          label: `Round ${roundIndex + 1} (${ch.blocks.length} weights)`,
          value: `${errorPct.toFixed(1)}% error`,
          errorPct,
          emoji: rank.emoji,
        });
      }

      const isDailyLast = mode === 'classic' && !activeChallenge && roundIndex === 4;
      if (isDailyLast) {
        const avgErr = dailyResults.reduce((s, r) => s + r.errorPct, 0) / 5;
        recordDailyCompletion(meta.id, {
          emojis: dailyResults.map((r) => r.emoji),
          summary: `Avg ${avgErr.toFixed(1)}% error`,
          avgError: Number(avgErr.toFixed(2)),
          rounds: dailyResults.map(({ label, value, emoji }) => ({ label, value, emoji })),
        }, todayKey);
      }

      updateHud();

      const revWrap = el('div', { class: 'split-canvas-wrap', style: 'max-height:210px; margin:0 auto;' }, [
        renderBeamScene(ch, { userPos, showTrue: true }),
      ]);

      const challengeUrl = createChallengeUrl(createChallengePayload({
        gameId: meta.id,
        seed: roundSeed,
        targetMetric: errorPct,
        higherIsBetter: false,
        label: `${ch.blocks.length} weights`,
        sender: fresh.settings.playerName,
      }));

      const challengeResult = activeChallenge
        ? {
            won: errorPct <= activeChallenge.targetMetric,
            text: errorPct <= activeChallenge.targetMetric
              ? `You beat ${activeChallenge.sender}! (${errorPct.toFixed(1)}% vs ${activeChallenge.targetMetric.toFixed(1)}%)`
              : `${activeChallenge.sender} wins (${errorPct.toFixed(1)}% vs ${activeChallenge.targetMetric.toFixed(1)}%)`,
          }
        : null;
      activeChallenge = null;

      const shareText = mode === 'endless'
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            summary: `${errorPct.toFixed(1)}% balance error`,
          })
        : null;

      shell.stage.innerHTML = '';
      shell.stage.appendChild(renderResultCard({
        rank,
        headline: `${errorPct.toFixed(1)}% balance error`,
        subline: `Center of mass: ${(ch.comPos * 100).toFixed(1)}% • Your fulcrum: ${(userPos * 100).toFixed(1)}%`,
        metrics: [
          { label: 'True CoM', value: `${(ch.comPos * 100).toFixed(1)}%` },
          { label: 'Your Fulcrum', value: `${(userPos * 100).toFixed(1)}%`, highlight: true },
          { label: 'Tilt', value: errorPct <= 1.0 ? 'Balanced!' : (userPos < ch.comPos ? 'Tips Right' : 'Tips Left') },
        ],
        isNewPb,
        pbText: meta.formatPb(g.personalBest),
        runStreak: g.currentRunStreak,
        feedback: 'Green triangle = true center of mass, Coral triangle = your fulcrum.',
        visualEl: revWrap,
        primaryActionLabel: isDailyLast ? 'View Daily Summary' : 'Next Round',
        onPrimaryAction: () => {
          if (isDailyLast) showDailySummary();
          else {
            roundIndex += 1;
            startRound();
          }
        },
        shareText,
        challengeUrl,
        challengeResult,
        onShareFallback,
      }));
    });
  };

  startRound();
  return () => {};
}
