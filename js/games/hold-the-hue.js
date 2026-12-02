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

const HUE_THRESHOLDS = [3.0, 7.0, 14.0, 25.0];

export function hslToRgb(h, s, l) {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0, g1 = 0, b1 = 0;

  if (hp < 1) { r1 = c; g1 = x; }
  else if (hp < 2) { r1 = x; g1 = c; }
  else if (hp < 3) { g1 = c; b1 = x; }
  else if (hp < 4) { g1 = x; b1 = c; }
  else if (hp < 5) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }

  const m = ln - c / 2;
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

function srgbToLinear(c255) {
  const v = c255 / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function rgbToLab(r, g, b) {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  // sRGB -> XYZ (D65)
  const x = (lr * 0.4124564 + lg * 0.3575761 + lb * 0.1804375) / 0.95047;
  const y = (lr * 0.2126729 + lg * 0.7151522 + lb * 0.0721750) / 1.00000;
  const z = (lr * 0.0193339 + lg * 0.1191920 + lb * 0.9503041) / 1.08883;

  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return [
    116 * fy - 16,
    500 * (fx - fy),
    200 * (fy - fz),
  ];
}

export function deltaE76(hslA, hslB) {
  const [r1, g1, b1] = hslToRgb(hslA.h, hslA.s, hslA.l);
  const [r2, g2, b2] = hslToRgb(hslB.h, hslB.s, hslB.l);
  const [L1, a1, b1Lab] = rgbToLab(r1, g1, b1);
  const [L2, a2, b2Lab] = rgbToLab(r2, g2, b2);
  return Math.sqrt((L1 - L2) ** 2 + (a1 - a2) ** 2 + (b1Lab - b2Lab) ** 2);
}

function hslCss(c) {
  return `hsl(${Math.round(c.h)}, ${Math.round(c.s)}%, ${Math.round(c.l)}%)`;
}

function randomColor(rng, { muted = false, ultraMuted = false } = {}) {
  return {
    h: rng.int(0, 359),
    s: ultraMuted ? rng.int(6, 24) : (muted ? rng.int(14, 42) : rng.int(32, 92)),
    l: rng.int(22, 78),
  };
}

function buildDecoyColor(base, rng, existing = [], minDe = 9.0) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const dh = rng.pick([-34, -22, 22, 34, -46, 46]);
    const dl = rng.pick([-16, -10, 10, 16]);
    const cand = {
      h: (base.h + dh + 360) % 360,
      s: Math.max(15, Math.min(95, base.s + rng.int(-12, 12))),
      l: Math.max(18, Math.min(82, base.l + dl)),
    };
    const distinct = existing.every((other) => deltaE76(cand, other) >= minDe);
    if (distinct) return cand;
  }
  return {
    h: (base.h + 35) % 360,
    s: Math.max(25, Math.min(90, base.s)),
    l: base.l > 50 ? base.l - 18 : base.l + 18,
  };
}

const HUE_MODES = [
  { id: 'auto', label: 'Adaptive Mix' },
  { id: 'single', label: 'Memory Match' },
  { id: 'complement', label: 'Complement 180°' },
  { id: 'gradient', label: 'Gradient Gap' },
  { id: 'sequence', label: 'Sequence Order' },
];

function buildDailyRounds(dateKey) {
  const rng = createDailyRng('hold-the-hue', dateKey);
  const seqTargets = [randomColor(rng), randomColor(rng), randomColor(rng)];
  const compBase = randomColor(rng);
  return [
    { kind: 'single', viewMs: 3000, target: randomColor(rng) },
    { kind: 'single', viewMs: 1500, target: randomColor(rng) },
    { kind: 'complement', viewMs: 2500, base: compBase, target: { h: (compBase.h + 180) % 360, s: compBase.s, l: compBase.l } },
    { kind: 'gradient', viewMs: 0, ...(() => {
      const c1 = randomColor(rng);
      const dh = rng.pick([-70, -50, 50, 70]);
      const c2 = { h: (c1.h + dh + 360) % 360, s: Math.max(25, Math.min(90, c1.s + rng.int(-15, 15))), l: Math.max(25, Math.min(75, c1.l + rng.int(-16, 16))) };
      const target = { h: (c1.h + dh / 2 + 360) % 360, s: Math.round((c1.s + c2.s) / 2), l: Math.round((c1.l + c2.l) / 2) };
      return { left: c1, right: c2, target };
    })() },
    { kind: 'sequence', viewMs: 3000, targets: seqTargets, decoyCount: 3, minDe: 9.0, rng },
  ];
}

function buildEndlessRound(roundIdx, tier = 1, hueMode = 'auto') {
  const rng = createEntropyRng();
  const pickMode = hueMode === 'auto'
    ? (tier <= 1 ? 'single' : (tier === 2 ? rng.pick(['single', 'complement', 'gradient']) : (tier <= 4 ? rng.pick(['single', 'complement', 'gradient', 'sequence']) : rng.pick(['single', 'complement', 'gradient', 'sequence']))))
    : hueMode;

  if (pickMode === 'complement') {
    const base = randomColor(rng, { muted: tier >= 5 });
    const viewMs = Math.max(1200, 2600 - (tier - 1) * 200);
    return { kind: 'complement', viewMs, base, target: { h: (base.h + 180) % 360, s: base.s, l: base.l } };
  }

  if (pickMode === 'gradient') {
    const c1 = randomColor(rng);
    const dh = rng.pick([-90, -64, 64, 90, 110, -110]);
    const c2 = { h: (c1.h + dh + 360) % 360, s: Math.max(20, Math.min(92, c1.s + rng.int(-24, 24))), l: Math.max(22, Math.min(78, c1.l + rng.int(-22, 22))) };
    const target = { h: (c1.h + dh / 2 + 360) % 360, s: Math.round((c1.s + c2.s) / 2), l: Math.round((c1.l + c2.l) / 2) };
    return { kind: 'gradient', viewMs: 0, left: c1, right: c2, target };
  }

  if (pickMode === 'sequence') {
    const len = tier >= 7 ? 5 : (tier >= 5 ? 4 : 3);
    return {
      kind: 'sequence',
      viewMs: len >= 5 ? 2800 : 3000,
      targets: Array.from({ length: len }, () => randomColor(rng, { muted: tier >= 6 })),
      decoyCount: len >= 4 ? 2 : 3,
      minDe: tier >= 6 ? 5.0 : (tier >= 4 ? 6.5 : 9.0),
      rng,
    };
  }

  const viewMs = Math.max(700, 3000 - (tier - 1) * 380);
  const ultraMuted = tier >= 6;
  const muted = !ultraMuted && tier >= 3 && roundIdx % 2 === 0;
  return { kind: 'single', viewMs, muted: muted || ultraMuted, target: randomColor(rng, { muted, ultraMuted }), rng };
}

export function mountHoldTheHue({ shell, meta, mode, onSwitchMode, onBackHome, onShareFallback }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyRounds = buildDailyRounds(todayKey);
  const adaptive = createAdaptiveTracker(10, loadState().games[meta.id]?.elo || 1000, (newElo) => updateGameElo(meta.id, newElo));

  let roundIndex = 0;
  let selectedHueMode = 'auto';
  let dailyResults = [];
  let timerId = 0;
  let rafId = 0;

  const cleanup = () => {
    if (timerId) clearTimeout(timerId);
    if (rafId) cancelAnimationFrame(rafId);
    timerId = 0;
    rafId = 0;
  };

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

    const ch = mode === 'classic' ? dailyRounds[roundIndex] : buildEndlessRound(roundIndex, adaptive.tier, selectedHueMode);
    const viewSec = (ch.viewMs / 1000).toFixed(1);

    if (mode === 'endless') {
      shell.subbar.appendChild(el('div', { class: 'level-strip' }, HUE_MODES.map((hm) =>
        el('button', {
          type: 'button',
          class: `level-chip ${selectedHueMode === hm.id ? 'is-active' : ''}`,
          text: hm.label,
          onClick: () => {
            if (selectedHueMode !== hm.id) {
              selectedHueMode = hm.id;
              startRound();
            }
          },
        })
      )));
    }

    shell.subbar.appendChild(el('span', {
      class: 'pill pill-accent',
      text: ch.kind === 'sequence'
        ? `${ch.targets.length}-Colour Sequence (${viewSec}s)`
        : (ch.kind === 'complement'
            ? `Complement 180° (${viewSec}s)`
            : (ch.kind === 'gradient' ? 'Gradient Midpoint' : `${viewSec}s ${ch.muted ? 'Muted Shade' : 'Colour'} Memory`)),
    }));
    if (mode === 'endless') {
      shell.subbar.appendChild(el('span', { class: 'pill', text: `Tier ${adaptive.tier} • Elo ${adaptive.skill}` }));
    }

    const finishRound = ({ dE, headline, subline, metrics, visualEl, feedback }) => {
      const rank = classifyRank(dE, HUE_THRESHOLDS);
      if (mode === 'endless') adaptive.record(rank);
      const prevPb = loadState().games[meta.id].personalBest;
      const isNewPb = prevPb === null || dE < prevPb;

      recordRoundAttempt(meta.id, {
        isAccurate: rank.accurate,
        pbCandidate: dE,
        higherIsBetter: false,
      });

      const fresh = loadState();
      const g = fresh.games[meta.id];

      if (mode === 'classic') {
        dailyResults.push({
          label: `Round ${roundIndex + 1} (${ch.kind === 'sequence' ? `${ch.targets.length}-Hue` : `${viewSec}s`})`,
          value: `${dE.toFixed(1)} ΔE`,
          dE,
          emoji: rank.emoji,
        });
      }

      const isDailyLast = mode === 'classic' && roundIndex === 4;
      if (isDailyLast) {
        const avgDe = dailyResults.reduce((s, r) => s + r.dE, 0) / 5;
        recordDailyCompletion(meta.id, {
          emojis: dailyResults.map((r) => r.emoji),
          summary: `Avg ${avgDe.toFixed(1)} ΔE`,
          avgError: Number(avgDe.toFixed(2)),
          rounds: dailyResults.map(({ label, value, emoji }) => ({ label, value, emoji })),
        }, todayKey);
      }

      updateHud();

      const shareText = mode === 'endless'
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            summary: `${dE.toFixed(1)} ΔE`,
          })
        : null;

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
        visualEl,
        primaryActionLabel: isDailyLast ? 'View Daily Summary' : 'Next Round',
        onPrimaryAction: () => {
          if (isDailyLast) showDailySummary();
          else {
            roundIndex += 1;
            startRound();
          }
        },
        shareText,
        onShareFallback,
      }));
    };

    if (ch.kind === 'single' || ch.kind === 'complement' || ch.kind === 'gradient') {
      const isComplement = ch.kind === 'complement';
      const isGradient = ch.kind === 'gradient';
      shell.setInstruction(
        isGradient
          ? 'Dial the exact midpoint colour that bridges Left and Right.'
          : (isComplement
              ? `Study this swatch (${viewSec}s), then dial its 180° Complementary Opposite!`
              : `Study the swatch for ${viewSec} seconds, then recreate it with HSL sliders.`)
      );

      const buildSliderRecallUi = (wrap) => {
        const user = { h: 180, s: 50, l: 50 };
        const userSwatch = el('div', {
          class: 'hue-big-swatch',
          style: `background-color: ${hslCss(user)}; height: 120px;`,
        });

        const anchorStrip = isGradient
          ? el('div', { class: 'hue-seq-slots', style: 'grid-template-columns: 1fr 1fr 1fr;' }, [
              el('div', { class: 'hue-seq-slot is-filled', style: `height:74px;background:${hslCss(ch.left)};` }),
              userSwatch,
              el('div', { class: 'hue-seq-slot is-filled', style: `height:74px;background:${hslCss(ch.right)};` }),
            ])
          : null;
        if (isGradient) userSwatch.style.height = '74px';

        const hSlider = el('input', {
          type: 'range', min: '0', max: '359', value: String(user.h),
          class: 'hsl-range',
          style: 'background: linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%);',
          'aria-label': 'Hue',
        });
        const sSlider = el('input', {
          type: 'range', min: '0', max: '100', value: String(user.s),
          class: 'hsl-range',
          'aria-label': 'Saturation',
        });
        const lSlider = el('input', {
          type: 'range', min: '0', max: '100', value: String(user.l),
          class: 'hsl-range',
          'aria-label': 'Lightness',
        });

        const hVal = el('span', { class: 'mono', text: `${user.h}°` });
        const sVal = el('span', { class: 'mono', text: `${user.s}%` });
        const lVal = el('span', { class: 'mono', text: `${user.l}%` });

        const syncSliders = () => {
          userSwatch.style.backgroundColor = hslCss(user);
          sSlider.style.background = `linear-gradient(to right, hsl(${user.h},0%,${user.l}%), hsl(${user.h},100%,${user.l}%))`;
          lSlider.style.background = `linear-gradient(to right, #000, hsl(${user.h},${user.s}%,50%), #fff)`;
          hVal.textContent = `${user.h}°`;
          sVal.textContent = `${user.s}%`;
          lVal.textContent = `${user.l}%`;
        };
        syncSliders();

        hSlider.addEventListener('input', () => { user.h = Number(hSlider.value); syncSliders(); });
        sSlider.addEventListener('input', () => { user.s = Number(sSlider.value); syncSliders(); });
        lSlider.addEventListener('input', () => { user.l = Number(lSlider.value); syncSliders(); });

        const lockBtn = el('button', {
          type: 'button',
          class: 'btn btn-primary btn-lg',
          text: 'Lock Colour',
          onPointerdown: (e) => {
            e.preventDefault();
            const dE = deltaE76(ch.target, user);
            const matchPct = Math.max(0, Math.min(100, 100 - dE * 1.4));

            const compare = el('div', { class: 'hue-compare-pair' }, [
              el('div', { class: 'hue-compare-box' }, [
                el('div', { class: 'hue-compare-color', style: `background:${hslCss(ch.target)};` }),
                el('div', { class: 'hue-compare-meta mono', text: `Target: ${Math.round(ch.target.h)}° ${ch.target.s}% ${ch.target.l}%` }),
              ]),
              el('div', { class: 'hue-compare-box' }, [
                el('div', { class: 'hue-compare-color', style: `background:${hslCss(user)};` }),
                el('div', { class: 'hue-compare-meta mono', text: `Yours: ${user.h}° ${user.s}% ${user.l}%` }),
              ]),
            ]);

            finishRound({
              dE,
              headline: `${dE.toFixed(1)} ΔE (CIE76)`,
              subline: `${matchPct.toFixed(0)}% perceptual colour match`,
              metrics: [
                { label: 'CIE76 ΔE', value: dE.toFixed(1), highlight: true },
                { label: 'Hue Diff', value: `${Math.round(Math.min(Math.abs(user.h - ch.target.h), 360 - Math.abs(user.h - ch.target.h)))}°` },
                { label: 'Sat / Light', value: `${user.s - ch.target.s >= 0 ? '+' : ''}${user.s - ch.target.s}% / ${user.l - ch.target.l >= 0 ? '+' : ''}${user.l - ch.target.l}%` },
              ],
              visualEl: compare,
              feedback: isComplement
                ? '180° across the hue wheel = exact complement!'
                : 'Under 3.0 ΔE is near-indistinguishable to the human eye.',
            });
          },
        });

        wrap.innerHTML = '';
        wrap.append(
          isGradient ? anchorStrip : userSwatch,
          el('div', { class: 'hsl-sliders' }, [
            el('div', { class: 'hsl-row' }, [
              el('div', { class: 'hsl-label-row' }, [el('span', { text: 'Hue' }), hVal]),
              hSlider,
            ]),
            el('div', { class: 'hsl-row' }, [
              el('div', { class: 'hsl-label-row' }, [el('span', { text: 'Saturation' }), sVal]),
              sSlider,
            ]),
            el('div', { class: 'hsl-row' }, [
              el('div', { class: 'hsl-label-row' }, [el('span', { text: 'Lightness' }), lVal]),
              lSlider,
            ]),
          ]),
          lockBtn
        );
      };

      const wrap = el('div', { class: 'hue-swatch-stage' });
      shell.stage.innerHTML = '';
      shell.stage.appendChild(wrap);

      if (isGradient) {
        buildSliderRecallUi(wrap);
      } else {
        const displayColor = isComplement ? ch.base : ch.target;
        const swatch = el('div', {
          class: 'hue-big-swatch',
          style: `background-color: ${hslCss(displayColor)};`,
        });
        const timerFill = el('div', { class: 'hue-timer-fill' });
        const timerTrack = el('div', { class: 'hue-timer-track' }, [timerFill]);
        const hint = el('div', {
          class: 'setting-desc',
          text: isComplement ? `Find its 180° opposite after ${viewSec}s…` : `Memorize this colour (${viewSec}s)…`,
        });
        wrap.append(swatch, timerTrack, hint);

        const startAt = performance.now();
        const tickBar = (now) => {
          const pctLeft = Math.max(0, 1 - (now - startAt) / ch.viewMs);
          timerFill.style.transform = `scaleX(${pctLeft})`;
          if (pctLeft > 0) rafId = requestAnimationFrame(tickBar);
        };
        rafId = requestAnimationFrame(tickBar);

        timerId = setTimeout(() => {
          cancelAnimationFrame(rafId);
          buildSliderRecallUi(wrap);
        }, ch.viewMs);
      }
    } else {
      // N-colour sequence challenge (3 or 4 colours)
      const slotCount = ch.targets.length;
      const decoyCount = ch.decoyCount || 3;
      const minDe = ch.minDe || 9.0;
      shell.setInstruction(`Memorize all ${slotCount} colours in order (${viewSec}s), then recall them left-to-right.`);
      const wrap = el('div', { class: 'hue-swatch-stage' });
      const row = el('div', {
        class: 'hue-seq-slots',
        style: `grid-template-columns: repeat(${slotCount}, 1fr);`,
      }, ch.targets.map((c, idx) =>
        el('div', {
          class: 'hue-seq-slot is-filled',
          style: `background:${hslCss(c)}; height:128px; color:#fff; text-shadow:0 1px 3px rgba(0,0,0,0.45);`,
          text: String(idx + 1),
        })
      ));
      const timerFill = el('div', { class: 'hue-timer-fill' });
      const timerTrack = el('div', { class: 'hue-timer-track' }, [timerFill]);
      const hint = el('div', { class: 'setting-desc', text: `Study the ${slotCount} colours from left (1) to right (${slotCount})…` });

      wrap.append(row, timerTrack, hint);
      shell.stage.innerHTML = '';
      shell.stage.appendChild(wrap);

      const startAt = performance.now();
      const tickBar = (now) => {
        const pctLeft = Math.max(0, 1 - (now - startAt) / ch.viewMs);
        timerFill.style.transform = `scaleX(${pctLeft})`;
        if (pctLeft > 0) rafId = requestAnimationFrame(tickBar);
      };
      rafId = requestAnimationFrame(tickBar);

      timerId = setTimeout(() => {
        cancelAnimationFrame(rafId);
        const seqRng = ch.rng || createEntropyRng();
        const rawPool = ch.targets.map((c) => ({ ...c }));
        for (let d = 0; d < decoyCount; d++) {
          rawPool.push(buildDecoyColor(ch.targets[d % slotCount], seqRng, rawPool, minDe));
        }
        const pool = seqRng.shuffle(rawPool);

        const picks = Array(slotCount).fill(null); // pool indices
        const slotEls = Array.from({ length: slotCount }, (_, slotIdx) => {
          const sEl = el('button', {
            type: 'button',
            class: 'hue-seq-slot',
            text: `Slot ${slotIdx + 1}`,
          });
          sEl.addEventListener('click', () => {
            if (picks[slotIdx] !== null) {
              picks[slotIdx] = null;
              renderPicker();
            }
          });
          return sEl;
        });

        const chipEls = pool.map((c, idx) => {
          const btn = el('button', {
            type: 'button',
            class: 'hue-palette-chip',
            style: `background:${hslCss(c)};`,
            'aria-label': `Colour swatch ${idx + 1}`,
          });
          btn.addEventListener('click', () => {
            const emptyIdx = picks.indexOf(null);
            if (emptyIdx === -1) return;
            picks[emptyIdx] = idx;
            renderPicker();
          });
          return btn;
        });

        const submitBtn = el('button', {
          type: 'button',
          class: 'btn btn-primary btn-lg',
          text: 'Check Sequence',
          disabled: true,
        });

        const renderPicker = () => {
          slotEls.forEach((sEl, i) => {
            const pIdx = picks[i];
            if (pIdx === null) {
              sEl.className = 'hue-seq-slot';
              sEl.style.background = '';
              sEl.textContent = `Slot ${i + 1}`;
            } else {
              sEl.className = 'hue-seq-slot is-filled';
              sEl.style.background = hslCss(pool[pIdx]);
              sEl.textContent = String(i + 1);
            }
          });
          chipEls.forEach((cEl, idx) => {
            cEl.disabled = picks.includes(idx);
          });
          submitBtn.disabled = picks.includes(null);
        };

        submitBtn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          if (picks.includes(null)) return;
          const chosen = picks.map((pIdx) => pool[pIdx]);
          const perSlot = ch.targets.map((t, i) => deltaE76(t, chosen[i]));
          const avgDe = perSlot.reduce((s, v) => s + v, 0) / slotCount;
          const exactSlots = perSlot.filter((d) => d < 0.01).length;

          const compareEl = el('div', { style: 'display:flex; flex-direction:column; gap:8px;' }, [
            el('div', { class: 'setting-desc', text: 'Top row: Target order • Bottom row: Your order' }),
            el('div', { class: 'hue-seq-slots', style: `grid-template-columns: repeat(${slotCount}, 1fr);` }, ch.targets.map((c) =>
              el('div', { class: 'hue-seq-slot is-filled', style: `height:48px; background:${hslCss(c)};` })
            )),
            el('div', { class: 'hue-seq-slots', style: `grid-template-columns: repeat(${slotCount}, 1fr);` }, chosen.map((c) =>
              el('div', { class: 'hue-seq-slot is-filled', style: `height:48px; background:${hslCss(c)};` })
            )),
          ]);

          finishRound({
            dE: avgDe,
            headline: `${exactSlots}/${slotCount} exact (${avgDe.toFixed(1)} ΔE)`,
            subline: `${slotCount}-colour sequence recall scored by CIE76 distance.`,
            metrics: [
              { label: 'Exact Slots', value: `${exactSlots} / ${slotCount}` },
              { label: 'Avg ΔE', value: avgDe.toFixed(1), highlight: true },
            ],
            visualEl: compareEl,
            feedback: 'Tap any filled slot before submitting to swap a pick.',
          });
        });

        wrap.innerHTML = '';
        wrap.append(
          el('div', { class: 'setting-desc', text: 'Tap swatches in order (tap a slot to clear it):' }),
          el('div', { class: 'hue-seq-slots', style: `grid-template-columns: repeat(${slotCount}, 1fr);` }, slotEls),
          el('div', { class: 'hue-seq-palette' }, chipEls),
          submitBtn
        );
        renderPicker();
      }, ch.viewMs);
    }
  };

  startRound();
  return cleanup;
}
