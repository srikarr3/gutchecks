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
  updateState,
  updateGameElo,
  recordRoundAttempt,
  recordDailyCompletion,
  getEffectiveCalibrationMs,
  getActiveStreakCount,
} from '../storage.js';
import { buildGameShareText } from '../share.js';

import { getSharedAudioContext } from '../audio.js';

const BEAT_THRESHOLDS = [15, 30, 55, 90];

function getAudioContext() {
  return getSharedAudioContext();
}

function scheduleMetronomeClick(ctx, whenSec, accented = false) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(accented ? 980 : 680, whenSec);

  gain.gain.setValueAtTime(0.0001, whenSec);
  gain.gain.exponentialRampToValueAtTime(accented ? 0.35 : 0.24, whenSec + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, whenSec + 0.055);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(whenSec);
  osc.stop(whenSec + 0.06);
}

export function analyzeBeatDrifts(signedErrors) {
  const n = signedErrors.length;
  if (n === 0) {
    return { avgAbsDriftMs: 0, meanSignedMs: 0, slopeMsPerBeat: 0, trendLabel: 'Steady' };
  }
  const avgAbsDriftMs = signedErrors.reduce((s, v) => s + Math.abs(v), 0) / n;
  const meanSignedMs = signedErrors.reduce((s, v) => s + v, 0) / n;

  // Linear regression slope across beat index 0..n-1
  const meanX = (n - 1) / 2;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    num += dx * (signedErrors[i] - meanSignedMs);
    den += dx * dx;
  }
  const slopeMsPerBeat = den > 0 ? num / den : 0;

  let trendLabel = 'Steady tempo (locked in)';
  if (slopeMsPerBeat < -3.5) {
    trendLabel = 'You speed up (rushing)';
  } else if (slopeMsPerBeat > 3.5) {
    trendLabel = 'You slow down (dragging)';
  }

  return { avgAbsDriftMs, meanSignedMs, slopeMsPerBeat, trendLabel };
}

const BEAT_STYLES = [
  { id: 'auto', label: 'Adaptive Mix' },
  { id: 'onbeat', label: 'Pure Tempo' },
  { id: 'offbeat', label: 'Off-Beat (&)' },
  { id: 'double', label: 'Double-Time 2×' },
  { id: 'gaps', label: 'Silent Cues' },
];

function buildDailyRounds(dateKey) {
  const rng = createDailyRng('beat-keeper', dateKey);
  return [
    { bpm: rng.int(68, 86), offBeat: false, silentBeat3: false, silentBeat4: false, stepBeats: 1, cueCount: 4 },
    { bpm: rng.int(98, 122), offBeat: false, silentBeat3: false, silentBeat4: false, stepBeats: 1, cueCount: 4 },
    { bpm: rng.int(84, 110), offBeat: true, silentBeat3: false, silentBeat4: false, stepBeats: 1, cueCount: 4 },
    { bpm: rng.int(64, 84), offBeat: false, silentBeat3: false, silentBeat4: false, stepBeats: 0.5, cueCount: 4 },
    { bpm: rng.int(110, 144), offBeat: false, silentBeat3: true, silentBeat4: false, stepBeats: 1, cueCount: 4 },
  ];
}

function buildEndlessRound(roundIdx, tier = 1, style = 'auto') {
  const rng = createEntropyRng();
  const chosenStyle = style === 'auto'
    ? (tier <= 1 ? 'onbeat' : (tier === 2 ? rng.pick(['onbeat', 'offbeat']) : (tier <= 4 ? rng.pick(['onbeat', 'offbeat', 'double', 'gaps']) : rng.pick(['offbeat', 'double', 'gaps', 'waltz', 'halftime']))))
    : style;

  const offBeat = chosenStyle === 'offbeat';
  const silentBeat3 = chosenStyle === 'gaps' || (tier >= 5 && rng.next() < 0.45);
  const silentBeat4 = chosenStyle === 'gaps' && tier >= 6 && rng.next() < 0.55;
  const stepBeats = chosenStyle === 'double' ? 0.5 : (chosenStyle === 'halftime' ? 2.0 : 1);
  const cueCount = chosenStyle === 'waltz' ? 3 : 4;

  let minBpm = 72;
  let maxBpm = 112;
  if (chosenStyle === 'double') { minBpm = 56; maxBpm = Math.min(108, 78 + tier * 4); }
  else if (chosenStyle === 'halftime') { minBpm = 128; maxBpm = 192; }
  else if (tier === 2) { minBpm = 62; maxBpm = 148; }
  else if (tier <= 4) { minBpm = offBeat ? 84 : 120; maxBpm = offBeat ? 132 : 182; }
  else { minBpm = offBeat ? 92 : 52; maxBpm = offBeat ? 156 : 208; }

  return {
    bpm: rng.int(minBpm, maxBpm),
    offBeat,
    silentBeat3,
    silentBeat4,
    stepBeats,
    cueCount,
  };
}

export function mountBeatKeeper({ shell, meta, mode, onSwitchMode, onBackHome, onShareFallback, onOpenCalibration }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyRounds = buildDailyRounds(todayKey);
  const adaptive = createAdaptiveTracker(10, loadState().games[meta.id]?.elo || 1000, (newElo) => updateGameElo(meta.id, newElo));

  let roundIndex = 0;
  let selectedStyle = 'auto';
  let dailyResults = [];
  let rafId = 0;
  let extraCleanup = null;

  const cleanup = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (extraCleanup) {
      extraCleanup();
      extraCleanup = null;
    }
  };

  const renderSubbar = () => {
    shell.subbar.innerHTML = '';
    const state = loadState();
    const isVisualOnly = Boolean(state.settings.visualFlash);
    const calMs = getEffectiveCalibrationMs(state);

    const visualToggle = el('button', {
      type: 'button',
      class: `level-chip ${isVisualOnly ? 'is-active' : ''}`,
      text: isVisualOnly ? 'Visual-Flash Mode: ON (Silent)' : 'Audio + Pulse Mode',
      onClick: () => {
        updateState((s) => {
          s.settings.visualFlash = !s.settings.visualFlash;
        });
        renderSubbar();
      },
    });

    const calBtn = el('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      text: calMs > 0 ? `Calibrated (−${Math.round(calMs)} ms)` : 'Calibrate latency',
      onClick: onOpenCalibration,
    });

    shell.subbar.append(visualToggle, calBtn);
    if (mode === 'endless') {
      shell.subbar.appendChild(el('div', { class: 'level-strip' }, BEAT_STYLES.map((st) =>
        el('button', {
          type: 'button',
          class: `level-chip ${selectedStyle === st.id ? 'is-active' : ''}`,
          text: st.label,
          onClick: () => {
            if (selectedStyle !== st.id) {
              selectedStyle = st.id;
              startRound();
            }
          },
        })
      )));
      shell.subbar.appendChild(el('span', { class: 'pill pill-accent', text: `Tier ${adaptive.tier} • Elo ${adaptive.skill}` }));
    }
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
    renderSubbar();
    updateHud();

    const state = loadState();
    if (mode === 'classic' && roundIndex === 0 && state.games[meta.id].dailyCompletions[todayKey]) {
      showDailySummary(state.games[meta.id].dailyCompletions[todayKey]);
      return;
    }

    const cfg = mode === 'classic' ? dailyRounds[roundIndex] : buildEndlessRound(roundIndex, adaptive.tier, selectedStyle);
    const cueCount = cfg.cueCount || 4;
    const stepBeats = cfg.stepBeats || 1;
    const beatMs = 60000 / cfg.bpm;
    const beatSec = 60 / cfg.bpm;

    const challengeNotes = [];
    if (cueCount === 3) challengeNotes.push('3/4 Waltz');
    if (stepBeats === 0.5) challengeNotes.push('Double-Time 2×');
    if (stepBeats === 2.0) challengeNotes.push('Half-Time 0.5×');
    if (cfg.offBeat) challengeNotes.push('Off-Beat (&)');
    if (cfg.silentBeat3 && cfg.silentBeat4) challengeNotes.push('Silent Cues 3 & 4');
    else if (cfg.silentBeat3) challengeNotes.push('Silent Cue 3');
    shell.setInstruction(challengeNotes.length
      ? `${challengeNotes.join(' + ')} (${cfg.bpm} BPM): Follow ${cueCount} cues, then tap 8 beats.`
      : `Listen/watch ${cueCount} cue beats at ${cfg.bpm} BPM, then tap the next 8 beats.`);

    let phase = 'ready'; // 'ready' | 'cue' | 'tap' | 'done'
    let basePerfMs = 0;
    let tapPerfTimes = [];
    let flashedCueCount = 0;
    let lastTapPerf = 0;

    const handleTap = (now) => {
      if (phase === 'ready') {
        startMetronome();
        return;
      }

      if (phase === 'cue' && flashedCueCount < cueCount) {
        padSub.textContent = `Wait for cue beat ${cueCount}…`;
        return;
      }

      if (phase === 'cue' && flashedCueCount >= cueCount && now >= basePerfMs + (cueCount - 0.8) * beatMs) {
        phase = 'tap';
      }

      if (phase === 'tap') {
        if (now - lastTapPerf < 75) return; // debounce accidental double bounce
        lastTapPerf = now;
        pad.classList.add('is-tapped');
        setTimeout(() => pad.classList.remove('is-tapped'), 80);

        const idx = tapPerfTimes.length;
        tapPerfTimes.push(now);
        if (tapPips[idx]) tapPips[idx].classList.add('is-hit');
        padSub.textContent = `${tapPerfTimes.length} / 8 taps`;

        if (tapPerfTimes.length >= 8) {
          finishRound();
        }
      }
    };

    const onKeyDown = (e) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'Enter') {
        if (phase === 'ready' || phase === 'cue' || phase === 'tap') {
          e.preventDefault();
          handleTap(performance.now());
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    extraCleanup = () => window.removeEventListener('keydown', onKeyDown);

    const flashOverlay = el('div', { class: 'beat-flash-screen' });
    const bpmBadge = el('div', { class: 'beat-bpm-badge' }, [
      el('span', { class: 'mono', text: `${cfg.bpm} BPM` }),
      stepBeats === 0.5 ? el('span', { class: 'pill pill-accent', text: '2× Tap Speed' }) : null,
      stepBeats === 2.0 ? el('span', { class: 'pill pill-accent', text: '0.5× Half-Time' }) : null,
      cueCount === 3 ? el('span', { class: 'pill', text: '3/4 Cue' }) : null,
      cfg.offBeat ? el('span', { class: 'pill pill-accent', text: 'Off-Beat (&)' }) : null,
      cfg.silentBeat3 ? el('span', { class: 'pill', text: cfg.silentBeat4 ? 'Silent 3 & 4' : 'Silent Cue 3' }) : null,
    ]);

    const cuePips = Array.from({ length: cueCount }, () => el('span', { class: 'beat-pip is-cue' }));
    const tapPips = Array.from({ length: 8 }, () => el('span', { class: 'beat-pip' }));
    const pipsRow = el('div', { class: 'beat-dots-row' }, [
      ...cuePips,
      el('span', { style: 'width:10px;' }),
      ...tapPips,
    ]);

    const padTitle = el('span', { text: 'Start Beat' });
    const padSub = el('span', { class: 'setting-desc', text: 'Tap for 4-beat cue' });
    const pad = el('button', { type: 'button', class: 'beat-pad' }, [padTitle, padSub]);

    const arena = el('div', { class: 'beat-arena' }, [bpmBadge, pipsRow, pad]);
    shell.stage.innerHTML = '';
    shell.stage.append(flashOverlay, arena);

    const triggerVisualBeat = (isFlashMode) => {
      pad.classList.add('is-flashing');
      if (isFlashMode) flashOverlay.classList.add('is-on');
      setTimeout(() => {
        pad.classList.remove('is-flashing');
        flashOverlay.classList.remove('is-on');
      }, Math.min(130, beatMs * 0.35));
    };

    const startMetronome = () => {
      phase = 'cue';
      const s = loadState();
      const visualOnly = Boolean(s.settings.visualFlash);
      const useAudio = !visualOnly && Boolean(s.settings.sound);
      const leadMs = 150;

      if (useAudio) {
        const ctx = getAudioContext();
        if (ctx) {
          const t0 = ctx.currentTime + leadMs / 1000;
          basePerfMs = performance.now() + (t0 - ctx.currentTime) * 1000;
          for (let i = 0; i < cueCount; i++) {
            if ((cfg.silentBeat3 && i === 2) || (cfg.silentBeat4 && i === 3)) continue;
            scheduleMetronomeClick(ctx, t0 + i * beatSec, i === 0);
          }
        } else {
          basePerfMs = performance.now() + leadMs;
        }
      } else {
        basePerfMs = performance.now() + leadMs;
      }

      padTitle.textContent = 'Listen…';
      padSub.textContent = cfg.offBeat ? 'Count: 1 · 2 · 3 · 4 · &!' : (cueCount === 3 ? 'Count: 1 · 2 · 3' : 'Count: 1 · 2 · 3 · 4');

      const loop = (now) => {
        while (flashedCueCount < cueCount && now >= basePerfMs + flashedCueCount * beatMs - 4) {
          const isSilentCue = (cfg.silentBeat3 && flashedCueCount === 2) || (cfg.silentBeat4 && flashedCueCount === 3);
          cuePips[flashedCueCount].classList.add('is-active');
          padTitle.textContent = isSilentCue ? `Cue ${flashedCueCount + 1} (Silent)` : `Cue ${flashedCueCount + 1} / ${cueCount}`;
          if (!isSilentCue) triggerVisualBeat(visualOnly || true);
          flashedCueCount += 1;
        }

        if (flashedCueCount >= cueCount && phase === 'cue') {
          const firstCueEnd = basePerfMs + (cueCount - 0.6) * beatMs;
          if (now >= firstCueEnd) {
            phase = 'tap';
            padTitle.textContent = cfg.offBeat ? 'TAP &!' : (stepBeats === 0.5 ? 'TAP 2×!' : 'TAP!');
            padSub.textContent = `0 / 8 taps`;
          }
        }

        if (phase === 'cue' || phase === 'tap') {
          rafId = requestAnimationFrame(loop);
        }
      };
      rafId = requestAnimationFrame(loop);
    };

    const finishRound = () => {
      cleanup();
      phase = 'done';

      const calMs = getEffectiveCalibrationMs(loadState());
      const offsetBeats = cfg.offBeat ? 0.5 : 0;
      const expectedTimes = Array.from({ length: 8 }, (_, k) =>
        basePerfMs + (cueCount + k * stepBeats + offsetBeats) * beatMs
      );
      const signedErrors = tapPerfTimes.map((t, k) => (t - calMs) - expectedTimes[k]);
      const analysis = analyzeBeatDrifts(signedErrors);

      const rank = classifyRank(analysis.avgAbsDriftMs, BEAT_THRESHOLDS);
      const prevPb = loadState().games[meta.id].personalBest;
      const isNewPb = prevPb === null || analysis.avgAbsDriftMs < prevPb;

      recordRoundAttempt(meta.id, {
        isAccurate: rank.accurate,
        pbCandidate: analysis.avgAbsDriftMs,
        higherIsBetter: false,
      });

      const fresh = loadState();
      const g = fresh.games[meta.id];

      if (mode === 'endless') {
        adaptive.record(rank);
      }

      if (mode === 'classic') {
        dailyResults.push({
          label: `Round ${roundIndex + 1} (${cfg.bpm} BPM${cfg.offBeat ? ' &' : ''})`,
          value: `±${Math.round(analysis.avgAbsDriftMs)} ms`,
          avgDrift: analysis.avgAbsDriftMs,
          emoji: rank.emoji,
        });
      }

      const isDailyLast = mode === 'classic' && roundIndex === 4;
      if (isDailyLast) {
        const overallAvg = dailyResults.reduce((s, r) => s + r.avgDrift, 0) / 5;
        recordDailyCompletion(meta.id, {
          emojis: dailyResults.map((r) => r.emoji),
          summary: `Avg ±${Math.round(overallAvg)} ms drift`,
          avgError: Math.round(overallAvg),
          rounds: dailyResults.map(({ label, value, emoji }) => ({ label, value, emoji })),
        }, todayKey);
      }

      updateHud();

      // Visual 8-beat drift strip
      const maxPlotMs = Math.max(80, ...signedErrors.map((e) => Math.abs(e)));
      const driftViz = el('div', { class: 'drift-bars' }, signedErrors.map((err, idx) => {
        // Negative = early (top), Positive = late (bottom)
        const pctY = 50 + Math.max(-45, Math.min(45, (err / maxPlotMs) * 45));
        const pinColor = Math.abs(err) <= 30 ? 'var(--rank-swiss)' : 'var(--accent)';
        return el('div', { class: 'drift-col' }, [
          el('div', { class: 'drift-bar-wrap' }, [
            el('div', { class: 'drift-zero' }),
            el('div', { class: 'drift-pin', style: `top:${pctY}%; background:${pinColor};` }),
          ]),
          el('span', { class: 'mono', text: `${err >= 0 ? '+' : ''}${Math.round(err)}` }),
          el('span', { class: 'setting-desc', text: `B${idx + 1}` }),
        ]);
      }));

      const shareText = mode === 'endless'
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            summary: `±${Math.round(analysis.avgAbsDriftMs)} ms @ ${cfg.bpm} BPM`,
            biasNote: analysis.trendLabel,
          })
        : null;

      shell.stage.innerHTML = '';
      shell.stage.appendChild(renderResultCard({
        rank,
        headline: `±${Math.round(analysis.avgAbsDriftMs)} ms drift`,
        subline: `${cfg.bpm} BPM${cfg.offBeat ? ' (Off-beat)' : ''} • ${analysis.trendLabel}`,
        metrics: [
          { label: 'Avg Drift', value: `±${Math.round(analysis.avgAbsDriftMs)} ms`, highlight: true },
          { label: 'Mean Bias', value: `${analysis.meanSignedMs >= 0 ? '+' : ''}${Math.round(analysis.meanSignedMs)} ms` },
          { label: 'Tempo', value: analysis.slopeMsPerBeat < -3.5 ? 'Speeding up' : (analysis.slopeMsPerBeat > 3.5 ? 'Slowing down' : 'Steady') },
        ],
        isNewPb,
        pbText: meta.formatPb(g.personalBest),
        runStreak: g.currentRunStreak,
        feedback: 'Each bar shows your tap offset in ms (above = early, below = late).',
        visualEl: driftViz,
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

    pad.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      handleTap(performance.now());
    });
  };

  startRound();
  return () => {
    cleanup();
  };
}
