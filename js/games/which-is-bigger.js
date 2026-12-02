import {
  RANKS,
  classifyRank,
  el,
  renderResultCard,
  renderDailySummaryCard,
  createAdaptiveTracker,
} from '../engine.js';
import { createDailyRng, createSeededRng, createEntropyRng, getDayNumber, getIstDateKey } from '../random.js';
import {
  loadState,
  recordRoundAttempt,
  recordDailyCompletion,
  updateGameElo,
  getActiveStreakCount,
} from '../storage.js';
import { buildGameShareText } from '../share.js';
import { createChallengePayload, createChallengeUrl } from '../challenge.js';

const BIGGER_THRESHOLDS = [650, 1100, 1700, 2600];
const BASIC_SHAPES = ['circle', 'square', 'triangle', 'rect', 'diamond'];
const ALL_SHAPES = ['circle', 'square', 'triangle', 'rect', 'diamond', 'ring', 'cluster', 'lshape'];

export function buildAreaPair(rng, tier = 1, isClassic = false, roundIdx = 0) {
  const baseArea = rng.range(4400, 7000);
  const minGap = isClassic ? Math.max(1.07, 1.24 - roundIdx * 0.04) : Math.max(1.035, 1.28 - (tier - 1) * 0.03);
  const maxGap = isClassic ? Math.max(1.12, 1.32 - roundIdx * 0.04) : Math.max(1.07, 1.38 - (tier - 1) * 0.032);
  const factor = rng.range(minGap, maxGap);

  const leftBigger = rng.next() < 0.5;
  const areaA = leftBigger ? baseArea * factor : baseArea;
  const areaB = leftBigger ? baseArea : baseArea * factor;

  const pool = (isClassic && roundIdx >= 3) || tier >= 2 ? ALL_SHAPES : BASIC_SHAPES;
  const typeA = rng.pick(pool);
  let typeB = rng.pick(pool);
  if (typeB === typeA) {
    typeB = pool[(pool.indexOf(typeA) + rng.int(1, pool.length - 1)) % pool.length];
  }

  return {
    left: { type: typeA, area: areaA, rot: rng.range(-28, 28), aspect: rng.range(1.45, 2.1) },
    right: { type: typeB, area: areaB, rot: rng.range(-28, 28), aspect: rng.range(1.45, 2.1) },
    winner: leftBigger ? 'left' : 'right',
    pctDiff: ((factor - 1) * 100),
  };
}

export function renderShapeSvg(spec, colorHex) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 200 180');
  svg.setAttribute('class', 'bigger-shape-svg');

  const cx = 100;
  const cy = 90;
  const area = spec.area;
  let shape;

  if (spec.type === 'circle') {
    const r = Math.sqrt(area / Math.PI);
    shape = document.createElementNS(ns, 'circle');
    shape.setAttribute('cx', cx);
    shape.setAttribute('cy', cy);
    shape.setAttribute('r', r.toFixed(1));
  } else if (spec.type === 'ring') {
    // Hollow ring: innerR = 0.52 * outerR -> area = pi * outerR^2 * (1 - 0.52^2)
    const outerR = Math.sqrt(area / (Math.PI * 0.7296));
    const innerR = outerR * 0.52;
    const d = [
      `M ${cx - outerR} ${cy}`,
      `a ${outerR} ${outerR} 0 1 0 ${outerR * 2} 0`,
      `a ${outerR} ${outerR} 0 1 0 ${-outerR * 2} 0`,
      `M ${cx - innerR} ${cy}`,
      `a ${innerR} ${innerR} 0 1 1 ${innerR * 2} 0`,
      `a ${innerR} ${innerR} 0 1 1 ${-innerR * 2} 0`,
    ].join(' ');
    shape = document.createElementNS(ns, 'path');
    shape.setAttribute('d', d);
    shape.setAttribute('fill-rule', 'evenodd');
  } else if (spec.type === 'cluster') {
    // 4 equal circles totaling `area`
    const r = Math.sqrt(area / (4 * Math.PI));
    const off = r * 1.32;
    const g = document.createElementNS(ns, 'g');
    for (const [dx, dy] of [[-off, -off], [off, -off], [-off, off], [off, off]]) {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', (cx + dx).toFixed(1));
      c.setAttribute('cy', (cy + dy).toFixed(1));
      c.setAttribute('r', r.toFixed(1));
      c.setAttribute('fill', colorHex);
      c.setAttribute('fill-opacity', '0.88');
      c.setAttribute('stroke', 'currentColor');
      c.setAttribute('stroke-width', '2.5');
      g.appendChild(c);
    }
    svg.appendChild(g);
    return svg;
  } else if (spec.type === 'lshape') {
    // 3 equal squares joined as an L: area = 3 * s^2
    const s = Math.sqrt(area / 3);
    const x0 = cx - s;
    const y0 = cy - s;
    shape = document.createElementNS(ns, 'polygon');
    shape.setAttribute('points', `${x0},${y0} ${x0 + s},${y0} ${x0 + s},${y0 + s} ${x0 + 2 * s},${y0 + s} ${x0 + 2 * s},${y0 + 2 * s} ${x0},${y0 + 2 * s}`);
    shape.setAttribute('transform', `rotate(${(spec.rot * 0.4).toFixed(1)} ${cx} ${cy})`);
  } else if (spec.type === 'square') {
    const s = Math.sqrt(area);
    shape = document.createElementNS(ns, 'rect');
    shape.setAttribute('x', (cx - s / 2).toFixed(1));
    shape.setAttribute('y', (cy - s / 2).toFixed(1));
    shape.setAttribute('width', s.toFixed(1));
    shape.setAttribute('height', s.toFixed(1));
    shape.setAttribute('rx', '6');
  } else if (spec.type === 'diamond') {
    const s = Math.sqrt(area);
    shape = document.createElementNS(ns, 'rect');
    shape.setAttribute('x', (cx - s / 2).toFixed(1));
    shape.setAttribute('y', (cy - s / 2).toFixed(1));
    shape.setAttribute('width', s.toFixed(1));
    shape.setAttribute('height', s.toFixed(1));
    shape.setAttribute('rx', '5');
    shape.setAttribute('transform', `rotate(45 ${cx} ${cy})`);
  } else if (spec.type === 'rect') {
    const w = Math.sqrt(area * spec.aspect);
    const h = area / w;
    shape = document.createElementNS(ns, 'rect');
    shape.setAttribute('x', (cx - w / 2).toFixed(1));
    shape.setAttribute('y', (cy - h / 2).toFixed(1));
    shape.setAttribute('width', w.toFixed(1));
    shape.setAttribute('height', h.toFixed(1));
    shape.setAttribute('rx', '6');
    shape.setAttribute('transform', `rotate(${spec.rot.toFixed(1)} ${cx} ${cy})`);
  } else {
    // Equilateral triangle: A = (sqrt(3)/4) * s^2
    const s = Math.sqrt((4 * area) / Math.sqrt(3));
    const h = (Math.sqrt(3) / 2) * s;
    const p1 = `${cx},${(cy - (2 / 3) * h).toFixed(1)}`;
    const p2 = `${(cx - s / 2).toFixed(1)},${(cy + h / 3).toFixed(1)}`;
    const p3 = `${(cx + s / 2).toFixed(1)},${(cy + h / 3).toFixed(1)}`;
    shape = document.createElementNS(ns, 'polygon');
    shape.setAttribute('points', `${p1} ${p2} ${p3}`);
    shape.setAttribute('transform', `rotate(${(spec.rot * 0.5).toFixed(1)} ${cx} ${cy})`);
  }

  shape.setAttribute('fill', colorHex);
  shape.setAttribute('fill-opacity', '0.88');
  shape.setAttribute('stroke', 'currentColor');
  shape.setAttribute('stroke-width', '2.5');
  svg.appendChild(shape);
  return svg;
}

function buildDailyRounds(dateKey) {
  const rng = createDailyRng('which-is-bigger', dateKey);
  return Array.from({ length: 5 }, (_, i) => buildAreaPair(rng, 1, true, i));
}

export function mountWhichIsBigger({ shell, meta, mode, challenge = null, onSwitchMode, onBackHome, onShareFallback }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyRounds = buildDailyRounds(todayKey);
  const initialElo = loadState().games[meta.id]?.elo || 1000;
  const adaptive = createAdaptiveTracker(10, initialElo, (newElo) => updateGameElo(meta.id, newElo));

  let roundIndex = 0;
  let dailyResults = [];
  let activeChallenge = challenge;
  let extraCleanup = null;

  const cleanup = () => {
    if (extraCleanup) {
      extraCleanup();
      extraCleanup = null;
    }
  };

  const updateHud = () => {
    const state = loadState();
    const g = state.games[meta.id];
    shell.setHud({
      roundText: mode === 'classic'
        ? `Round ${Math.min(roundIndex + 1, 5)} / 5`
        : `${adaptive.league.name} • ${adaptive.skill}`,
      pbText: meta.formatPb(g.personalBest),
      streakText: String(g.currentRunStreak || 0),
    });
  };

  const showDailySummary = (existing = null) => {
    cleanup();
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

  const startRound = () => {
    cleanup();
    updateHud();
    shell.subbar.innerHTML = '';

    const state = loadState();
    if (mode === 'classic' && roundIndex === 0 && !activeChallenge && state.games[meta.id].dailyCompletions[todayKey]) {
      showDailySummary(state.games[meta.id].dailyCompletions[todayKey]);
      return;
    }

    const roundSeed = activeChallenge ? activeChallenge.seed : `big-${Date.now()}-${Math.random()}`;
    const pair = activeChallenge
      ? buildAreaPair(createSeededRng(roundSeed), 2, true, 1)
      : (mode === 'classic' ? dailyRounds[roundIndex] : buildAreaPair(createEntropyRng(), adaptive.tier, false, roundIndex));

    shell.setInstruction(activeChallenge
      ? `Friend Duel vs ${activeChallenge.sender}: beat ${Math.round(activeChallenge.targetMetric)} ms!`
      : 'Tap the shape with the larger total area.');

    shell.subbar.appendChild(el('span', {
      class: 'pill pill-accent',
      text: `${pair.left.type} vs ${pair.right.type}`,
    }));
    if (mode === 'endless') {
      shell.subbar.appendChild(el('span', { class: 'pill', text: `Tier ${adaptive.tier} • ${adaptive.league.name} (${adaptive.skill})` }));
    }

    const shownAt = performance.now();
    let locked = false;

    const cardA = el('button', { type: 'button', class: 'bigger-card' }, [
      el('span', { class: 'bigger-tag', text: 'Shape A' }),
      renderShapeSvg(pair.left, '#3B6EF5'),
    ]);
    const cardB = el('button', { type: 'button', class: 'bigger-card' }, [
      el('span', { class: 'bigger-tag', text: 'Shape B' }),
      renderShapeSvg(pair.right, '#F25F4C'),
    ]);

    const grid = el('div', { class: 'bigger-grid' }, [cardA, cardB]);
    shell.stage.innerHTML = '';
    shell.stage.appendChild(grid);

    const pickSide = (side, tapPerf) => {
      if (locked) return;
      locked = true;
      cleanup();

      const reactionMs = Math.max(10, tapPerf - shownAt);
      const isCorrect = side === pair.winner;
      const rank = isCorrect ? classifyRank(reactionMs, BIGGER_THRESHOLDS) : RANKS.SUNDIAL;

      if (mode === 'endless' && !activeChallenge) {
        adaptive.record(rank);
      }

      const prevPb = loadState().games[meta.id].personalBest;
      const pbCandidate = isCorrect ? reactionMs : null;
      const isNewPb = pbCandidate !== null && (prevPb === null || pbCandidate < prevPb);

      recordRoundAttempt(meta.id, {
        isAccurate: isCorrect,
        pbCandidate,
        higherIsBetter: false,
      });

      const fresh = loadState();
      const g = fresh.games[meta.id];

      if (mode === 'classic' && !activeChallenge) {
        dailyResults.push({
          label: `Round ${roundIndex + 1} (${pair.pctDiff.toFixed(0)}% gap)`,
          value: isCorrect ? `${Math.round(reactionMs)} ms` : 'Wrong pick',
          reactionMs: isCorrect ? reactionMs : 3500,
          emoji: rank.emoji,
        });
      }

      const isDailyLast = mode === 'classic' && !activeChallenge && roundIndex === 4;
      if (isDailyLast) {
        const correctCount = dailyResults.filter((r) => r.emoji !== '🟥').length;
        const avgMs = dailyResults.reduce((s, r) => s + r.reactionMs, 0) / 5;
        recordDailyCompletion(meta.id, {
          emojis: dailyResults.map((r) => r.emoji),
          summary: `${correctCount}/5 • Avg ${Math.round(avgMs)} ms`,
          avgError: Math.round(avgMs),
          rounds: dailyResults.map(({ label, value, emoji }) => ({ label, value, emoji })),
        }, todayKey);
      }

      updateHud();

      const compare = el('div', { class: 'bigger-grid', style: 'max-width:440px;margin:0 auto;' }, [
        el('div', { class: `bigger-card is-static ${pair.winner === 'left' ? 'is-winner' : ''}` }, [
          el('span', { class: 'bigger-tag', text: `A • ${Math.round(pair.left.area)} px²` }),
          renderShapeSvg(pair.left, '#3B6EF5'),
        ]),
        el('div', { class: `bigger-card is-static ${pair.winner === 'right' ? 'is-winner' : ''}` }, [
          el('span', { class: 'bigger-tag', text: `B • ${Math.round(pair.right.area)} px²` }),
          renderShapeSvg(pair.right, '#F25F4C'),
        ]),
      ]);

      const challengeUrl = createChallengeUrl(createChallengePayload({
        gameId: meta.id,
        seed: roundSeed,
        targetMetric: isCorrect ? reactionMs : 3000,
        higherIsBetter: false,
        label: `${pair.left.type} vs ${pair.right.type}`,
        sender: fresh.settings.playerName,
      }));

      const challengeResult = activeChallenge
        ? {
            won: isCorrect && reactionMs <= activeChallenge.targetMetric,
            text: isCorrect && reactionMs <= activeChallenge.targetMetric
              ? `You beat ${activeChallenge.sender}! (${Math.round(reactionMs)} ms vs ${Math.round(activeChallenge.targetMetric)} ms)`
              : `${activeChallenge.sender} wins (${isCorrect ? `${Math.round(reactionMs)} ms` : 'wrong pick'} vs ${Math.round(activeChallenge.targetMetric)} ms)`,
          }
        : null;
      activeChallenge = null;

      const shareText = mode === 'endless'
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            summary: isCorrect ? `${Math.round(reactionMs)} ms (${pair.pctDiff.toFixed(1)}% gap)` : 'Missed area pick',
          })
        : null;

      shell.stage.innerHTML = '';
      shell.stage.appendChild(renderResultCard({
        rank,
        headline: isCorrect ? `Correct in ${Math.round(reactionMs)} ms!` : `Wrong — ${pair.winner === 'left' ? 'Shape A' : 'Shape B'} was bigger`,
        subline: `${pair.winner === 'left' ? 'Shape A' : 'Shape B'} had ${pair.pctDiff.toFixed(1)}% more area.`,
        metrics: [
          { label: 'Area Gap', value: `${pair.pctDiff.toFixed(1)}%` },
          { label: 'Speed', value: `${Math.round(reactionMs)} ms`, highlight: true },
          { label: 'League', value: `${adaptive.league.name} (${adaptive.skill})` },
        ],
        isNewPb,
        pbText: meta.formatPb(g.personalBest),
        runStreak: g.currentRunStreak,
        visualEl: compare,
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
    };

    cardA.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      pickSide('left', performance.now());
    });
    cardB.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      pickSide('right', performance.now());
    });

    const onKeyDown = (e) => {
      if (e.repeat) return;
      if (e.key === 'ArrowLeft' || e.key === '1') {
        e.preventDefault();
        pickSide('left', performance.now());
      } else if (e.key === 'ArrowRight' || e.key === '2') {
        e.preventDefault();
        pickSide('right', performance.now());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    extraCleanup = () => window.removeEventListener('keydown', onKeyDown);
  };

  startRound();
  return cleanup;
}
