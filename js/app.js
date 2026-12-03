import {
  GAMES_META,
  BONUS_GAMES_META,
  ALL_GAMES_META,
  getGameMeta,
  getLeague,
  el,
  createGameShell,
  createSignedSparklineSvg,
  createGutRadarSvg,
} from './engine.js';
import {
  loadState,
  updateState,
  resetAllData,
  getDailyProgress,
  getActiveStreakCount,
  computeTimeBiasSummary,
  getEffectiveCalibrationMs,
  computeGutProfile,
} from './storage.js';
import { getIstDateKey, getDayNumber, getIstResetCountdown, createEntropyRng } from './random.js';
import { buildDailyOverviewShareText, copyShareText } from './share.js';
import { openCalibrationModal } from './calibration.js';
import { parseChallengeHash, clearChallengeHash, validatePlayerName } from './challenge.js';
import { openInviteModal, openNamePromptModal } from './invite.js';
import { showToast } from './toast.js';
import { mountGutSprint } from './sprint.js';
import { mountFeelTheTime } from './games/feel-the-time.js';
import { mountBeatKeeper } from './games/beat-keeper.js';
import { mountQuickCount } from './games/quick-count.js';
import { mountSplitIt } from './games/split-it.js';
import { mountHoldTheHue } from './games/hold-the-hue.js';
import { mountBlindDrop } from './games/blind-drop.js';
import { mountBalancePoint } from './games/balance-point.js';
import { mountWhichIsBigger } from './games/which-is-bigger.js';

const GAME_MOUNTS = {
  'feel-the-time': mountFeelTheTime,
  'beat-keeper': mountBeatKeeper,
  'quick-count': mountQuickCount,
  'split-it': mountSplitIt,
  'hold-the-hue': mountHoldTheHue,
  'blind-drop': mountBlindDrop,
  'balance-point': mountBalancePoint,
  'which-is-bigger': mountWhichIsBigger,
};

const appEl = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');

let activeCleanup = null;
let countdownInterval = null;
let currentRoute = { view: 'home', gameId: null, mode: 'classic' };
let savedHomeScrollY = 0;
let hasHomeHistory = false;

function resolveTheme(state) {
  if (state.settings.theme === 'light' || state.settings.theme === 'dark') {
    return state.settings.theme;
  }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  updateState((s) => {
    s.settings.theme = next;
  });
  applyTheme(next);
  showToast(`Switched to ${next} theme`, { tone: 'info', durationMs: 1600 });
  if (currentRoute.view === 'home') {
    renderHome();
  }
}

function openShareFallbackModal(text) {
  modalRoot.innerHTML = '';
  const ta = el('textarea', { class: 'share-fallback-ta', readonly: true }, [text]);
  ta.value = text;

  const close = () => { modalRoot.innerHTML = ''; };
  const backdrop = el('div', {
    class: 'modal-backdrop',
    onClick: (e) => { if (e.target === backdrop) close(); },
  }, [
    el('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Share Result' }, [
      el('div', { class: 'modal-header' }, [
        el('h2', { class: 'modal-title', text: 'Copy Your Score' }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Close', onClick: close }),
      ]),
      el('p', { class: 'setting-desc', style: 'margin-bottom:10px;', text: 'Clipboard access was blocked. Select and copy your score below:' }),
      ta,
      el('div', { style: 'margin-top:12px; display:flex; justify-content:flex-end;' }, [
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-md',
          text: 'Select Text',
          onClick: () => { ta.focus(); ta.select(); },
        }),
      ]),
    ]),
  ]);
  modalRoot.appendChild(backdrop);
  ta.focus();
  ta.select();
}

function openSettingsModal() {
  modalRoot.innerHTML = '';
  const state = loadState();
  let confirmReset = false;

  const close = () => { modalRoot.innerHTML = ''; };

  const nameInput = el('input', {
    type: 'text',
    class: 'name-input',
    maxlength: '18',
    placeholder: 'e.g. Srikar',
    value: state.settings.playerName || '',
    'aria-label': 'Your display name for friend challenges',
  });
  nameInput.addEventListener('change', () => {
    const check = validatePlayerName(nameInput.value);
    if (check.valid) {
      nameInput.value = check.cleaned;
      updateState((s) => { s.settings.playerName = check.cleaned; });
      showToast(`Saved name: ${check.cleaned}`, { tone: 'success', durationMs: 1600 });
    } else if (!nameInput.value.trim()) {
      updateState((s) => { s.settings.playerName = ''; });
    } else {
      showToast(check.error, { tone: 'warn', durationMs: 2600 });
    }
  });

  const soundToggle = el('input', {
    type: 'checkbox',
    checked: state.settings.sound ? 'checked' : null,
  });
  soundToggle.addEventListener('change', () => {
    updateState((s) => { s.settings.sound = soundToggle.checked; });
  });

  const visualToggle = el('input', {
    type: 'checkbox',
    checked: state.settings.visualFlash ? 'checked' : null,
  });
  visualToggle.addEventListener('change', () => {
    updateState((s) => { s.settings.visualFlash = visualToggle.checked; });
  });

  const calToggle = el('input', {
    type: 'checkbox',
    checked: state.settings.useCalibration ? 'checked' : null,
  });
  calToggle.addEventListener('change', () => {
    updateState((s) => { s.settings.useCalibration = calToggle.checked; });
    if (currentRoute.view === 'home') renderHome();
  });

  const resetBtn = el('button', {
    type: 'button',
    class: 'btn btn-secondary btn-sm',
    text: 'Reset Progress',
  });
  resetBtn.addEventListener('click', () => {
    if (!confirmReset) {
      confirmReset = true;
      resetBtn.textContent = 'Tap again to confirm';
      return;
    }
    resetAllData();
    close();
    showToast('All local progress cleared', { tone: 'warn' });
    if (currentRoute.view === 'home') renderHome();
    else openGame(currentRoute.gameId, currentRoute.mode);
  });

  const backdrop = el('div', {
    class: 'modal-backdrop',
    onClick: (e) => { if (e.target === backdrop) close(); },
  }, [
    el('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' }, [
      el('div', { class: 'modal-header' }, [
        el('h2', { class: 'modal-title', text: 'Arcade Settings' }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Close', onClick: close }),
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', {}, [
          el('div', { class: 'setting-title', text: 'Challenger name' }),
          el('div', { class: 'setting-desc', text: 'Shown when you send a friend duel link.' }),
        ]),
        nameInput,
      ]),
      el('label', { class: 'setting-row', style: 'cursor:pointer;' }, [
        el('div', {}, [
          el('div', { class: 'setting-title', text: 'Metronome audio' }),
          el('div', { class: 'setting-desc', text: 'Web Audio cues in Beat Keeper.' }),
        ]),
        soundToggle,
      ]),
      el('label', { class: 'setting-row', style: 'cursor:pointer;' }, [
        el('div', {}, [
          el('div', { class: 'setting-title', text: 'Visual-Flash mode' }),
          el('div', { class: 'setting-desc', text: 'Mute Beat Keeper clicks and flash the screen instead.' }),
        ]),
        visualToggle,
      ]),
      el('label', { class: 'setting-row', style: 'cursor:pointer;' }, [
        el('div', {}, [
          el('div', { class: 'setting-title', text: 'Latency compensation' }),
          el('div', {
            class: 'setting-desc',
            text: state.calibration.medianMs !== null
              ? `Subtract ${Math.round(state.calibration.medianMs)} ms calibrated offset.`
              : 'Run calibration first to measure your input offset.',
          }),
        ]),
        calToggle,
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', {}, [
          el('div', { class: 'setting-title', text: 'Input Calibration' }),
          el('div', { class: 'setting-desc', text: 'Measure 10-tap median device latency.' }),
        ]),
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: 'Calibrate',
          onClick: () => {
            openCalibrationModal({
              modalRoot,
              onUpdated: () => {
                if (currentRoute.view === 'home') renderHome();
              },
            });
          },
        }),
      ]),
      el('div', { class: 'setting-row' }, [
        el('div', {}, [
          el('div', { class: 'setting-title', text: 'Clear local data' }),
          el('div', { class: 'setting-desc', text: 'Erase streaks, personal bests, and bias history.' }),
        ]),
        resetBtn,
      ]),
    ]),
  ]);

  modalRoot.appendChild(backdrop);
}

function openHowToPlayModal(meta) {
  if (!meta) return;
  modalRoot.innerHTML = '';
  const close = () => { modalRoot.innerHTML = ''; };
  const guide = meta.howToPlay || { steps: [meta.instruction], escalation: '', ranksNote: '' };

  const backdrop = el('div', {
    class: 'modal-backdrop',
    onClick: (e) => { if (e.target === backdrop) close(); },
  }, [
    el('div', { class: `modal-card accent-${meta.colorToken}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': `How to play ${meta.name}` }, [
      el('div', { class: 'modal-header' }, [
        el('div', { style: 'display:flex;align-items:center;gap:10px;' }, [
          el('div', { class: 'game-heading-icon', style: 'width:38px;height:38px;', html: meta.iconSvg }),
          el('h2', { class: 'modal-title', text: `How to Play — ${meta.name}` }),
        ]),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Close', onClick: close }),
      ]),
      el('ol', { class: 'howto-list' }, guide.steps.map((step) => el('li', { text: step }))),
      Array.isArray(guide.cases) && guide.cases.length
        ? el('div', { class: 'howto-box', style: 'margin-bottom:10px;' }, [
            el('div', { class: 'metric-label', style: 'margin-bottom:6px;', text: `Cases & Levels (${guide.cases.length})` }),
            el('div', { class: 'cases-list' }, guide.cases.map((c) =>
              el('div', { class: 'case-item' }, [
                el('strong', { class: 'case-name', text: c.name }),
                el('span', { class: 'case-detail', text: c.detail }),
              ])
            )),
          ])
        : null,
      guide.escalation
        ? el('div', { class: 'howto-box' }, [
            el('div', { class: 'metric-label', text: 'Classic vs Endless Config' }),
            el('div', { class: 'setting-desc', style: 'margin-top:4px;color:var(--text);', text: guide.escalation }),
          ])
        : null,
      guide.ranksNote
        ? el('div', { class: 'howto-box', style: 'margin-top:10px;' }, [
            el('div', { class: 'metric-label', text: 'Rank Thresholds' }),
            el('div', { class: 'mono', style: 'font-size:0.82rem;margin-top:4px;', text: guide.ranksNote }),
          ])
        : null,
      el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;' }, [
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-md',
          text: 'Play Classic',
          onClick: () => { close(); openGame(meta.id, 'classic'); },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-md',
          text: 'Play Endless',
          onClick: () => { close(); openGame(meta.id, 'endless'); },
        }),
      ]),
    ]),
  ]);

  modalRoot.appendChild(backdrop);
}

function clearCountdown() {
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
}

function renderHome() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  clearCountdown();
  currentRoute = { view: 'home', gameId: null, mode: 'classic' };

  const state = loadState();
  const todayKey = getIstDateKey();
  const dayNumber = getDayNumber();
  const daily = getDailyProgress(state, todayKey);
  const overallStreak = getActiveStreakCount(state.overall, todayKey);
  const theme = resolveTheme(state);
  applyTheme(theme);

  const logoSvg = `<svg width="24" height="24" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <circle cx="16" cy="16" r="11" stroke="currentColor" stroke-width="3"/>
    <path d="M16 9v7l5 3" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

  const themeIcon = theme === 'dark'
    ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`
    : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

  const settingsIcon = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

  const topbar = el('header', { class: 'topbar' }, [
    el('button', { type: 'button', class: 'brand', onClick: renderHome }, [
      el('div', { class: 'brand-mark', html: logoSvg }),
      el('div', { class: 'brand-text' }, [
        el('span', { class: 'brand-name', text: 'GUT CHECK' }),
        el('span', { class: 'brand-tag', text: 'Mini Arcade' }),
      ]),
    ]),
    el('div', { class: 'topbar-actions' }, [
      el('div', { class: 'streak-chip', title: 'Classic IST daily streak' }, [
        el('span', { text: 'Streak:' }),
        el('span', { class: 'mono', text: `${overallStreak}d` }),
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn-secondary btn-sm',
        text: getEffectiveCalibrationMs(state) > 0
          ? `Cal: −${Math.round(getEffectiveCalibrationMs(state))}ms`
          : 'Calibrate',
        onClick: () => openCalibrationModal({ modalRoot, onUpdated: renderHome }),
      }),
      el('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`,
        title: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`,
        html: themeIcon,
        onClick: toggleTheme,
      }),
      el('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': 'Settings',
        title: 'Settings',
        html: settingsIcon,
        onClick: openSettingsModal,
      }),
    ]),
  ]);

  const profile = computeGutProfile(state, todayKey);
  const incomingChallenge = parseChallengeHash();

  const inviteBtn = el('button', {
    type: 'button',
    class: 'btn btn-secondary btn-md',
    text: 'Invite Friends',
    onClick: () => openInviteModal({
      modalRoot,
      rating: profile.rating,
      onShareFallback: openShareFallbackModal,
      onUpdated: () => {
        if (currentRoute.view === 'home') renderHome();
      },
    }),
  });

  const sprintBtn = el('button', {
    type: 'button',
    class: 'btn btn-secondary btn-lg',
    text: '60s Gut Sprint',
    onClick: () => openSprint(),
  });

  const mysteryBtn = el('button', {
    type: 'button',
    class: 'btn btn-secondary btn-lg',
    text: 'Mystery Spin',
    onClick: () => {
      const pick = createEntropyRng().pick(ALL_GAMES_META);
      showToast(`Mystery Spin: ${pick.name}!`, { tone: 'accent' });
      openGame(pick.id, 'endless', null, { quietToast: true });
    },
  });

  const heroPrimaryBtn = daily.isAllComplete
    ? el('button', {
        type: 'button',
        class: 'btn btn-primary btn-lg',
        text: 'Share 5/5 Classic',
        onClick: async () => {
          const text = buildDailyOverviewShareText(loadState(), GAMES_META, todayKey, { rating: profile.rating });
          const res = await copyShareText(text, { onFallback: openShareFallbackModal });
          if (res.ok) {
            showToast('5/5 Classic card copied!', { tone: 'success' });
            heroPrimaryBtn.textContent = 'Copied!';
            setTimeout(() => { heroPrimaryBtn.textContent = 'Share 5/5 Classic'; }, 2000);
          }
        },
      })
    : el('button', {
        type: 'button',
        class: 'btn btn-primary btn-lg',
        text: daily.completedCount === 0 ? 'Play Today’s Classic' : `Continue Classic (${daily.completedCount}/5)`,
        onClick: () => openGame(daily.remainingIds[0], 'classic'),
      });

  // Gauge SVG arc (0..1000)
  const pctRating = Math.min(1, Math.max(0, profile.rating / 1000));
  const arcLen = 251.2; // 2 * pi * 40
  const dashOffset = arcLen * (1 - pctRating);
  const gaugeSvg = `<svg viewBox="0 0 100 100" class="gut-gauge-svg" aria-hidden="true">
    <circle cx="50" cy="50" r="40" fill="none" stroke="var(--border)" stroke-width="9"/>
    <circle cx="50" cy="50" r="40" fill="none" stroke="var(--accent)" stroke-width="9"
      stroke-linecap="round" stroke-dasharray="${arcLen}" stroke-dashoffset="${dashOffset.toFixed(1)}"
      transform="rotate(-90 50 50)"/>
  </svg>`;

  const hero = el('section', { class: 'hero hero-showcase' }, [
    el('div', { class: 'hero-left' }, [
      el('div', { class: 'hero-eyebrow' }, [
        el('span', { text: `Classic #${dayNumber}` }),
        el('span', { text: '•' }),
        el('span', { class: 'mono', text: `${todayKey} IST` }),
        el('span', { text: '•' }),
        el('span', { text: 'Offline-ready' }),
      ]),
      el('h1', { class: 'hero-title', text: 'How good is your gut feeling?' }),
      el('p', {
        class: 'hero-desc',
        text: 'Timing, rhythm, vision, geometry, colour & physics — play today’s Classic set, 60s Sprint, or adaptive Endless.',
      }),
      el('div', { class: 'hero-cta-row' }, [heroPrimaryBtn, sprintBtn, mysteryBtn]),
    ]),
    el('aside', { class: 'hero-toy-card', 'aria-label': 'Your Gut Meter' }, [
      el('div', { class: 'gut-gauge-wrap' }, [
        el('div', { class: 'gut-gauge-ring', html: gaugeSvg }),
        el('div', { class: 'gut-gauge-center' }, [
          el('span', { class: 'gut-gauge-num mono', text: String(profile.rating) }),
          el('span', { class: 'gut-gauge-max', text: '/ 1000' }),
        ]),
      ]),
      el('div', { class: 'gut-toy-meta' }, [
        el('span', { class: 'pill pill-accent', text: profile.title }),
        el('div', { class: 'setting-desc', text: `${profile.totalPlayed} rounds • ${profile.earnedCount}/${profile.badges.length} badges` }),
        el('div', { style: 'margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;' }, [inviteBtn]),
      ]),
    ]),
  ]);

  // Classic spotlight strip
  const resetTimerEl = el('div', {
    class: 'reset-timer mono',
    text: `Resets in ${getIstResetCountdown().formatted} IST`,
  });
  countdownInterval = setInterval(() => {
    resetTimerEl.textContent = `Resets in ${getIstResetCountdown().formatted} IST`;
  }, 1000);

  const dailySlots = GAMES_META.map((meta) => {
    const done = Boolean(state.games[meta.id]?.dailyCompletions?.[todayKey]);
    return el('button', {
      type: 'button',
      class: `daily-slot accent-${meta.colorToken} ${done ? 'is-done' : ''}`,
      onClick: () => openGame(meta.id, 'classic'),
    }, [
      el('span', { class: 'daily-slot-dot' }),
      el('span', { text: meta.shortName }),
    ]);
  });

  const dailyBanner = el('section', { class: 'daily-banner compact', 'aria-label': "Today's Classic Challenge" }, [
    el('div', {}, [
      el('div', { class: 'daily-banner-top' }, [
        el('span', { class: 'pill pill-accent', text: `Today’s Daily Classic • ${daily.completedCount} / 5 Done` }),
        el('span', { class: 'setting-desc', text: overallStreak > 0 ? `${overallStreak}-day streak` : 'Same IST seed worldwide' }),
      ]),
      el('div', { class: 'daily-dots-strip' }, dailySlots),
    ]),
    el('div', { class: 'daily-banner-actions' }, [resetTimerEl]),
  ]);

  // Five core game cards
  const cards = GAMES_META.map((meta) => {
    const g = state.games[meta.id];
    const dailyRec = g.dailyCompletions[todayKey];
    const gameStreak = getActiveStreakCount(g, todayKey);

    const statusBadge = dailyRec
      ? el('span', { class: 'game-card-status is-done', text: (dailyRec.emojis || []).join('') || 'Done' })
      : el('span', { class: 'game-card-status', text: 'Classic Ready' });

    const infoBtn = el('button', {
      type: 'button',
      class: 'icon-btn info-icon-btn',
      'aria-label': `How to play ${meta.name}`,
      title: `How to play ${meta.name}`,
      text: '?',
      onClick: () => openHowToPlayModal(meta),
    });

    const lg = getLeague(g.elo || 1000);
    const caseCount = meta.howToPlay?.cases?.length || 0;
    const metaChips = [
      el('span', { class: 'league-dot-pill', style: `--lg-color:${lg.color};`, text: `${lg.name} · ${g.elo || 1000}` }),
      caseCount ? el('span', { text: `${caseCount} Cases` }) : null,
      el('span', { text: `PB: ${meta.formatPb(g.personalBest)}` }),
      el('span', { text: `Run: ${g.bestRunStreak || 0}` }),
    ].filter(Boolean);
    if (gameStreak > 0) {
      metaChips.push(el('span', { text: '•' }), el('span', { text: `${gameStreak}d` }));
    }

    return el('article', { class: `game-card accent-${meta.colorToken}` }, [
      el('div', {}, [
        el('div', { class: 'game-card-head' }, [
          el('div', { class: 'game-card-icon', html: meta.iconSvg }),
          el('div', { style: 'display:flex;align-items:center;gap:6px;' }, [statusBadge, infoBtn]),
        ]),
        el('h3', { class: 'game-card-title', style: 'margin-top:12px;', text: meta.name }),
        el('p', { class: 'game-card-desc', text: meta.tagline }),
      ]),
      el('div', {}, [
        el('div', { class: 'game-card-meta' }, metaChips),
        el('div', { class: 'game-card-foot', style: 'margin-top:12px;' }, [
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-md',
            text: dailyRec ? 'Results' : 'Classic',
            onClick: () => openGame(meta.id, 'classic'),
          }),
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-md',
            text: 'Endless',
            onClick: () => openGame(meta.id, 'endless'),
          }),
        ]),
      ]),
    ]);
  });

  // Insights section (Internal clock bias + Gut Rating & Badges + Calibration)

  const challengeCallout = incomingChallenge
    ? (() => {
        const isSprintDuel = incomingChallenge.gameId === 'sprint';
        const cMeta = isSprintDuel ? { name: '60s Gut Sprint', colorToken: 'beat' } : getGameMeta(incomingChallenge.gameId);
        if (!cMeta) return null;
        return el('section', { class: `challenge-banner accent-${cMeta.colorToken}` }, [
          el('div', {}, [
            el('span', { class: 'pill pill-accent', text: 'Incoming Friend Duel' }),
            el('h2', { class: 'daily-banner-title', style: 'margin-top:6px;', text: `${incomingChallenge.sender} challenged you in ${cMeta.name}!` }),
            el('p', { class: 'daily-banner-sub', text: `Same exact seed${incomingChallenge.label ? ` (${incomingChallenge.label})` : ''}. Beat their score to claim the win.` }),
          ]),
          el('div', { style: 'display:flex; gap:8px; flex-wrap:wrap;' }, [
            el('button', {
              type: 'button',
              class: 'btn btn-primary btn-lg',
              text: 'Accept Duel',
              onClick: () => {
                const startDuelWithOpponent = (oppName) => {
                  const activeDuel = { ...incomingChallenge, opponent: oppName };
                  clearChallengeHash();
                  showToast(`${oppName} vs ${incomingChallenge.sender} — duel started!`, { tone: 'accent' });
                  if (isSprintDuel) openSprint(activeDuel);
                  else openGame(cMeta.id, 'endless', activeDuel, { quietToast: true });
                };

                const savedCheck = validatePlayerName(loadState().settings.playerName);
                const sameAsSender = savedCheck.valid
                  && savedCheck.cleaned.toLowerCase() === incomingChallenge.sender.toLowerCase();
                openNamePromptModal({
                  modalRoot,
                  title: 'Enter Your Name for This Duel',
                  subtitle: `Vs ${incomingChallenge.sender}. Your name appears on the result card to show who beat whom.`,
                  confirmLabel: 'Start Duel',
                  initialValue: savedCheck.valid && !sameAsSender ? savedCheck.cleaned : '',
                  placeholder: `Your name (distinct from ${incomingChallenge.sender})`,
                  disallowName: incomingChallenge.sender,
                  onConfirm: startDuelWithOpponent,
                });
              },
            }),
            el('button', {
              type: 'button',
              class: 'btn btn-ghost btn-md',
              text: 'Dismiss',
              onClick: () => {
                clearChallengeHash();
                renderHome();
              },
            }),
          ]),
        ]);
      })()
    : null;

  // Insights section (Internal clock bias + Gut Rating & Badges + Calibration)
  const bias = computeTimeBiasSummary(state.feelTheTimeBias);
  const spark = createSignedSparklineSvg(state.feelTheTimeBias.slice(-24).map((x) => x.biasPct));
  const calMs = state.calibration.medianMs;

  const profilePanel = el('div', { class: 'panel-card profile-panel' }, [
    el('div', { style: 'display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;' }, [
      el('div', {}, [
        el('span', { class: 'pill pill-accent', text: `Gut Rating: ${profile.rating} / 1000` }),
        el('h3', { class: 'panel-title', style: 'margin-top:8px;', text: profile.title }),
        el('p', { class: 'panel-sub', style: 'margin-bottom:10px;', text: `${profile.totalPlayed} rounds • Sprint PB: ${profile.sprintBest} pts • ${profile.earnedCount}/${profile.badges.length} badges` }),
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn-secondary btn-sm',
        text: calMs !== null ? `Calibrated (${Math.round(calMs)} ms)` : '10-Tap Calibration',
        onClick: () => openCalibrationModal({ modalRoot, onUpdated: renderHome }),
      }),
    ]),
    el('div', { class: 'profile-visual-row' }, [
      el('div', { class: 'radar-box' }, [createGutRadarSvg(profile.radarAxes)]),
      el('div', { class: 'badges-grid', style: 'flex:1;' }, profile.badges.map((b) =>
        el('div', { class: `badge-tile ${b.earned ? 'is-earned' : ''}`, title: b.desc }, [
          el('span', { class: 'badge-tile-icon', text: b.earned ? '★' : '☆' }),
          el('div', {}, [
            el('div', { class: 'badge-tile-name', text: b.name }),
            el('div', { class: 'badge-tile-desc', text: b.desc }),
          ]),
        ])
      )),
    ]),
  ]);

  const bonusCards = BONUS_GAMES_META.map((meta) => {
    const g = state.games[meta.id];
    const dailyRec = g.dailyCompletions[todayKey];
    const lg = getLeague(g.elo || 1000);
    const infoBtn = el('button', {
      type: 'button',
      class: 'icon-btn info-icon-btn',
      'aria-label': `How to play ${meta.name}`,
      title: `How to play ${meta.name}`,
      text: '?',
      onClick: () => openHowToPlayModal(meta),
    });
    return el('article', { class: `game-card accent-${meta.colorToken}` }, [
      el('div', {}, [
        el('div', { class: 'game-card-head' }, [
          el('div', { class: 'game-card-icon', html: meta.iconSvg }),
          el('div', { style: 'display:flex;align-items:center;gap:6px;' }, [
            el('span', { class: `game-card-status ${dailyRec ? 'is-done' : ''}`, text: dailyRec ? (dailyRec.emojis || []).join('') : 'Bonus Lab' }),
            infoBtn,
          ]),
        ]),
        el('h3', { class: 'game-card-title', style: 'margin-top:12px;', text: meta.name }),
        el('p', { class: 'game-card-desc', text: meta.tagline }),
      ]),
      el('div', {}, [
        el('div', { class: 'game-card-meta' }, [
          el('span', { class: 'league-dot-pill', style: `--lg-color:${lg.color};`, text: `${lg.name} · ${g.elo || 1000}` }),
          meta.howToPlay?.cases?.length ? el('span', { text: `${meta.howToPlay.cases.length} Cases` }) : null,
          el('span', { text: `PB: ${meta.formatPb(g.personalBest)}` }),
          el('span', { text: `Run: ${g.bestRunStreak || 0}` }),
        ].filter(Boolean)),
        el('div', { class: 'game-card-foot', style: 'margin-top:12px;' }, [
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-md',
            text: dailyRec ? 'Results' : 'Classic',
            onClick: () => openGame(meta.id, 'classic'),
          }),
          el('button', {
            type: 'button',
            class: 'btn btn-secondary btn-md',
            text: 'Endless',
            onClick: () => openGame(meta.id, 'endless'),
          }),
        ]),
      ]),
    ]);
  });

  const insights = el('section', { class: 'insights-grid', style: 'margin-top: 8px;' }, [
    profilePanel,
    el('div', { class: 'panel-card accent-time' }, [
      el('h3', { class: 'panel-title', text: 'Your Internal Clock Bias' }),
      el('p', { class: 'panel-sub', text: bias.label }),
      spark,
    ]),
  ]);

  appEl.innerHTML = '';
  const homeNodes = [
    topbar,
    challengeCallout,
    hero,
    dailyBanner,
    el('div', { class: 'section-header' }, [
      el('h2', { class: 'section-title', text: 'The Five Core Games' }),
      el('span', { class: 'section-note', text: 'Classic = 5 Daily IST-seeded rounds • Endless = adapts to your skill' }),
    ]),
    el('section', { class: 'games-grid' }, cards),
    el('div', { class: 'section-header' }, [
      el('h2', { class: 'section-title', text: 'Bonus Intuition Lab' }),
      el('span', { class: 'section-note', text: 'Physics & momentum challenges' }),
    ]),
    el('section', { class: 'bonus-grid' }, bonusCards),
    insights,
  ].filter(Boolean);
  appEl.append(...homeNodes);
  hasHomeHistory = true;
  if (savedHomeScrollY > 0) {
    const targetY = savedHomeScrollY;
    savedHomeScrollY = 0;
    requestAnimationFrame(() => window.scrollTo({ top: targetY, behavior: 'instant' }));
  }
}

function goBackHome() {
  if (modalRoot.innerHTML !== '') {
    modalRoot.innerHTML = '';
  }
  if (hasHomeHistory && window.history.state && window.history.state.view !== 'home') {
    window.history.back();
    return;
  }
  const baseUrl = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState({ view: 'home' }, '', baseUrl);
  renderHome();
}

function openSprint(challenge = null, { fromPopstate = false } = {}) {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  clearCountdown();
  if (currentRoute.view === 'home') {
    savedHomeScrollY = window.scrollY;
  }
  if (!fromPopstate) {
    const stateObj = { view: 'sprint' };
    if (currentRoute.view === 'home') {
      window.history.pushState(stateObj, '', '#sprint');
    } else {
      window.history.replaceState(stateObj, '', '#sprint');
    }
  }
  currentRoute = { view: 'sprint', gameId: 'sprint', mode: 'sprint' };
  window.scrollTo({ top: 0, behavior: 'instant' });
  activeCleanup = mountGutSprint({
    container: appEl,
    challenge,
    onBackHome: goBackHome,
    onShareFallback: openShareFallbackModal,
  });
}

function openGame(gameId, rawMode = 'classic', challenge = null, { quietToast = false, fromPopstate = false } = {}) {
  const mode = rawMode === 'daily' ? 'classic' : rawMode;
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  clearCountdown();

  const meta = getGameMeta(gameId);
  const mountFn = GAME_MOUNTS[gameId];
  if (!meta || !mountFn) {
    goBackHome();
    return;
  }

  if (currentRoute.view === 'home') {
    savedHomeScrollY = window.scrollY;
  }
  if (!fromPopstate) {
    const stateObj = { view: 'game', gameId, mode };
    const hashUrl = `#g=${gameId}/${mode}`;
    if (currentRoute.view === 'home') {
      window.history.pushState(stateObj, '', hashUrl);
    } else {
      window.history.replaceState(stateObj, '', hashUrl);
    }
  }

  currentRoute = { view: 'game', gameId, mode };
  window.scrollTo({ top: 0, behavior: 'instant' });
  if (!quietToast) {
    showToast(`${meta.name} (${mode === 'classic' ? 'Classic' : 'Endless'}) started`, { tone: 'info', durationMs: 1700 });
  }

  const shell = createGameShell({
    container: appEl,
    meta,
    mode,
    onModeChange: (nextMode) => openGame(gameId, nextMode),
    onBack: goBackHome,
    onShowInfo: openHowToPlayModal,
  });

  activeCleanup = mountFn({
    shell,
    meta,
    mode,
    challenge,
    onSwitchMode: (nextMode) => openGame(gameId, nextMode),
    onBackHome: goBackHome,
    onShareFallback: openShareFallbackModal,
    onOpenCalibration: () =>
      openCalibrationModal({
        modalRoot,
        onUpdated: () => {},
      }),
  });
}

function parseRouteHash() {
  const h = window.location.hash || '';
  if (h === '#sprint') return { view: 'sprint' };
  const m = h.match(/^#g=([a-z-]+)\/(classic|endless)$/);
  if (m && GAME_MOUNTS[m[1]]) {
    return { view: 'game', gameId: m[1], mode: m[2] };
  }
  return null;
}

// Boot
applyTheme(resolveTheme(loadState()));
const initialRoute = parseRouteHash();
if (initialRoute?.view === 'sprint') {
  window.history.replaceState({ view: 'sprint' }, '', '#sprint');
  openSprint(null, { fromPopstate: true });
} else if (initialRoute?.view === 'game') {
  window.history.replaceState({ view: 'game', gameId: initialRoute.gameId, mode: initialRoute.mode }, '', `#g=${initialRoute.gameId}/${initialRoute.mode}`);
  openGame(initialRoute.gameId, initialRoute.mode, null, { quietToast: true, fromPopstate: true });
} else {
  window.history.replaceState({ view: 'home' }, '', `${window.location.pathname}${window.location.search}${window.location.hash}`);
  renderHome();
}

window.addEventListener('popstate', (e) => {
  if (modalRoot.innerHTML !== '') {
    modalRoot.innerHTML = '';
  }
  const st = e.state;
  if (st?.view === 'sprint') {
    openSprint(null, { fromPopstate: true });
  } else if (st?.view === 'game' && st.gameId) {
    openGame(st.gameId, st.mode || 'classic', null, { quietToast: true, fromPopstate: true });
  } else {
    renderHome();
  }
});

window.addEventListener('hashchange', () => {
  if (parseChallengeHash()) {
    window.history.replaceState({ view: 'home' }, '', `${window.location.pathname}${window.location.search}${window.location.hash}`);
    renderHome();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalRoot.innerHTML !== '') {
    modalRoot.innerHTML = '';
  }
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./service-worker.js').catch(() => {});
  });
}
