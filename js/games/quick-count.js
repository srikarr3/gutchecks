import {
  classifyRank,
  el,
  renderResultCard,
  renderDailySummaryCard,
  createAdaptiveTracker,
} from '../engine.js';
import { createDailyRng, createEntropyRng, getDayNumber, getIstDateKey } from '../random.js';
import {
  loadState,
  updateGameElo,
  recordRoundAttempt,
  recordDailyCompletion,
  getActiveStreakCount,
} from '../storage.js';
import { buildGameShareText } from '../share.js';

const COUNT_THRESHOLDS = [0, 1, 2, 4];

const COLORS = {
  mint: { name: 'Mint', hex: '#10B981' },
  coral: { name: 'Coral', hex: '#F25F4C' },
  cobalt: { name: 'Cobalt', hex: '#3B6EF5' },
  amber: { name: 'Amber', hex: '#F59E0B' },
};

function generateDotPositions(totalCount, rng, width = 400, height = 300) {
  const pad = 26;
  let minDist = totalCount > 24 ? 24 : 34;
  const dots = [];

  for (let pass = 0; pass < 4 && dots.length < totalCount; pass++) {
    let attempts = 0;
    while (dots.length < totalCount && attempts < 1400) {
      attempts++;
      const x = rng.range(pad, width - pad);
      const y = rng.range(pad, height - pad);
      let ok = true;
      for (const d of dots) {
        const dx = d.x - x;
        const dy = d.y - y;
        if (dx * dx + dy * dy < minDist * minDist) {
          ok = false;
          break;
        }
      }
      if (ok) dots.push({ x, y });
    }
    minDist = Math.max(14, minDist - 6);
  }
  return dots;
}

const COUNT_MODES = [
  { id: 'auto', label: 'Adaptive Mix' },
  { id: 'colour', label: 'Colour Filter' },
  { id: 'shape', label: 'Shape Filter' },
  { id: 'size', label: 'Large Dots Only' },
];

function buildDailyRounds(dateKey) {
  const rng = createDailyRng('quick-count', dateKey);
  return [
    { targetCount: rng.int(6, 8), decoyCount: 0, durationMs: 400, targetColor: COLORS.mint, decoyColor: null, filterKind: 'all' },
    { targetCount: rng.int(9, 12), decoyCount: 0, durationMs: 370, targetColor: COLORS.mint, decoyColor: null, filterKind: 'all' },
    { targetCount: rng.int(7, 10), decoyCount: rng.int(5, 8), durationMs: 360, targetColor: COLORS.coral, decoyColor: COLORS.cobalt, filterKind: 'colour' },
    { targetCount: rng.int(6, 9), decoyCount: rng.int(6, 9), durationMs: 360, targetColor: COLORS.mint, decoyColor: null, filterKind: 'shape', targetShape: 'triangle' },
    { targetCount: rng.int(9, 13), decoyCount: rng.int(7, 10), durationMs: 300, targetColor: COLORS.cobalt, decoyColor: COLORS.coral, filterKind: 'colour' },
  ];
}

function buildEndlessRound(roundIdx, tier = 1, countMode = 'auto') {
  const rng = createEntropyRng();
  const targetCount = 4 + roundIdx; // 4, 5, 6, 7...
  let filterKind = 'all';
  if (countMode === 'colour') filterKind = 'colour';
  else if (countMode === 'shape') filterKind = 'shape';
  else if (countMode === 'size') filterKind = 'size';
  else if (tier >= 3 || (roundIdx >= 5 && roundIdx % 2 === 1)) {
    filterKind = tier >= 4 ? rng.pick(['colour', 'shape', 'size']) : rng.pick(['colour', 'shape']);
  }

  const colorModes = filterKind === 'colour'
    ? (tier >= 6 ? 4 : (tier >= 4 ? 3 : 2))
    : 1;

  const decoyCount = filterKind === 'all'
    ? 0
    : (colorModes >= 4
        ? Math.min(22, Math.max(9, Math.round(targetCount * 1.4)))
        : (colorModes === 3
            ? Math.min(18, Math.max(6, Math.round(targetCount * 1.1)))
            : Math.min(15, Math.max(5, Math.round(targetCount * 0.85)))));

  const durationMs = Math.max(130, 400 - (tier - 1) * 32 - Math.floor(roundIdx / 4) * 15);
  const palette = rng.shuffle([COLORS.coral, COLORS.mint, COLORS.cobalt, COLORS.amber]);
  return {
    targetCount,
    decoyCount,
    durationMs,
    filterKind,
    targetShape: filterKind === 'shape' ? rng.pick(['triangle', 'square', 'circle']) : 'circle',
    mixedSizes: filterKind === 'size' || tier >= 2,
    drifting: tier >= 7,
    colorModes,
    targetColor: filterKind === 'colour' ? palette[0] : COLORS.mint,
    decoyColor: filterKind === 'colour' ? palette[1] : null,
    decoyColor2: colorModes >= 3 ? palette[2] : null,
    decoyColor3: colorModes >= 4 ? palette[3] : null,
    rng,
  };
}

function buildChoices(correctN, rng) {
  const set = new Set([correctN]);
  const offsets = [-3, -2, -1, 1, 2, 3, 4, -4, 5, -5];
  const shuffled = rng.shuffle(offsets);
  for (const off of shuffled) {
    if (set.size >= 8) break;
    const cand = correctN + off;
    if (cand >= 1) set.add(cand);
  }
  let extra = 1;
  while (set.size < 8) {
    set.add(correctN + extra++);
  }
  return Array.from(set).sort((a, b) => a - b);
}

function renderDotsSvg(dots, { showNumbers = false } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 400 300');
  svg.setAttribute('class', 'count-svg');

  let targetNum = 1;
  for (const d of dots) {
    const r = d.radius || (dots.length > 22 ? 9 : 11);
    const shapeKind = d.shape || 'circle';
    let node;
    if (shapeKind === 'square') {
      node = document.createElementNS(ns, 'rect');
      node.setAttribute('x', (d.x - r).toFixed(1));
      node.setAttribute('y', (d.y - r).toFixed(1));
      node.setAttribute('width', (r * 2).toFixed(1));
      node.setAttribute('height', (r * 2).toFixed(1));
      node.setAttribute('rx', '3');
    } else if (shapeKind === 'triangle') {
      node = document.createElementNS(ns, 'polygon');
      node.setAttribute('points', `${d.x.toFixed(1)},${(d.y - r * 1.15).toFixed(1)} ${(d.x - r * 1.1).toFixed(1)},${(d.y + r * 0.95).toFixed(1)} ${(d.x + r * 1.1).toFixed(1)},${(d.y + r * 0.95).toFixed(1)}`);
    } else {
      node = document.createElementNS(ns, 'circle');
      node.setAttribute('cx', d.x.toFixed(1));
      node.setAttribute('cy', d.y.toFixed(1));
      node.setAttribute('r', String(r));
    }
    node.setAttribute('fill', d.color);
    if (showNumbers && !d.isTarget) {
      node.setAttribute('opacity', '0.22');
    }
    svg.appendChild(node);

    if (showNumbers && d.isTarget) {
      const txt = document.createElementNS(ns, 'text');
      txt.setAttribute('x', d.x.toFixed(1));
      txt.setAttribute('y', (d.y + 3.5).toFixed(1));
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('font-size', '10');
      txt.setAttribute('font-weight', '800');
      txt.setAttribute('fill', '#FFFFFF');
      txt.textContent = String(targetNum++);
      svg.appendChild(txt);
    }
  }
  return svg;
}

export function mountQuickCount({ shell, meta, mode, onSwitchMode, onBackHome, onShareFallback }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyRounds = buildDailyRounds(todayKey);
  const adaptive = createAdaptiveTracker(10, loadState().games[meta.id]?.elo || 1000, (newElo) => updateGameElo(meta.id, newElo));

  let roundIndex = 0;
  let selectedCountMode = 'auto';
  let highestCorrectN = 0;
  let dailyResults = [];
  let flashTimer = 0;

  const cleanup = () => {
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = 0;
  };

  const updateHud = () => {
    const state = loadState();
    const g = state.games[meta.id];
    const roundText = mode === 'classic'
      ? `Round ${Math.min(roundIndex + 1, 5)} / 5`
      : `N = ${4 + roundIndex} • T${adaptive.tier}`;
    shell.setHud({
      roundText,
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
    if (mode === 'classic' && roundIndex === 0 && state.games[meta.id].dailyCompletions[todayKey]) {
      showDailySummary(state.games[meta.id].dailyCompletions[todayKey]);
      return;
    }

    const roundRng = mode === 'classic'
      ? createDailyRng(`quick-count-r${roundIndex}`, todayKey)
      : createEntropyRng();

    const cfg = mode === 'classic' ? dailyRounds[roundIndex] : buildEndlessRound(roundIndex, adaptive.tier, selectedCountMode);
    const totalDots = cfg.targetCount + cfg.decoyCount;
    const positions = generateDotPositions(totalDots, roundRng);
    const actualTargetCount = Math.min(cfg.targetCount, positions.length);
    const decoyPalette = [cfg.decoyColor, cfg.decoyColor2, cfg.decoyColor3].filter(Boolean);
    const otherShapes = ['circle', 'square', 'triangle'].filter((s) => s !== cfg.targetShape);
    const dots = positions.map((pos, idx) => {
      const isTarget = idx < actualTargetCount;
      const decoyColor = decoyPalette.length ? decoyPalette[(idx - actualTargetCount) % decoyPalette.length].hex : cfg.targetColor.hex;
      let radius = cfg.mixedSizes ? roundRng.int(7, 13) : (totalDots > 22 ? 9 : 11);
      if (cfg.filterKind === 'size') {
        radius = isTarget ? 14 : 6;
      }
      const shape = cfg.filterKind === 'shape'
        ? (isTarget ? cfg.targetShape : otherShapes[(idx - actualTargetCount) % otherShapes.length])
        : 'circle';
      return {
        ...pos,
        isTarget,
        radius,
        shape,
        color: cfg.filterKind === 'colour' ? (isTarget ? cfg.targetColor.hex : decoyColor) : cfg.targetColor.hex,
      };
    });

    const ruleText = cfg.filterKind === 'shape'
      ? `Count ONLY the ${cfg.targetShape}s (${cfg.durationMs} ms flash).`
      : (cfg.filterKind === 'size'
          ? `Count ONLY the LARGE dots (${cfg.durationMs} ms flash).`
          : (cfg.decoyCount > 0
              ? `Count ONLY the ${cfg.targetColor.name} dots (${cfg.durationMs} ms flash).`
              : `Flash duration: ${cfg.durationMs} ms. Watch closely!`));
    shell.setInstruction(ruleText);

    if (mode === 'endless') {
      shell.subbar.appendChild(el('div', { class: 'level-strip' }, COUNT_MODES.map((cm) =>
        el('button', {
          type: 'button',
          class: `level-chip ${selectedCountMode === cm.id ? 'is-active' : ''}`,
          text: cm.label,
          onClick: () => {
            if (selectedCountMode !== cm.id) {
              selectedCountMode = cm.id;
              startRound();
            }
          },
        })
      )));
    }

    shell.subbar.appendChild(el('span', {
      class: 'pill pill-accent',
      text: cfg.filterKind === 'shape'
        ? `Shape Filter: ${cfg.targetShape}s`
        : (cfg.filterKind === 'size'
            ? 'Size Filter: Large only'
            : (cfg.colorModes >= 3
                ? `${cfg.colorModes}-Colour Filter (${cfg.durationMs} ms)`
                : (cfg.decoyCount > 0 ? `2-Colour Filter: ${cfg.targetColor.name}` : `${cfg.durationMs} ms flash`))),
    }));
    if (mode === 'endless') {
      shell.subbar.appendChild(el('span', { class: 'pill', text: `Tier ${adaptive.tier} • Elo ${adaptive.skill}` }));
    }

    const arena = el('div', { class: 'count-arena' });
    const readyPrompt = el('div', { style: 'text-align:center; padding:16px;' }, [
      cfg.decoyCount > 0
        ? el('div', { style: 'margin-bottom:10px; font-weight:800;' }, [
            el('span', { text: 'Target colour: ' }),
            el('span', {
              style: `display:inline-block;width:14px;height:14px;border-radius:50%;vertical-align:middle;background:${cfg.targetColor.hex};margin:0 4px;`,
            }),
            el('span', { text: cfg.targetColor.name }),
          ])
        : null,
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-xl',
        text: 'Flash Dots',
        onPointerdown: (e) => {
          e.preventDefault();
          runFlash();
        },
      }),
    ]);

    arena.appendChild(readyPrompt);
    shell.stage.innerHTML = '';
    shell.stage.appendChild(arena);

    const runFlash = () => {
      arena.innerHTML = '';
      const svg = renderDotsSvg(dots, { showNumbers: false });
      arena.appendChild(svg);

      let driftRaf = 0;
      if (cfg.drifting) {
        const circles = Array.from(svg.querySelectorAll('circle'));
        const vels = dots.map(() => ({
          vx: roundRng.range(-1.4, 1.4),
          vy: roundRng.range(-1.4, 1.4),
        }));
        const stepDrift = () => {
          circles.forEach((c, idx) => {
            const nx = Number(c.getAttribute('cx')) + vels[idx].vx;
            const ny = Number(c.getAttribute('cy')) + vels[idx].vy;
            c.setAttribute('cx', Math.max(18, Math.min(382, nx)).toFixed(1));
            c.setAttribute('cy', Math.max(18, Math.min(282, ny)).toFixed(1));
          });
          driftRaf = requestAnimationFrame(stepDrift);
        };
        driftRaf = requestAnimationFrame(stepDrift);
      }

      flashTimer = setTimeout(() => {
        if (driftRaf) cancelAnimationFrame(driftRaf);
        arena.innerHTML = '';
        arena.appendChild(el('div', {
          class: 'setting-desc',
          style: 'font-weight:800; font-size:1rem;',
          text: cfg.filterKind === 'shape'
            ? `How many ${cfg.targetShape}s did you see?`
            : (cfg.filterKind === 'size'
                ? 'How many LARGE dots did you see?'
                : (cfg.decoyCount > 0
                    ? `How many ${cfg.targetColor.name} dots did you see?`
                    : 'How many dots did you see?')),
        }));

        const choices = buildChoices(actualTargetCount, roundRng);
        const choicesGrid = el('div', { class: 'count-choices' },
          choices.map((num) =>
            el('button', {
              type: 'button',
              class: 'count-choice-btn',
              text: String(num),
              onPointerdown: (e) => {
                e.preventDefault();
                handleAnswer(num);
              },
            })
          )
        );
        shell.stage.appendChild(choicesGrid);
      }, cfg.durationMs);
    };

    const handleAnswer = (guess) => {
      const diff = Math.abs(guess - actualTargetCount);
      const isExact = diff === 0;
      const rank = classifyRank(diff, COUNT_THRESHOLDS);

      if (isExact && mode === 'endless') {
        highestCorrectN = Math.max(highestCorrectN, actualTargetCount);
        adaptive.record(rank);
      }

      const prevPb = loadState().games[meta.id].personalBest;
      const pbCandidate = mode === 'endless' ? highestCorrectN : (isExact ? actualTargetCount : null);
      const isNewPb = pbCandidate !== null && (prevPb === null || pbCandidate > prevPb);

      recordRoundAttempt(meta.id, {
        isAccurate: rank.accurate,
        pbCandidate,
        higherIsBetter: true,
      });

      const fresh = loadState();
      const g = fresh.games[meta.id];

      // Visual verification: numbered dots
      const verifyBox = el('div', { class: 'count-arena', style: 'max-height:220px; margin:0 auto;' });
      verifyBox.appendChild(renderDotsSvg(dots, { showNumbers: true }));

      if (mode === 'classic') {
        dailyResults.push({
          label: `Round ${roundIndex + 1} (${actualTargetCount} dots)`,
          value: isExact ? 'Exact!' : `Guessed ${guess} (${guess > actualTargetCount ? '+' : ''}${guess - actualTargetCount})`,
          diff,
          emoji: rank.emoji,
        });
      }

      const isDailyLast = mode === 'classic' && roundIndex === 4;
      if (isDailyLast) {
        const exactCount = dailyResults.filter((r) => r.diff === 0).length;
        const emojis = dailyResults.map((r) => r.emoji);
        const summary = `${exactCount}/5 Exact`;
        recordDailyCompletion(meta.id, {
          emojis,
          summary,
          avgError: dailyResults.reduce((s, r) => s + r.diff, 0) / 5,
          rounds: dailyResults.map(({ label, value, emoji }) => ({ label, value, emoji })),
        }, todayKey);
      }

      updateHud();

      const endlessEnded = mode === 'endless' && !isExact;
      const headline = isExact
        ? `Spot on! ${actualTargetCount} dots`
        : `Saw ${guess}, actual was ${actualTargetCount}`;

      const shareText = endlessEnded
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            summary: `Reached ${highestCorrectN} dots`,
          })
        : null;

      shell.stage.innerHTML = '';
      shell.stage.appendChild(renderResultCard({
        rank,
        headline,
        subline: endlessEnded
          ? `Endless run ended — highest N reached: ${highestCorrectN}`
          : (diff === 0 ? 'Perfect perception.' : `Off by ${diff} ${diff === 1 ? 'dot' : 'dots'}.`),
        metrics: [
          { label: 'Actual', value: String(actualTargetCount) },
          { label: 'Your Pick', value: String(guess), highlight: true },
          { label: mode === 'endless' ? 'Run Score' : 'Flash', value: mode === 'endless' ? `${highestCorrectN} dots` : `${cfg.durationMs} ms` },
        ],
        isNewPb,
        pbText: meta.formatPb(g.personalBest),
        runStreak: g.currentRunStreak,
        visualEl: verifyBox,
        primaryActionLabel: isDailyLast
          ? 'View Daily Summary'
          : (endlessEnded ? 'Restart Endless (N=4)' : 'Next Round'),
        onPrimaryAction: () => {
          if (isDailyLast) {
            showDailySummary();
          } else if (endlessEnded) {
            roundIndex = 0;
            highestCorrectN = 0;
            adaptive.reset();
            startRound();
          } else {
            roundIndex += 1;
            startRound();
          }
        },
        shareText,
        onShareFallback,
      }));
    };
  };

  startRound();
  return cleanup;
}
