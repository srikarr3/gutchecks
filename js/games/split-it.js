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
import { createChallengePayload, createChallengeUrl, makeShortSeed } from '../challenge.js';

const SPLIT_THRESHOLDS = [1.0, 2.5, 5.0, 10.0];
const PHI_INV = (Math.sqrt(5) - 1) / 2; // ~0.618034

function createSegmentChallenge(rng, { type, label, ratio, tiltDeg = 0 }) {
  const cx = 200;
  const cy = 150;
  const len = rng.range(240, 300);
  const rad = (tiltDeg * Math.PI) / 180;
  const dx = Math.cos(rad) * (len / 2);
  const dy = Math.sin(rad) * (len / 2);
  return {
    kind: 'segment',
    type,
    label,
    ratio,
    ax: cx - dx,
    ay: cy - dy,
    bx: cx + dx,
    by: cy + dy,
    len,
  };
}

function buildDailyChallenges(dateKey) {
  const rng = createDailyRng('split-it', dateKey);
  const thirdRatio = rng.pick([1 / 3, 2 / 3]);
  const thirdLabel = thirdRatio < 0.5 ? '1/3 mark' : '2/3 mark';
  const fifthRatio = rng.pick([0.4, 0.6]);
  const fifthLabel = fifthRatio === 0.4 ? '2/5 (40%) mark' : '3/5 (60%) mark';
  const goldenRatio = rng.pick([PHI_INV, 1 - PHI_INV]);
  const angleTarget = rng.int(32, 148);
  const baseAngle = rng.int(-25, 25);

  return [
    createSegmentChallenge(rng, {
      type: 'midpoint',
      label: 'Tap the exact Midpoint (50%)',
      ratio: 0.5,
      tiltDeg: rng.range(-8, 8),
    }),
    createSegmentChallenge(rng, {
      type: 'thirds',
      label: `Tap the ${thirdLabel}`,
      ratio: thirdRatio,
      tiltDeg: rng.range(-18, 18),
    }),
    rng.next() < 0.5
      ? createSegmentChallenge(rng, {
          type: 'two-fifths',
          label: `Tap the ${fifthLabel}`,
          ratio: fifthRatio,
          tiltDeg: rng.range(-22, 22),
        })
      : createSegmentChallenge(rng, {
          type: 'golden',
          label: `Tap the Golden Ratio (${(goldenRatio * 100).toFixed(1)}%)`,
          ratio: goldenRatio,
          tiltDeg: rng.range(-22, 22),
        }),
    {
      kind: 'angle',
      type: 'angle',
      label: `Estimate ${angleTarget}° (no tick marks)`,
      targetDeg: angleTarget,
      baseDeg: baseAngle,
    },
    {
      kind: 'double-it',
      type: 'double-it',
      shape: 'square',
      areaFactor: 2,
      label: 'DOUBLE IT — Make the right square have 2× the area',
      refSide: rng.int(72, 92),
    },
  ];
}

const SPLIT_CATEGORIES = [
  { id: 'auto', label: 'All Geometry' },
  { id: 'lines', label: 'Lines & Ratios' },
  { id: 'angles', label: 'Angles & Bisectors' },
  { id: 'centers', label: '2D Centers' },
  { id: 'areas', label: 'Area Scaling √' },
];

function buildEndlessChallenge(roundIdx, tier = 1, category = 'auto', fixedRng = null) {
  const rng = fixedRng || createEntropyRng();
  const pools = {
    1: ['midpoint', 'thirds', 'circle-center'],
    2: ['two-fifths', 'golden', 'angle', 'bisector', 'circle-center'],
    3: ['three-eighths', 'golden', 'angle', 'bisector', 'centroid', 'double-it'],
    4: ['three-eighths', 'angle', 'bisector', 'centroid', 'double-it', 'triple-it', 'half-area'],
    5: ['sixths', 'golden', 'bisector', 'centroid', 'triple-it', 'half-area', 'circle-double'],
    6: ['sixths', 'angle', 'bisector', 'centroid', 'quad-it', 'circle-double', 'circle-triple'],
  };
  const catPools = {
    lines: ['midpoint', 'thirds', 'two-fifths', 'three-eighths', 'sixths', 'golden'],
    angles: ['angle', 'bisector'],
    centers: ['circle-center', 'centroid'],
    areas: ['double-it', 'triple-it', 'quad-it', 'half-area', 'circle-double', 'circle-triple'],
  };

  const poolKey = Math.min(6, Math.max(1, tier));
  const pickType = category !== 'auto' && catPools[category]
    ? rng.pick(catPools[category])
    : (roundIdx === 0 && tier === 1 ? 'midpoint' : rng.pick(pools[poolKey]));
  const tilt = tier === 1 ? rng.range(-10, 10) : (tier >= 6 ? rng.range(-78, 78) : rng.range(-46, 46));

  if (pickType === 'midpoint') {
    return createSegmentChallenge(rng, { type: 'midpoint', label: 'Tap the exact Midpoint (50%)', ratio: 0.5, tiltDeg: tilt });
  }
  if (pickType === 'thirds') {
    const r = rng.pick([1 / 3, 2 / 3]);
    return createSegmentChallenge(rng, { type: 'thirds', label: `Tap the ${r < 0.5 ? '1/3' : '2/3'} mark`, ratio: r, tiltDeg: tilt });
  }
  if (pickType === 'two-fifths') {
    const r = rng.pick([0.4, 0.6]);
    return createSegmentChallenge(rng, { type: 'two-fifths', label: `Tap the ${r === 0.4 ? '2/5' : '3/5'} mark`, ratio: r, tiltDeg: tilt });
  }
  if (pickType === 'three-eighths') {
    const r = rng.pick([0.375, 0.625]);
    return createSegmentChallenge(rng, { type: 'three-eighths', label: `Tap the ${r === 0.375 ? '3/8 (37.5%)' : '5/8 (62.5%)'} mark`, ratio: r, tiltDeg: tilt });
  }
  if (pickType === 'sixths') {
    const r = rng.pick([1 / 6, 5 / 6]);
    return createSegmentChallenge(rng, { type: 'sixths', label: `Tap the ${r < 0.5 ? '1/6 (16.7%)' : '5/6 (83.3%)'} mark`, ratio: r, tiltDeg: tilt });
  }
  if (pickType === 'golden') {
    const r = rng.pick([PHI_INV, 1 - PHI_INV]);
    return createSegmentChallenge(rng, { type: 'golden', label: `Tap the Golden Ratio (${(r * 100).toFixed(1)}%)`, ratio: r, tiltDeg: tilt });
  }
  if (pickType === 'bisector') {
    const spanDeg = rng.int(42, 152);
    return {
      kind: 'angle',
      type: 'bisector',
      label: 'Bisect the angle — tap/drag the exact halfway ray',
      targetDeg: spanDeg / 2,
      secondRayDeg: spanDeg,
      baseDeg: rng.int(-35, 35),
    };
  }
  if (pickType === 'angle') {
    const targetDeg = tier >= 6 ? rng.int(8, 174) : rng.int(18, 164);
    return {
      kind: 'angle',
      type: 'angle',
      label: `Estimate ${targetDeg}° (no tick marks)`,
      targetDeg,
      baseDeg: rng.int(-65, 65),
    };
  }
  if (pickType === 'circle-center') {
    const r = rng.int(72, 108);
    return {
      kind: 'center2d',
      type: 'circle-center',
      shape: 'circle',
      label: 'Tap the exact Center of the circle',
      cx: rng.range(120, 280),
      cy: rng.range(115, 185),
      r,
      scaleRef: r * 2,
    };
  }
  if (pickType === 'centroid') {
    const p1 = { x: rng.range(70, 155), y: rng.range(60, 145) };
    const p2 = { x: rng.range(245, 335), y: rng.range(65, 160) };
    const p3 = { x: rng.range(115, 290), y: rng.range(195, 255) };
    const cx = (p1.x + p2.x + p3.x) / 3;
    const cy = (p1.y + p2.y + p3.y) / 3;
    return {
      kind: 'center2d',
      type: 'centroid',
      shape: 'triangle',
      label: 'Tap the Triangle Centroid (2D center of mass)',
      pts: [p1, p2, p3],
      cx,
      cy,
      scaleRef: 220,
    };
  }
  if (pickType === 'triple-it') {
    return { kind: 'double-it', type: 'triple-it', shape: 'square', areaFactor: 3, label: 'TRIPLE IT — 3× area', refSide: rng.int(56, 74) };
  }
  if (pickType === 'quad-it') {
    return { kind: 'double-it', type: 'quad-it', shape: 'square', areaFactor: 4, label: 'QUAD IT — 4× area', refSide: rng.int(46, 62) };
  }
  if (pickType === 'half-area') {
    return { kind: 'double-it', type: 'half-area', shape: 'square', areaFactor: 0.5, label: 'HALF IT — 0.5× area', refSide: rng.int(90, 118) };
  }
  if (pickType === 'circle-double') {
    return { kind: 'double-it', type: 'circle-2x', shape: 'circle', areaFactor: 2, label: 'CIRCLE 2× — 2× area', refSide: rng.int(68, 88) };
  }
  if (pickType === 'circle-triple') {
    return { kind: 'double-it', type: 'circle-3x', shape: 'circle', areaFactor: 3, label: 'CIRCLE 3× — 3× area', refSide: rng.int(56, 74) };
  }
  return { kind: 'double-it', type: 'double-it', shape: 'square', areaFactor: 2, label: 'DOUBLE IT — 2× area', refSide: rng.int(68, 94) };
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function clientToSvgPoint(svg, clientX, clientY) {
  const rect = svg.getBoundingClientRect();
  return {
    x: ((clientX - rect.left) / rect.width) * 400,
    y: ((clientY - rect.top) / rect.height) * 300,
  };
}

export function mountSplitIt({ shell, meta, mode, challenge = null, onSwitchMode, onBackHome, onShareFallback }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyChallenges = buildDailyChallenges(todayKey);
  const adaptive = createAdaptiveTracker(10, loadState().games[meta.id]?.elo || 1000, (newElo) => updateGameElo(meta.id, newElo));

  let roundIndex = 0;
  let selectedCategory = 'auto';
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

  const startRound = () => {
    updateHud();
    shell.subbar.innerHTML = '';

    const state = loadState();
    if (mode === 'classic' && roundIndex === 0 && !activeChallenge && state.games[meta.id].dailyCompletions[todayKey]) {
      showDailySummary(state.games[meta.id].dailyCompletions[todayKey]);
      return;
    }

    const roundSeed = activeChallenge ? activeChallenge.seed : makeShortSeed(`sp-${Date.now()}-${Math.random()}`);
    const ch = activeChallenge
      ? buildEndlessChallenge(1, 2, 'auto', createSeededRng(roundSeed))
      : (mode === 'classic' ? dailyChallenges[roundIndex] : buildEndlessChallenge(roundIndex, adaptive.tier, selectedCategory, createSeededRng(roundSeed)));
    shell.setInstruction(activeChallenge
      ? `Friend Duel vs ${activeChallenge.sender}: beat ${activeChallenge.targetMetric.toFixed(1)}% error!`
      : ch.label);
    if (mode === 'endless' && !activeChallenge) {
      shell.subbar.appendChild(el('div', { class: 'level-strip' }, SPLIT_CATEGORIES.map((cat) =>
        el('button', {
          type: 'button',
          class: `level-chip ${selectedCategory === cat.id ? 'is-active' : ''}`,
          text: cat.label,
          onClick: () => {
            if (selectedCategory !== cat.id) {
              selectedCategory = cat.id;
              startRound();
            }
          },
        })
      )));
    }
    shell.subbar.appendChild(el('span', { class: 'pill pill-accent', text: ch.label }));
    if (mode === 'endless') {
      shell.subbar.appendChild(el('span', { class: 'pill', text: `Tier ${adaptive.tier} • Elo ${adaptive.skill}` }));
    }

    shell.stage.innerHTML = '';

    const submitOutcome = ({ errorPct, headline, subline, metrics, feedback, visualSvg }) => {
      const rank = classifyRank(errorPct, SPLIT_THRESHOLDS);
      if (mode === 'endless') adaptive.record(rank);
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
          label: `Round ${roundIndex + 1} (${ch.type})`,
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

      const visualWrap = el('div', { class: 'split-canvas-wrap', style: 'max-height:220px; margin:0 auto;' }, [visualSvg]);

      const shareText = mode === 'endless'
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            rankLabel: rank.label,
            headline,
            metrics,
            leagueText: `${adaptive.league.name} (${adaptive.skill})`,
            streak: g.currentRunStreak,
          })
        : null;

      const challengeUrl = mode === 'endless'
        ? createChallengeUrl(createChallengePayload({
            gameId: meta.id,
            seed: roundSeed,
            targetMetric: errorPct,
            higherIsBetter: false,
            sender: fresh.settings.playerName,
          }))
        : null;

      const challengeResult = activeChallenge
        ? {
            won: errorPct <= activeChallenge.targetMetric,
            text: errorPct <= activeChallenge.targetMetric
              ? `You beat ${activeChallenge.sender}! (${errorPct.toFixed(1)}% vs ${activeChallenge.targetMetric.toFixed(1)}%)`
              : `${activeChallenge.sender} wins (${errorPct.toFixed(1)}% vs ${activeChallenge.targetMetric.toFixed(1)}%)`,
          }
        : null;
      activeChallenge = null;

      shell.stage.innerHTML = '';
      shell.stage.appendChild(renderResultCard({
        rank,
        headline,
        subline,
        metrics,
        isNewPb,
        pbText: meta.formatPb(g.personalBest),
        runStreak: g.currentRunStreak,
        feedback,
        visualEl: visualWrap,
        primaryActionLabel: isDailyLast ? 'View Daily Summary' : 'Next Round',
        onPrimaryAction: () => {
          if (isDailyLast) {
            showDailySummary();
          } else {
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

    if (ch.kind === 'segment') {
      const wrap = el('div', { class: 'split-canvas-wrap' });
      const svg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });

      svg.append(
        svgEl('line', {
          x1: ch.ax, y1: ch.ay, x2: ch.bx, y2: ch.by,
          stroke: 'transparent', 'stroke-width': 44, 'stroke-linecap': 'round',
        }),
        svgEl('line', {
          x1: ch.ax, y1: ch.ay, x2: ch.bx, y2: ch.by,
          stroke: 'currentColor', 'stroke-width': 6, 'stroke-linecap': 'round',
        }),
        svgEl('circle', { cx: ch.ax, cy: ch.ay, r: 6, fill: 'currentColor' }),
        svgEl('circle', { cx: ch.bx, cy: ch.by, r: 6, fill: 'currentColor' }),
        svgEl('text', {
          x: ch.ax - 12, y: ch.ay - 12, fill: 'currentColor',
          'font-size': 12, 'font-weight': 800, opacity: 0.65,
        })
      );
      svg.lastChild.textContent = '0%';
      const endLbl = svgEl('text', {
        x: ch.bx + 4, y: ch.by - 12, fill: 'currentColor',
        'font-size': 12, 'font-weight': 800, opacity: 0.65,
      });
      endLbl.textContent = '100%';
      svg.appendChild(endLbl);

      wrap.appendChild(svg);
      shell.stage.appendChild(wrap);

      svg.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
        const vx = ch.bx - ch.ax;
        const vy = ch.by - ch.ay;
        const lenSq = vx * vx + vy * vy;
        const rawT = ((pt.x - ch.ax) * vx + (pt.y - ch.ay) * vy) / lenSq;
        const userT = Math.max(0, Math.min(1, rawT));
        const errorPct = Math.abs(userT - ch.ratio) * 100;

        const ux = ch.ax + vx * userT;
        const uy = ch.ay + vy * userT;
        const tx = ch.ax + vx * ch.ratio;
        const ty = ch.ay + vy * ch.ratio;

        const resSvg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });
        resSvg.append(
          svgEl('line', {
            x1: ch.ax, y1: ch.ay, x2: ch.bx, y2: ch.by,
            stroke: 'currentColor', 'stroke-width': 5, 'stroke-linecap': 'round', opacity: 0.55,
          }),
          svgEl('line', {
            x1: tx, y1: ty - 22, x2: tx, y2: ty + 22,
            stroke: '#10B981', 'stroke-width': 3.5, 'stroke-linecap': 'round',
          }),
          svgEl('circle', { cx: tx, cy: ty, r: 7, fill: '#10B981' }),
          svgEl('circle', { cx: ux, cy: uy, r: 7, fill: '#F25F4C', stroke: '#FFFFFF', 'stroke-width': 2 })
        );

        submitOutcome({
          errorPct,
          headline: `${errorPct.toFixed(1)}% error`,
          subline: `Target ${(ch.ratio * 100).toFixed(1)}% • Your tap ${(userT * 100).toFixed(1)}%`,
          metrics: [
            { label: 'Target', value: `${(ch.ratio * 100).toFixed(1)}%` },
            { label: 'Your Tap', value: `${(userT * 100).toFixed(1)}%`, highlight: true },
            { label: 'Offset', value: `${((userT - ch.ratio) * 100) >= 0 ? '+' : ''}${((userT - ch.ratio) * 100).toFixed(1)}%` },
          ],
          feedback: 'Green = exact target, Coral = your tap.',
          visualSvg: resSvg,
        });
      });
    } else if (ch.kind === 'angle') {
      const wrap = el('div', { class: 'split-canvas-wrap' });
      const svg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });
      const ox = 150;
      const oy = 195;
      const rayLen = 140;
      const baseRad = (ch.baseDeg * Math.PI) / 180;
      const bx = ox + Math.cos(baseRad) * rayLen;
      const by = oy - Math.sin(baseRad) * rayLen;

      const baseRay = svgEl('line', {
        x1: ox, y1: oy, x2: bx, y2: by,
        stroke: 'currentColor', 'stroke-width': 5, 'stroke-linecap': 'round',
      });
      const secondRay = ch.secondRayDeg !== undefined
        ? (() => {
            const sRad = ((ch.baseDeg + ch.secondRayDeg) * Math.PI) / 180;
            return svgEl('line', {
              x1: ox, y1: oy,
              x2: ox + Math.cos(sRad) * rayLen,
              y2: oy - Math.sin(sRad) * rayLen,
              stroke: 'currentColor', 'stroke-width': 5, 'stroke-linecap': 'round',
            });
          })()
        : null;
      const userRay = svgEl('line', {
        x1: ox, y1: oy, x2: bx, y2: by,
        stroke: 'var(--accent)', 'stroke-width': 5, 'stroke-linecap': 'round', opacity: 0.35,
      });
      const vertex = svgEl('circle', { cx: ox, cy: oy, r: 7, fill: 'currentColor' });
      const hintTxt = svgEl('text', {
        x: 200, y: 36, 'text-anchor': 'middle', fill: 'currentColor',
        'font-size': 14, 'font-weight': 800, opacity: 0.75,
      });
      hintTxt.textContent = ch.secondRayDeg !== undefined
        ? 'Tap or drag the exact halfway bisector ray'
        : `Tap or drag counter-clockwise to form ${ch.targetDeg}°`;

      svg.append(userRay, baseRay, ...(secondRay ? [secondRay] : []), vertex, hintTxt);
      wrap.appendChild(svg);
      shell.stage.appendChild(wrap);

      let dragging = false;
      let lastDeg = ch.targetDeg;

      const computeAngle = (clientX, clientY) => {
        const pt = clientToSvgPoint(svg, clientX, clientY);
        const angleRad = Math.atan2(oy - pt.y, pt.x - ox);
        let deg = (angleRad * 180) / Math.PI - ch.baseDeg;
        while (deg < 0) deg += 360;
        if (deg > 270) deg = 0; // wrap near baseline
        return Math.max(0, Math.min(180, deg));
      };

      const updatePreview = (deg) => {
        lastDeg = deg;
        const r = ((ch.baseDeg + deg) * Math.PI) / 180;
        userRay.setAttribute('x2', (ox + Math.cos(r) * rayLen).toFixed(1));
        userRay.setAttribute('y2', (oy - Math.sin(r) * rayLen).toFixed(1));
        userRay.setAttribute('opacity', '1');
      };

      svg.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        dragging = true;
        try { svg.setPointerCapture(e.pointerId); } catch {}
        updatePreview(computeAngle(e.clientX, e.clientY));
      });
      svg.addEventListener('pointercancel', () => {
        dragging = false;
      });
      svg.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        updatePreview(computeAngle(e.clientX, e.clientY));
      });
      svg.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        const degError = Math.abs(lastDeg - ch.targetDeg);
        const errorPct = (degError / 180) * 100;

        const tRad = ((ch.baseDeg + ch.targetDeg) * Math.PI) / 180;
        const uRad = ((ch.baseDeg + lastDeg) * Math.PI) / 180;
        const resSvg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });
        resSvg.append(
          svgEl('line', { x1: ox, y1: oy, x2: bx, y2: by, stroke: 'currentColor', 'stroke-width': 4.5, 'stroke-linecap': 'round', opacity: 0.55 }),
          svgEl('line', {
            x1: ox, y1: oy,
            x2: ox + Math.cos(tRad) * rayLen, y2: oy - Math.sin(tRad) * rayLen,
            stroke: '#10B981', 'stroke-width': 5, 'stroke-linecap': 'round',
          }),
          svgEl('line', {
            x1: ox, y1: oy,
            x2: ox + Math.cos(uRad) * rayLen, y2: oy - Math.sin(uRad) * rayLen,
            stroke: '#F25F4C', 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-dasharray': '6 5',
          }),
          svgEl('circle', { cx: ox, cy: oy, r: 6, fill: 'currentColor' })
        );

        submitOutcome({
          errorPct,
          headline: `±${degError.toFixed(1)}° (${errorPct.toFixed(1)}%)`,
          subline: `Target ${ch.targetDeg}° • Your angle ${lastDeg.toFixed(1)}°`,
          metrics: [
            { label: 'Target', value: `${ch.targetDeg}°` },
            { label: 'Your Angle', value: `${lastDeg.toFixed(1)}°`, highlight: true },
            { label: 'Error %', value: `${errorPct.toFixed(1)}%` },
          ],
          feedback: 'Green solid = target angle, Coral dashed = your ray.',
          visualSvg: resSvg,
        });
      });
    } else if (ch.kind === 'center2d') {
      const wrap = el('div', { class: 'split-canvas-wrap' });
      const svg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });

      if (ch.shape === 'circle') {
        svg.appendChild(svgEl('circle', {
          cx: ch.cx, cy: ch.cy, r: ch.r,
          fill: 'var(--accent)', 'fill-opacity': 0.14, stroke: 'currentColor', 'stroke-width': 4,
        }));
      } else {
        const ptsStr = ch.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        svg.appendChild(svgEl('polygon', {
          points: ptsStr,
          fill: 'var(--accent)', 'fill-opacity': 0.14, stroke: 'currentColor', 'stroke-width': 4, 'stroke-linejoin': 'round',
        }));
      }

      wrap.appendChild(svg);
      shell.stage.appendChild(wrap);

      svg.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
        const dist = Math.hypot(pt.x - ch.cx, pt.y - ch.cy);
        const errorPct = (dist / ch.scaleRef) * 100;

        const resSvg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });
        if (ch.shape === 'circle') {
          resSvg.appendChild(svgEl('circle', {
            cx: ch.cx, cy: ch.cy, r: ch.r,
            fill: 'currentColor', 'fill-opacity': 0.08, stroke: 'currentColor', 'stroke-width': 3,
          }));
        } else {
          resSvg.appendChild(svgEl('polygon', {
            points: ch.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
            fill: 'currentColor', 'fill-opacity': 0.08, stroke: 'currentColor', 'stroke-width': 3,
          }));
        }
        resSvg.append(
          svgEl('line', { x1: ch.cx, y1: ch.cy, x2: pt.x, y2: pt.y, stroke: '#F25F4C', 'stroke-width': 2.5, 'stroke-dasharray': '4 3' }),
          svgEl('circle', { cx: ch.cx, cy: ch.cy, r: 7, fill: '#10B981' }),
          svgEl('circle', { cx: pt.x, cy: pt.y, r: 7, fill: '#F25F4C', stroke: '#FFFFFF', 'stroke-width': 2 })
        );

        submitOutcome({
          errorPct,
          headline: `${errorPct.toFixed(1)}% off center`,
          subline: `${ch.shape === 'circle' ? 'Circle Center' : 'Triangle Centroid'} — missed by ${Math.round(dist)} px.`,
          metrics: [
            { label: 'Distance', value: `${Math.round(dist)} px` },
            { label: 'Error %', value: `${errorPct.toFixed(1)}%`, highlight: true },
          ],
          feedback: 'Green dot = exact geometric center, Coral dot = your tap.',
          visualSvg: resSvg,
        });
      });
    } else if (ch.kind === 'double-it') {
      const s = ch.refSide;
      const factor = ch.areaFactor || 2;
      const scaleTarget = Math.sqrt(factor);
      const targetSide = s * scaleTarget;
      const isCircle = ch.shape === 'circle';
      let userSide = s;

      const wrap = el('div', { class: 'split-canvas-wrap' });
      const svg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });

      const refX = 48;
      const refY = 150 - s / 2;
      const refShape = isCircle
        ? svgEl('circle', {
            cx: refX + s / 2, cy: 150, r: s / 2,
            fill: 'currentColor', opacity: 0.16, stroke: 'currentColor', 'stroke-width': 3,
          })
        : svgEl('rect', {
            x: refX, y: refY, width: s, height: s, rx: 6,
            fill: 'currentColor', opacity: 0.16, stroke: 'currentColor', 'stroke-width': 3,
          });
      const refLbl = svgEl('text', {
        x: refX + s / 2, y: refY + s + 22, 'text-anchor': 'middle',
        fill: 'currentColor', 'font-size': 12, 'font-weight': 800,
      });
      refLbl.textContent = 'Area = 1×';

      const rightCx = 278;
      const rightCy = 150;
      const userShape = isCircle
        ? svgEl('circle', {
            cx: rightCx, cy: rightCy, r: userSide / 2,
            fill: 'var(--accent)', opacity: 0.25, stroke: 'var(--accent)', 'stroke-width': 3.5,
          })
        : svgEl('rect', {
            x: rightCx - userSide / 2, y: rightCy - userSide / 2,
            width: userSide, height: userSide, rx: 6,
            fill: 'var(--accent)', opacity: 0.25, stroke: 'var(--accent)', 'stroke-width': 3.5,
          });
      const rightLbl = svgEl('text', {
        x: rightCx, y: 274, 'text-anchor': 'middle',
        fill: 'currentColor', 'font-size': 12, 'font-weight': 800,
      });
      rightLbl.textContent = `Target Area = ${factor}×`;

      svg.append(refShape, refLbl, userShape, rightLbl);
      wrap.appendChild(svg);

      const minVal = factor < 1 ? s * 0.45 : s * 0.9;
      const maxVal = factor >= 3 ? s * 2.5 : (factor < 1 ? s * 1.1 : s * 2.2);
      const slider = el('input', {
        type: 'range',
        min: String(Math.round(minVal)),
        max: String(Math.round(maxVal)),
        step: '0.5',
        value: String(userSide),
        class: 'hsl-range',
        style: 'background: var(--pastel);',
        'aria-label': `Adjust ${isCircle ? 'circle' : 'square'} size`,
      });
      const sizeReadout = el('span', { class: 'mono', text: `${(userSide / s).toFixed(2)}× ${isCircle ? 'radius' : 'side'}` });

      slider.addEventListener('input', () => {
        userSide = Number(slider.value);
        if (isCircle) {
          userShape.setAttribute('r', (userSide / 2).toFixed(1));
        } else {
          userShape.setAttribute('x', (rightCx - userSide / 2).toFixed(1));
          userShape.setAttribute('y', (rightCy - userSide / 2).toFixed(1));
          userShape.setAttribute('width', userSide.toFixed(1));
          userShape.setAttribute('height', userSide.toFixed(1));
        }
        sizeReadout.textContent = `${(userSide / s).toFixed(2)}× ${isCircle ? 'radius' : 'side'}`;
      });

      const lockBtn = el('button', {
        type: 'button',
        class: 'btn btn-primary btn-lg',
        text: 'Lock In Area',
        onPointerdown: (e) => {
          e.preventDefault();
          const targetArea = factor * s * s;
          const userArea = userSide * userSide;
          const errorPct = (Math.abs(userArea - targetArea) / targetArea) * 100;
          const ratioArea = userArea / (s * s);
          const ratioSide = userSide / s;

          const resSvg = svgEl('svg', { viewBox: '0 0 400 300', class: 'split-svg' });
          if (isCircle) {
            resSvg.append(
              svgEl('circle', { cx: refX + s / 2, cy: 150, r: s / 2, fill: 'currentColor', opacity: 0.14, stroke: 'currentColor', 'stroke-width': 2.5 }),
              svgEl('circle', { cx: rightCx, cy: rightCy, r: targetSide / 2, fill: 'none', stroke: '#10B981', 'stroke-width': 3.5 }),
              svgEl('circle', { cx: rightCx, cy: rightCy, r: userSide / 2, fill: '#F25F4C', opacity: 0.24, stroke: '#F25F4C', 'stroke-width': 3, 'stroke-dasharray': '5 4' })
            );
          } else {
            resSvg.append(
              svgEl('rect', {
                x: refX, y: 150 - s / 2, width: s, height: s, rx: 5,
                fill: 'currentColor', opacity: 0.14, stroke: 'currentColor', 'stroke-width': 2.5,
              }),
              svgEl('rect', {
                x: rightCx - targetSide / 2, y: rightCy - targetSide / 2,
                width: targetSide, height: targetSide, rx: 5,
                fill: 'none', stroke: '#10B981', 'stroke-width': 3.5,
              }),
              svgEl('rect', {
                x: rightCx - userSide / 2, y: rightCy - userSide / 2,
                width: userSide, height: userSide, rx: 5,
                fill: '#F25F4C', opacity: 0.24, stroke: '#F25F4C', 'stroke-width': 3, 'stroke-dasharray': '5 4',
              })
            );
          }

          submitOutcome({
            errorPct,
            headline: `${ratioArea.toFixed(2)}× area (${errorPct.toFixed(1)}% off)`,
            subline: `${factor}× area needs √${factor} ≈ ${scaleTarget.toFixed(3)}× scale (you chose ${ratioSide.toFixed(2)}×).`,
            metrics: [
              { label: 'Target Scale', value: `${scaleTarget.toFixed(3)}× (√${factor})` },
              { label: 'Your Scale', value: `${ratioSide.toFixed(2)}×`, highlight: true },
              { label: 'Your Area', value: `${ratioArea.toFixed(2)}×` },
            ],
            feedback: `Green = √${factor}× scale (${factor}× area). Area scales with the square of side/radius!`,
            visualSvg: resSvg,
          });
        },
      });

      const controls = el('div', { class: 'double-controls' }, [
        el('div', { class: 'hsl-label-row' }, [
          el('span', { text: `Resize second ${isCircle ? 'circle' : 'square'}` }),
          sizeReadout,
        ]),
        slider,
        el('div', { style: 'display:flex; justify-content:center; margin-top:6px;' }, [lockBtn]),
      ]);

      shell.stage.append(wrap, controls);
    }
  };

  startRound();
  return () => {};
}
