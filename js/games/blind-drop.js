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
  getEffectiveCalibrationMs,
  getActiveStreakCount,
} from '../storage.js';
import { buildGameShareText } from '../share.js';
import { createChallengePayload, createChallengeUrl } from '../challenge.js';

const DROP_THRESHOLDS = [35, 80, 160, 320];

const DROP_MODES = [
  { id: 'auto', label: 'Adaptive Mix' },
  { id: 'Linear', label: 'Linear' },
  { id: 'Gravity', label: 'Gravity' },
  { id: 'Friction', label: 'Friction' },
  { id: 'Pendulum', label: 'Pendulum' },
  { id: 'Rebound', label: 'Wall Rebound' },
];

function posAtProgress(u, cfg) {
  const clamped = Math.max(0, u);
  if (cfg.physics === 'Pendulum') {
    return clamped >= 1 ? clamped : 0.5 - 0.5 * Math.cos(Math.PI * clamped);
  }
  if (cfg.physics === 'Rebound') {
    const d = 2 * clamped;
    return d <= 1 ? d : 2 - d;
  }
  return Math.pow(clamped, cfg.exp);
}

function buildChallengeConfig(rng, roundIdx, tier = 1, isClassic = false, forcedMode = 'auto') {
  let physics = 'Linear';
  let exp = 1.0;
  if (forcedMode !== 'auto') {
    physics = forcedMode;
  } else if (isClassic) {
    const classicSeq = ['Linear', 'Linear', 'Pendulum', 'Gravity', 'Rebound'];
    physics = classicSeq[Math.min(4, roundIdx)];
  } else if (tier >= 2) {
    const pool = tier >= 5
      ? ['Gravity', 'Friction', 'Pendulum', 'Rebound']
      : (tier >= 3 ? ['Linear', 'Gravity', 'Friction', 'Pendulum'] : ['Linear', 'Pendulum', 'Gravity']);
    physics = rng.pick(pool);
  }

  if (physics === 'Gravity') exp = tier >= 7 ? 2.05 : 1.6;
  else if (physics === 'Friction') exp = tier >= 7 ? 0.52 : 0.65;

  const totalMs = rng.int(tier >= 5 ? 1350 : 1700, tier >= 6 ? 3900 : 3200);
  const tunnelStart = isClassic
    ? rng.range(0.36, 0.48)
    : Math.max(0.14, rng.range(0.46 - (tier - 1) * 0.045, 0.52 - (tier - 1) * 0.04));
  const targetPos = physics === 'Rebound' ? rng.range(0.55, 0.78) : rng.range(0.76, 0.94);

  let targetNormTime;
  if (physics === 'Pendulum') {
    targetNormTime = Math.acos(1 - 2 * targetPos) / Math.PI;
  } else if (physics === 'Rebound') {
    targetNormTime = (2 - targetPos) / 2;
  } else {
    targetNormTime = Math.pow(targetPos, 1 / exp);
  }

  return {
    physics,
    gravity: physics === 'Gravity',
    exp,
    totalMs,
    tunnelStart,
    targetPos,
    targetHitMs: totalMs * targetNormTime,
  };
}

function buildDailyRounds(dateKey) {
  const rng = createDailyRng('blind-drop', dateKey);
  return Array.from({ length: 5 }, (_, i) => buildChallengeConfig(rng, i, 1, true));
}

export function mountBlindDrop({ shell, meta, mode, challenge = null, onSwitchMode, onBackHome, onShareFallback }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyRounds = buildDailyRounds(todayKey);
  const adaptive = createAdaptiveTracker(10, loadState().games[meta.id]?.elo || 1000, (newElo) => updateGameElo(meta.id, newElo));

  let roundIndex = 0;
  let selectedDropMode = 'auto';
  let dailyResults = [];
  let rafId = 0;
  let activeChallenge = challenge;
  let extraCleanup = null;

  const cleanup = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (extraCleanup) {
      extraCleanup();
      extraCleanup = null;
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
    updateHud();
    shell.subbar.innerHTML = '';

    const state = loadState();
    if (mode === 'classic' && roundIndex === 0 && !activeChallenge && state.games[meta.id].dailyCompletions[todayKey]) {
      showDailySummary(state.games[meta.id].dailyCompletions[todayKey]);
      return;
    }

    const roundSeed = activeChallenge ? activeChallenge.seed : `drop-${Date.now()}-${Math.random()}`;
    const cfg = activeChallenge
      ? buildChallengeConfig(createSeededRng(roundSeed), 0, 1, true)
      : (mode === 'classic' ? dailyRounds[roundIndex] : buildChallengeConfig(createEntropyRng(), roundIndex, adaptive.tier, false, selectedDropMode));

    const physDesc = cfg.physics === 'Gravity'
      ? 'Gravity Drop! Ball accelerates into the tunnel — tap at the target.'
      : (cfg.physics === 'Friction'
          ? 'Friction Slide! Ball slows down inside the tunnel — tap at the target.'
          : (cfg.physics === 'Pendulum'
              ? 'Pendulum Ease! Ball speeds up then glides — tap at the target.'
              : (cfg.physics === 'Rebound'
                  ? 'Wall Rebound! Ball bounces off the far right wall — tap when it returns to the gate!'
                  : 'Constant speed! Watch the ball enter the tunnel, then tap at the target.')));

    shell.setInstruction(activeChallenge
      ? `Friend Duel vs ${activeChallenge.sender}: beat ±${Math.round(activeChallenge.targetMetric)} ms!`
      : physDesc);

    if (mode === 'endless' && !activeChallenge) {
      shell.subbar.appendChild(el('div', { class: 'level-strip' }, DROP_MODES.map((dm) =>
        el('button', {
          type: 'button',
          class: `level-chip ${selectedDropMode === dm.id ? 'is-active' : ''}`,
          text: dm.label,
          onClick: () => {
            if (selectedDropMode !== dm.id) {
              selectedDropMode = dm.id;
              startRound();
            }
          },
        })
      )));
    }

    shell.subbar.appendChild(el('span', {
      class: 'pill pill-accent',
      text: `${cfg.physics} • ${Math.round(cfg.tunnelStart * 100)}% visible runway`,
    }));
    if (mode === 'endless') {
      shell.subbar.appendChild(el('span', { class: 'pill', text: `Tier ${adaptive.tier} • Elo ${adaptive.skill}` }));
    }

    let phase = 'ready'; // 'ready' | 'moving' | 'done' | 'aborted'
    let startPerf = 0;

    const track = el('div', { class: 'drop-track' });
    const tunnel = el('div', {
      class: 'drop-tunnel',
      style: `left:${(cfg.tunnelStart * 100).toFixed(1)}%; width:${((1 - cfg.tunnelStart) * 100).toFixed(1)}%;`,
    }, [el('span', { class: 'drop-tunnel-label', text: 'BLIND ZONE' })]);
    const targetGate = el('div', {
      class: 'drop-gate',
      style: `left:${(cfg.targetPos * 100).toFixed(1)}%;`,
    });
    const ball = el('div', { class: 'drop-ball', style: 'left:4%;' });
    track.append(tunnel, targetGate, ball);

    const actionBtn = el('button', {
      type: 'button',
      class: 'btn btn-primary btn-xl',
      text: 'Launch Ball',
    });

    shell.stage.innerHTML = '';
    shell.stage.append(track, actionBtn);

    const finishAttempt = (tapPerf) => {
      cleanup();
      phase = 'done';

      const calMs = getEffectiveCalibrationMs(loadState());
      const elapsedMs = Math.max(0, tapPerf - startPerf - calMs);
      const signedErrMs = elapsedMs - cfg.targetHitMs;
      const absErrMs = Math.abs(signedErrMs);
      const actualPos = Math.max(-0.02, Math.min(1.05, posAtProgress(elapsedMs / cfg.totalMs, cfg)));

      const rank = classifyRank(absErrMs, DROP_THRESHOLDS);
      if (mode === 'endless' && !activeChallenge) adaptive.record(rank);
      const prevPb = loadState().games[meta.id].personalBest;
      const isNewPb = prevPb === null || absErrMs < prevPb;

      recordRoundAttempt(meta.id, {
        isAccurate: rank.accurate,
        pbCandidate: absErrMs,
        higherIsBetter: false,
      });

      const fresh = loadState();
      const g = fresh.games[meta.id];

      if (mode === 'classic' && !activeChallenge) {
        dailyResults.push({
          label: `Round ${roundIndex + 1} (${cfg.physics})`,
          value: `${signedErrMs >= 0 ? '+' : '−'}${Math.round(absErrMs)} ms`,
          absErrMs,
          emoji: rank.emoji,
        });
      }

      const isDailyLast = mode === 'classic' && !activeChallenge && roundIndex === 4;
      if (isDailyLast) {
        const avgErr = dailyResults.reduce((s, r) => s + r.absErrMs, 0) / 5;
        recordDailyCompletion(meta.id, {
          emojis: dailyResults.map((r) => r.emoji),
          summary: `Avg ±${Math.round(avgErr)} ms`,
          avgError: Math.round(avgErr),
          rounds: dailyResults.map(({ label, value, emoji }) => ({ label, value, emoji })),
        }, todayKey);
      }

      updateHud();

      // Reveal visual track with transparent tunnel
      const revTrack = el('div', { class: 'drop-track', style: 'margin:0 auto;' }, [
        el('div', {
          class: 'drop-tunnel is-revealed',
          style: `left:${(cfg.tunnelStart * 100).toFixed(1)}%; width:${((1 - cfg.tunnelStart) * 100).toFixed(1)}%;`,
        }),
        el('div', { class: 'drop-gate', style: `left:${(cfg.targetPos * 100).toFixed(1)}%;` }),
        el('div', {
          class: 'drop-ball',
          style: `left:${Math.max(2, Math.min(98, actualPos * 100)).toFixed(1)}%; opacity:1;`,
        }),
      ]);

      const challengeUrl = createChallengeUrl(createChallengePayload({
        gameId: meta.id,
        seed: roundSeed,
        targetMetric: absErrMs,
        higherIsBetter: false,
        label: cfg.gravity ? 'Gravity Drop' : 'Linear Drop',
        sender: fresh.settings.playerName,
      }));

      const challengeResult = activeChallenge
        ? {
            won: absErrMs <= activeChallenge.targetMetric,
            text: absErrMs <= activeChallenge.targetMetric
              ? `You beat ${activeChallenge.sender}! (±${Math.round(absErrMs)} ms vs ±${Math.round(activeChallenge.targetMetric)} ms)`
              : `${activeChallenge.sender} wins (±${Math.round(absErrMs)} ms vs ±${Math.round(activeChallenge.targetMetric)} ms)`,
          }
        : null;
      activeChallenge = null;

      const shareText = mode === 'endless'
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            summary: `${signedErrMs >= 0 ? '+' : '−'}${Math.round(absErrMs)} ms`,
          })
        : null;

      shell.stage.innerHTML = '';
      shell.stage.appendChild(renderResultCard({
        rank,
        headline: `${signedErrMs >= 0 ? '+' : '−'}${Math.round(absErrMs)} ms (${signedErrMs < 0 ? 'early' : 'late'})`,
        subline: `Target hit at ${(cfg.targetHitMs / 1000).toFixed(2)} s • You tapped at ${(elapsedMs / 1000).toFixed(2)} s`,
        metrics: [
          { label: 'Target Time', value: `${(cfg.targetHitMs / 1000).toFixed(3)} s` },
          { label: 'Your Tap', value: `${(elapsedMs / 1000).toFixed(3)} s`, highlight: true },
          { label: 'Physics', value: cfg.physics },
        ],
        isNewPb,
        pbText: meta.formatPb(g.personalBest),
        runStreak: g.currentRunStreak,
        visualEl: revTrack,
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

    const launch = (now) => {
      phase = 'moving';
      startPerf = now;
      actionBtn.textContent = 'TAP AT TARGET!';

      const tick = (t) => {
        if (phase !== 'moving') return;
        const u = (t - startPerf) / cfg.totalMs;
        if (u > 1.45) {
          finishAttempt(t);
          return;
        }
        const pos = posAtProgress(u, cfg);
        ball.style.left = `${(pos * 100).toFixed(2)}%`;
        ball.style.opacity = pos >= cfg.tunnelStart ? '0' : '1';
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    };

    const onVisChange = () => {
      if (document.visibilityState === 'hidden' && phase === 'moving') {
        cleanup();
        phase = 'aborted';
        startRound();
      }
    };
    const onKeyDown = (e) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'Enter') {
        if (phase === 'ready') {
          e.preventDefault();
          launch(performance.now());
        } else if (phase === 'moving') {
          e.preventDefault();
          finishAttempt(performance.now());
        }
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('keydown', onKeyDown);
    extraCleanup = () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('keydown', onKeyDown);
    };

    actionBtn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      if (phase === 'ready') launch(performance.now());
      else if (phase === 'moving') finishAttempt(performance.now());
    });
  };

  startRound();
  return cleanup;
}
