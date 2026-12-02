import {
  RANKS,
  classifyRank,
  el,
  renderResultCard,
  renderDailySummaryCard,
  createSignedSparklineSvg,
  prefersReducedMotion,
  createAdaptiveTracker,
} from '../engine.js';
import { createDailyRng, createSeededRng, createEntropyRng, getDayNumber, getIstDateKey } from '../random.js';
import {
  loadState,
  updateState,
  updateGameElo,
  recordRoundAttempt,
  recordDailyCompletion,
  recordTimeBiasSample,
  computeTimeBiasSummary,
  getEffectiveCalibrationMs,
  getActiveStreakCount,
} from '../storage.js';
import { buildGameShareText } from '../share.js';
import { createChallengePayload, createChallengeUrl } from '../challenge.js';

const TIME_THRESHOLDS = [50, 150, 400, 1000];

const LEVELS = [
  { id: 1, name: 'L1 Blank', desc: 'Pure blank screen — trust your internal clock.' },
  { id: 2, name: 'L2 Decoys', desc: 'Visual distractions try to throw off your count.' },
  { id: 3, name: 'L3 Fake Clock', desc: 'Live clock runs 15–35% faster or slower than reality.' },
  { id: 4, name: 'L4 Interrupt', desc: 'A sudden pause freezes time midway — hold your count!' },
  { id: 5, name: 'L5 Echo Memory', desc: 'Target vanishes from memory — hold both the target & time!' },
  { id: 6, name: 'L6 Chaos Combo', desc: 'Lying clock + floating decoys + sudden interrupt at once.' },
];

const RANGE_PRESETS = [
  { id: 'auto', label: 'Any Range' },
  { id: 'short', label: 'Short 1–5s', min: 1.4, max: 5.0 },
  { id: 'mid', label: 'Mid 5–12s', min: 5.0, max: 12.0 },
  { id: 'long', label: 'Long 12–25s', min: 12.0, max: 25.0 },
];

function generateDailyRounds(dateKey) {
  const rng = createDailyRng('feel-the-time', dateKey);
  return [
    { targetSec: Math.round(rng.range(3.2, 6.0) * 20) / 20, level: 1 },
    { targetSec: Math.round(rng.range(6.8, 10.5) * 20) / 20, level: 1 },
    { targetSec: Math.round(rng.range(5.2, 11.0) * 20) / 20, level: 2 },
    { targetSec: Math.round(rng.range(6.0, 12.5) * 20) / 20, level: 3 },
    { targetSec: Math.round(rng.range(8.0, 15.5) * 20) / 20, level: 4 },
  ];
}

function generateEndlessTarget(roundNum, tier = 1, presetId = 'auto') {
  const rng = createEntropyRng();
  const preset = RANGE_PRESETS.find((p) => p.id === presetId);
  const min = preset && preset.min ? preset.min : (tier >= 6 ? 1.6 : (tier >= 3 ? 2.4 : 3.5));
  const max = preset && preset.max ? preset.max : Math.min(26, 9 + tier * 2.0 + roundNum * 0.4);
  const raw = rng.range(min, max);
  return tier >= 3 ? Math.round(raw * 20) / 20 : Math.round(raw * 10) / 10;
}

function formatSec(ms) {
  return `${(ms / 1000).toFixed(3)} s`;
}

export function mountFeelTheTime({ shell, meta, mode, challenge = null, onSwitchMode, onBackHome, onShareFallback, onOpenCalibration }) {
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const dailyRounds = generateDailyRounds(todayKey);
  let state = loadState();
  const adaptive = createAdaptiveTracker(10, state.games[meta.id]?.elo || 1000, (newElo) => updateGameElo(meta.id, newElo));
  let selectedLevel = Math.min(state.games[meta.id].unlockedLevel || 1, 6);
  let selectedRange = 'auto';
  let manualLevelPinned = false;
  let roundIndex = 0;
  let dailyResults = [];
  let cleanupFns = [];
  let activeChallenge = challenge;

  const cleanup = () => {
    for (const fn of cleanupFns) fn();
    cleanupFns = [];
  };

  const renderBiasBlock = (s) => {
    const summary = computeTimeBiasSummary(s.feelTheTimeBias);
    const pctValues = s.feelTheTimeBias.slice(-24).map((x) => x.biasPct);
    const spark = createSignedSparklineSvg(pctValues);
    return el('div', { class: 'bias-block', style: 'width:100%; text-align:left;' }, [
      el('div', { style: 'display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;' }, [
        el('strong', { style: 'font-size:0.86rem;', text: summary.shortLabel }),
        el('span', { class: 'setting-desc', text: `${summary.count} logged` }),
      ]),
      spark,
      el('div', { class: 'timeline-legend', style: 'margin-top:4px;' }, [
        el('span', { text: 'Above line: running slow (+)' }),
        el('span', { text: 'Below line: running fast (−)' }),
      ]),
    ]);
  };

  const renderSubbar = () => {
    shell.subbar.innerHTML = '';
    state = loadState();
    const unlocked = state.games[meta.id].unlockedLevel || 1;
    const calMs = getEffectiveCalibrationMs(state);

    if (mode === 'endless') {
      const chips = LEVELS.map((lvl) => {
        const locked = lvl.id > unlocked;
        return el('button', {
          type: 'button',
          class: `level-chip ${selectedLevel === lvl.id ? 'is-active' : ''}`,
          disabled: locked,
          title: locked ? 'Achieve Swiss Watch (≤150 ms) on previous level to unlock' : lvl.desc,
          text: locked ? `🔒 ${lvl.name}` : lvl.name,
          onClick: () => {
            if (!locked && selectedLevel !== lvl.id) {
              selectedLevel = lvl.id;
              manualLevelPinned = true;
              startRound();
            }
          },
        });
      });
      shell.subbar.appendChild(el('div', { class: 'level-strip' }, chips));
      const rangeRow = el('div', { class: 'level-strip' }, RANGE_PRESETS.map((rp) =>
        el('button', {
          type: 'button',
          class: `level-chip ${selectedRange === rp.id ? 'is-active' : ''}`,
          text: rp.label,
          onClick: () => {
            if (selectedRange !== rp.id) {
              selectedRange = rp.id;
              startRound();
            }
          },
        })
      ));
      shell.subbar.appendChild(rangeRow);
      shell.subbar.appendChild(el('span', {
        class: 'pill pill-accent',
        text: `Tier ${adaptive.tier} • Elo ${adaptive.skill}`,
      }));
    } else {
      const roundLvl = dailyRounds[Math.min(roundIndex, 4)].level;
      shell.subbar.appendChild(el('span', {
        class: 'pill',
        text: `Classic #${dayNumber} IST • ${LEVELS[roundLvl - 1].name}`,
      }));
    }

    const calBtn = el('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      text: calMs > 0 ? `Calibrated (−${Math.round(calMs)} ms)` : 'Calibrate latency',
      onClick: onOpenCalibration,
    });
    shell.subbar.appendChild(calBtn);
  };

  const updateHud = () => {
    state = loadState();
    const g = state.games[meta.id];
    const roundText = mode === 'classic'
      ? `Round ${Math.min(roundIndex + 1, 5)} / 5`
      : `Round ${roundIndex + 1} • T${adaptive.tier} L${selectedLevel}`;
    shell.setHud({
      roundText,
      pbText: meta.formatPb(g.personalBest),
      streakText: String(g.currentRunStreak || 0),
    });
  };

  const showDailySummary = (existingRecord = null) => {
    cleanup();
    state = loadState();
    const g = state.games[meta.id];
    const rec = existingRecord || g.dailyCompletions[todayKey];
    const bias = computeTimeBiasSummary(state.feelTheTimeBias);
    const shareText = buildGameShareText({
      gameName: meta.name,
      mode: 'classic',
      emojis: rec.emojis,
      biasNote: bias.count > 0 ? bias.shortLabel : rec.summary,
      dayNumber,
    });

    shell.stage.innerHTML = '';
    shell.stage.appendChild(renderDailySummaryCard({
      meta,
      dayNumber,
      emojis: rec.emojis,
      summaryStat: rec.summary,
      roundRows: rec.rounds || [],
      extraNote: bias.label,
      extraEl: renderBiasBlock(state),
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

    state = loadState();
    if (mode === 'classic' && roundIndex === 0 && !activeChallenge && state.games[meta.id].dailyCompletions[todayKey]) {
      showDailySummary(state.games[meta.id].dailyCompletions[todayKey]);
      return;
    }

    const classicCfg = dailyRounds[Math.min(roundIndex, 4)];
    const activeLevel = activeChallenge ? 1 : (mode === 'classic' ? classicCfg.level : selectedLevel);
    const challengeSeed = activeChallenge ? activeChallenge.seed : `ftt-${Date.now()}-${Math.random()}`;
    const targetSec = activeChallenge
      ? Math.round(createSeededRng(challengeSeed).range(3.5, 16.5) * 20) / 20
      : (mode === 'classic' ? classicCfg.targetSec : generateEndlessTarget(roundIndex + 1, adaptive.tier, selectedRange));
    const targetMs = Math.round(targetSec * 1000);
    const levelInfo = LEVELS[activeLevel - 1];
    shell.setInstruction(activeChallenge
      ? `Friend Duel vs ${activeChallenge.sender}: beat ±${Math.round(activeChallenge.targetMetric)} ms!`
      : `${levelInfo.name}: ${levelInfo.desc}`);

    let phase = 'ready'; // 'ready' | 'running' | 'paused' | 'done'
    let startPerf = 0;
    let totalPausedMs = 0;
    let pauseStartedPerf = 0;
    let rafId = 0;
    let interruptTimer = 0;
    let resumeTimer = 0;
    let echoHideTimer = 0;
    let interruptUsed = false;
    const fakeDelta = adaptive.tier >= 7 ? 0.35 : (adaptive.tier >= 4 ? 0.25 : 0.15);
    const fakeRate = (activeLevel === 3 || activeLevel === 6) ? (createEntropyRng().next() < 0.5 ? 1 - fakeDelta : 1 + fakeDelta) : 1;

    const arena = el('div', { class: 'time-blank-arena' });
    const targetLabel = el('div', { class: 'time-target-label', text: activeLevel === 5 ? 'Memorize Target (vanishes fast!)' : 'Target Duration' });
    const targetDisplay = el('div', { class: 'time-target-big', text: `${targetSec.toFixed(2)} s` });
    if (activeLevel === 5) {
      echoHideTimer = setTimeout(() => {
        if (phase === 'ready') targetDisplay.textContent = '??.?? s';
      }, 1300);
    }
    const actionBtn = el('button', {
      type: 'button',
      class: 'btn btn-primary btn-xl',
      text: 'Start Timer',
    });
    const statusHint = el('div', {
      class: 'setting-desc',
      text: 'Tap Start, count in your head, then tap Stop.',
    });

    arena.append(targetLabel, targetDisplay, actionBtn, statusHint);
    shell.stage.innerHTML = '';
    shell.stage.appendChild(arena);

    const clearTimers = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (interruptTimer) clearTimeout(interruptTimer);
      if (resumeTimer) clearTimeout(resumeTimer);
      if (echoHideTimer) clearTimeout(echoHideTimer);
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('keydown', onKeyDown);
      rafId = 0;
      interruptTimer = 0;
      resumeTimer = 0;
      echoHideTimer = 0;
    };

    const onVisChange = () => {
      if (document.visibilityState === 'hidden' && (phase === 'running' || phase === 'paused')) {
        clearTimers();
        phase = 'aborted';
        shell.stage.innerHTML = '';
        shell.stage.appendChild(el('div', { class: 'result-card anim-pop' }, [
          el('h2', { class: 'result-headline', text: 'Timer Paused' }),
          el('p', { class: 'result-subline', text: 'You switched away from the tab mid-count, so this round was cleanly reset.' }),
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-lg',
            text: 'Restart Round',
            onClick: startRound,
          }),
        ]));
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    cleanupFns.push(clearTimers);

    const finishAttempt = (stopPerf) => {
      clearTimers();
      phase = 'done';
      const rawElapsed = Math.max(0, stopPerf - startPerf - totalPausedMs);
      const calMs = getEffectiveCalibrationMs(loadState());
      const measuredMs = Math.max(0, rawElapsed - calMs);
      const signedErrorMs = measuredMs - targetMs;
      const absErrorMs = Math.abs(signedErrorMs);
      const biasPct = (signedErrorMs / targetMs) * 100;

      const rank = classifyRank(absErrorMs, TIME_THRESHOLDS);
      const prevPb = loadState().games[meta.id].personalBest;
      const isNewPb = prevPb === null || absErrorMs < prevPb;

      recordRoundAttempt(meta.id, {
        isAccurate: rank.accurate,
        pbCandidate: absErrorMs,
        higherIsBetter: false,
      });
      recordTimeBiasSample({
        targetMs,
        actualMs: measuredMs,
        errorMs: signedErrorMs,
        biasPct,
        level: activeLevel,
      });

      // Level unlock & adaptive escalation check
      let unlockedNotice = '';
      if (mode === 'endless') {
        const prevTier = adaptive.tier;
        const nextTier = adaptive.record(rank);
        if (rank.index <= RANKS.SWISS.index) {
          const curUnlocked = loadState().games[meta.id].unlockedLevel || 1;
          if (activeLevel >= curUnlocked && curUnlocked < 6) {
            const nextLvl = curUnlocked + 1;
            updateState((s) => {
              s.games[meta.id].unlockedLevel = nextLvl;
            });
            if (!manualLevelPinned) selectedLevel = nextLvl;
            unlockedNotice = `Unlocked ${LEVELS[nextLvl - 1].name}!`;
          }
        }
        if (!unlockedNotice && nextTier > prevTier) {
          unlockedNotice = `Difficulty stepped up to Tier ${nextTier}!`;
        }
      }

      const freshState = loadState();
      const g = freshState.games[meta.id];
      const biasSummary = computeTimeBiasSummary(freshState.feelTheTimeBias);

      // Visual timeline comparison (0 to 1.5 * targetMs)
      const scaleMax = Math.max(targetMs * 1.45, measuredMs * 1.1);
      const pct = (v) => Math.max(2, Math.min(98, (v / scaleMax) * 100));
      const visual = el('div', { class: 'timeline-compare' }, [
        el('div', { class: 'timeline-track' }, [
          prevPb !== null ? el('div', {
            class: 'timeline-marker is-ghost',
            style: `left:${pct(targetMs + prevPb)}%`,
            title: `Ghost PB (+${Math.round(prevPb)} ms)`,
          }) : null,
          el('div', { class: 'timeline-marker is-target', style: `left:${pct(targetMs)}%` }),
          el('div', { class: 'timeline-marker is-user', style: `left:${pct(measuredMs)}%` }),
        ]),
        el('div', { class: 'timeline-legend' }, [
          el('span', { style: 'display:inline-flex;align-items:center;gap:6px;' }, [
            el('span', { style: 'width:9px;height:9px;border-radius:50%;background:var(--rank-swiss);display:inline-block;' }),
            el('span', { text: `Target: ${formatSec(targetMs)}` }),
          ]),
          el('span', { style: 'display:inline-flex;align-items:center;gap:6px;' }, [
            el('span', { style: 'width:9px;height:9px;border-radius:50%;background:var(--accent);display:inline-block;' }),
            el('span', { text: `You: ${formatSec(measuredMs)}` }),
          ]),
        ]),
      ]);

      const dirLabel = Math.abs(signedErrorMs) < 1
        ? 'Exact!'
        : `${signedErrorMs > 0 ? '+' : '−'}${Math.round(absErrorMs)} ms (${signedErrorMs < 0 ? 'early / fast' : 'late / slow'})`;

      let feedbackMsg = biasSummary.label;
      if (unlockedNotice) {
        feedbackMsg = `${unlockedNotice} ${biasSummary.label}`;
      } else if (activeLevel === 3) {
        const pctFake = Math.round(fakeDelta * 100);
        feedbackMsg = `Decoy clock ran ${fakeRate < 1 ? `${pctFake}% slower` : `${pctFake}% faster`}. ${biasSummary.label}`;
      } else if (activeLevel === 4 && interruptUsed) {
        feedbackMsg = `Pause excluded (${(totalPausedMs / 1000).toFixed(2)} s). ${biasSummary.label}`;
      }

      if (mode === 'classic' && !activeChallenge) {
        dailyResults.push({
          label: `Round ${roundIndex + 1} (${targetSec.toFixed(2)}s)`,
          value: `${signedErrorMs > 0 ? '+' : '−'}${Math.round(absErrorMs)} ms`,
          absErrorMs,
          emoji: rank.emoji,
        });
      }

      const isDailyLast = mode === 'classic' && !activeChallenge && roundIndex === 4;
      if (isDailyLast) {
        const avgErr = dailyResults.reduce((sum, r) => sum + r.absErrorMs, 0) / dailyResults.length;
        const summary = `Avg ±${Math.round(avgErr)} ms`;
        const emojis = dailyResults.map((r) => r.emoji);
        recordDailyCompletion(meta.id, {
          emojis,
          summary,
          avgError: Math.round(avgErr),
          rounds: dailyResults.map(({ label, value, emoji }) => ({ label, value, emoji })),
        }, todayKey);
      }

      updateHud();

      const shareText = mode === 'endless'
        ? buildGameShareText({
            gameName: meta.name,
            mode: 'endless',
            emojis: [rank.emoji],
            summary: `${dirLabel} on ${targetSec.toFixed(2)}s (L${activeLevel})`,
            biasNote: biasSummary.shortLabel,
          })
        : null;

      const challengeUrl = activeLevel === 1
        ? createChallengeUrl(createChallengePayload({
            gameId: meta.id,
            seed: challengeSeed,
            targetMetric: absErrorMs,
            higherIsBetter: false,
            label: `${targetSec.toFixed(2)}s`,
            sender: freshState.settings.playerName,
          }))
        : null;

      const challengeResult = activeChallenge
        ? {
            won: absErrorMs <= activeChallenge.targetMetric,
            text: absErrorMs <= activeChallenge.targetMetric
              ? `You beat ${activeChallenge.sender}! (±${Math.round(absErrorMs)} ms vs ±${Math.round(activeChallenge.targetMetric)} ms)`
              : `${activeChallenge.sender} wins this duel (±${Math.round(absErrorMs)} ms vs ±${Math.round(activeChallenge.targetMetric)} ms)`,
          }
        : null;
      activeChallenge = null;

      shell.stage.innerHTML = '';
      shell.stage.appendChild(renderResultCard({
        rank,
        headline: dirLabel,
        subline: `Target ${targetSec.toFixed(2)} s • Your tap ${formatSec(measuredMs)}`,
        metrics: [
          { label: 'Target', value: `${targetSec.toFixed(2)} s` },
          { label: 'Measured', value: formatSec(measuredMs), highlight: true },
          { label: 'Signed Bias', value: `${biasPct >= 0 ? '+' : ''}${biasPct.toFixed(1)}%` },
        ],
        isNewPb,
        pbText: meta.formatPb(g.personalBest),
        runStreak: g.currentRunStreak,
        feedback: feedbackMsg,
        visualEl: visual,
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

    const startRunning = (now) => {
      phase = 'running';
      startPerf = now;
      arena.innerHTML = '';

      const reduced = prefersReducedMotion();

      if (activeLevel === 1 || activeLevel === 5) {
        arena.append(
          el('div', { class: 'time-pulse-dot', 'aria-hidden': 'true' }),
          el('div', { class: 'setting-desc', text: activeLevel === 5 ? 'Count from your remembered target…' : `Count ${targetSec.toFixed(2)} s in silence…` })
        );
      } else if (activeLevel === 2) {
        const decoys = el('div', { class: 'distraction-layer' });
        if (!reduced) {
          for (let i = 0; i < 4; i++) {
            const size = 44 + i * 26;
            decoys.appendChild(el('div', {
              class: 'distraction-shape',
              style: `width:${size}px;height:${size}px;left:${12 + i * 20}%;top:${15 + (i % 2) * 45}%;animation-delay:${i * 0.4}s;`,
            }));
          }
        }
        const decoyCounter = el('div', { class: 'time-fake-clock', text: '??.??' });
        const decoyBar = el('div', { class: 'distraction-bar-track' }, [
          el('div', { class: 'distraction-bar-fill' }),
        ]);
        arena.append(decoys, decoyCounter, decoyBar);

        const tickDistraction = () => {
          if (phase !== 'running') return;
          const jitter = (Math.sin(performance.now() / 240) + 1) * 9.5;
          decoyCounter.textContent = jitter.toFixed(2);
          rafId = requestAnimationFrame(tickDistraction);
        };
        rafId = requestAnimationFrame(tickDistraction);
      } else if (activeLevel === 3) {
        const fakeClock = el('div', { class: 'time-fake-clock', text: '0.00 s' });
        arena.append(
          el('div', { class: 'time-target-label', text: `Target: ${targetSec.toFixed(2)} s` }),
          fakeClock,
          el('div', { class: 'setting-desc', text: 'Careful — this clock may be lying to you.' })
        );
        const tickFake = (t) => {
          if (phase !== 'running') return;
          const fakeSec = ((t - startPerf) * fakeRate) / 1000;
          fakeClock.textContent = `${fakeSec.toFixed(2)} s`;
          rafId = requestAnimationFrame(tickFake);
        };
        rafId = requestAnimationFrame(tickFake);
      } else if (activeLevel === 4 || activeLevel === 6) {
        if (activeLevel === 6) {
          const decoys = el('div', { class: 'distraction-layer' });
          if (!reduced) {
            for (let i = 0; i < 4; i++) {
              const size = 40 + i * 22;
              decoys.appendChild(el('div', {
                class: 'distraction-shape',
                style: `width:${size}px;height:${size}px;left:${10 + i * 22}%;top:${14 + (i % 2) * 46}%;animation-delay:${i * 0.35}s;`,
              }));
            }
          }
          const fakeClock = el('div', { class: 'time-fake-clock', text: '0.00 s' });
          arena.append(
            decoys,
            el('div', { class: 'time-target-label', text: `Chaos Target: ${targetSec.toFixed(2)} s` }),
            fakeClock,
            el('div', { class: 'setting-desc', text: 'Lying clock + decoys + watch for freeze!' })
          );
          const tickChaos = (t) => {
            if (phase === 'running') {
              const fakeSec = ((t - startPerf - totalPausedMs) * fakeRate) / 1000;
              fakeClock.textContent = `${fakeSec.toFixed(2)} s`;
            }
            if (phase === 'running' || phase === 'paused') {
              rafId = requestAnimationFrame(tickChaos);
            }
          };
          rafId = requestAnimationFrame(tickChaos);
        } else {
          arena.append(
            el('div', { class: 'time-target-label', text: `Target: ${targetSec.toFixed(2)} s` }),
            el('div', { class: 'time-pulse-dot', 'aria-hidden': 'true' }),
            el('div', { class: 'setting-desc', text: 'Hold steady — watch for a sudden pause.' })
          );
        }
        const triggerAt = targetMs * (0.3 + Math.random() * 0.35);
        const pauseLen = 1200 + Math.random() * 1000;
        interruptTimer = setTimeout(() => {
          if (phase !== 'running') return;
          phase = 'paused';
          interruptUsed = true;
          pauseStartedPerf = performance.now();
          const overlay = el('div', { class: 'interrupt-overlay' }, [
            el('div', { class: 'time-target-label', text: 'Signal Interrupted' }),
            el('div', { class: 'result-headline', text: 'HOLD YOUR COUNT!' }),
            el('div', { class: 'setting-desc', text: 'Timer frozen briefly… wait to resume.' }),
          ]);
          arena.appendChild(overlay);
          resumeTimer = setTimeout(() => {
            if (phase !== 'paused') return;
            totalPausedMs += performance.now() - pauseStartedPerf;
            phase = 'running';
            overlay.remove();
          }, pauseLen);
        }, triggerAt);
      }

      const stopBtn = el('button', {
        type: 'button',
        class: 'btn btn-primary btn-xl',
        text: 'Stop Timer',
      });
      stopBtn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        if (phase === 'running') {
          finishAttempt(performance.now());
        }
      });
      arena.appendChild(stopBtn);
    };

    const onKeyDown = (e) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'Enter') {
        if (phase === 'ready') {
          e.preventDefault();
          startRunning(performance.now());
        } else if (phase === 'running') {
          e.preventDefault();
          finishAttempt(performance.now());
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);

    actionBtn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      if (phase === 'ready') {
        startRunning(performance.now());
      }
    });
  };

  startRound();
  return cleanup;
}
