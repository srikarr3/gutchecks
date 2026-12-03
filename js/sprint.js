import { el, RANKS, classifyRank } from './engine.js';
import { createEntropyRng, createSeededRng } from './random.js';
import { loadState, recordSprintBest } from './storage.js';
import { buildGameShareText, copyShareText } from './share.js';
import { playRankSound, playNewPbFanfare } from './audio.js';
import { launchConfetti } from './celebrate.js';
import { showToast } from './toast.js';
import { buildAreaPair, renderShapeSvg } from './games/which-is-bigger.js';
import { createChallengePayload, createChallengeUrl, buildChallengeMessage, resolveChallengeResult, validatePlayerName } from './challenge.js';
import { openNamePromptModal } from './invite.js';

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

export function mountGutSprint({ container, challenge = null, onBackHome, onShareFallback }) {
  container.innerHTML = '';

  const root = el('div', { class: 'game-view accent-beat' });
  const timerBadge = el('span', { class: 'hud-pill mono', text: '60.0 s' });
  const scoreBadge = el('span', { class: 'hud-pill pill-accent mono', text: '0 pts' });
  const comboBadge = el('span', { class: 'hud-pill hud-pill-warm', text: '×1' });

  const header = el('header', { class: 'game-topbar' }, [
    el('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      text: '← Arcade',
      onClick: () => {
        cleanup();
        onBackHome();
      },
    }),
    el('div', { class: 'game-topbar-right' }, [timerBadge, scoreBadge, comboBadge]),
  ]);

  const titleRow = el('div', { class: 'game-heading' }, [
    el('div', { class: 'game-heading-text' }, [
      el('h1', { class: 'game-title', text: '60s Gut Sprint' }),
      el('p', {
        class: 'game-instruction',
        text: challenge
          ? `Sprint Duel vs ${challenge.sender}: beat ${Math.round(challenge.targetMetric)} pts!`
          : 'Clear rapid intuition rounds in 60 seconds. Accurate hits add +1–2s bonus time!',
      }),
    ]),
  ]);

  const stage = el('main', { class: 'game-stage' });
  root.append(header, titleRow, stage);
  container.appendChild(root);

  let rafId = 0;
  let nextTimer = 0;
  let flashTimer = 0;
  let active = false;

  const cleanup = () => {
    active = false;
    if (rafId) cancelAnimationFrame(rafId);
    if (nextTimer) clearTimeout(nextTimer);
    if (flashTimer) clearTimeout(flashTimer);
    rafId = 0;
    nextTimer = 0;
    flashTimer = 0;
  };

  const showIntro = () => {
    const best = loadState().overall?.sprintBest || 0;
    stage.innerHTML = '';
    stage.appendChild(el('div', { class: 'result-card anim-pop' }, [
      el('span', { class: 'pill pill-accent', text: `Sprint Best: ${best} pts` }),
      el('h2', { class: 'result-headline', text: 'Ready to Sprint?' }),
      el('p', {
        class: 'result-subline',
        text: '4 rapid challenges: Area Snap, Split It, Balance Point & Quick Count.',
      }),
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-xl',
        text: 'Start 60s Sprint',
        onPointerdown: (e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          e.preventDefault();
          startSprint();
        },
      }),
    ]));
  };

  const startSprint = () => {
    cleanup();
    active = true;
    const sprintSeed = challenge ? challenge.seed : `sprint-${Date.now()}-${Math.random()}`;
    const rng = challenge ? createSeededRng(sprintSeed) : createEntropyRng();
    showToast('60s Gut Sprint started!', { tone: 'accent', durationMs: 1800 });

    let timeLeftMs = 60000;
    let lastTickPerf = performance.now();
    let score = 0;
    let combo = 1;
    let maxCombo = 1;
    let rounds = 0;
    let hits = 0;

    const feedbackFlash = el('div', { class: 'sprint-flash-pill', text: 'Go!' });

    const finishSprint = () => {
      cleanup();
      const acc = rounds > 0 ? Math.round((hits / rounds) * 100) : 0;
      const isNewPb = recordSprintBest(score);
      const best = loadState().overall?.sprintBest || score;

      if (isNewPb) {
        playNewPbFanfare();
        launchConfetti(stage, { count: 34 });
        showToast('New Sprint Personal Best!', { tone: 'success' });
      } else {
        playRankSound('swiss');
      }

      const duelResult = resolveChallengeResult(
        challenge,
        score >= (challenge?.targetMetric ?? Infinity),
        `${score} pts`,
        `${Math.round(challenge?.targetMetric ?? 0)} pts`
      );
      const duelBanner = duelResult
        ? el('div', {
            class: `challenge-outcome ${duelResult.won ? 'is-win' : 'is-loss'}`,
            text: duelResult.text,
          })
        : null;

      const baseSprintShare = buildGameShareText({
        gameName: '60s Gut Sprint',
        mode: 'endless',
        emojis: [acc >= 80 ? '🟦' : (acc >= 60 ? '🟩' : '🟨')],
        rankLabel: `${score} pts`,
        headline: `${rounds} rounds cleared`,
        metrics: [
          { label: 'Score', value: `${score} pts` },
          { label: 'Accuracy', value: `${acc}%` },
          { label: 'Max Combo', value: `×${maxCombo}` },
        ],
        streak: maxCombo,
      });
      const shareText = duelResult
        ? (() => {
            const lines = baseSprintShare.split('\n');
            lines.splice(Math.min(2, lines.length), 0, `⚔️ ${duelResult.text}`);
            return lines.join('\n');
          })()
        : baseSprintShare;

      const shareBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-lg', text: 'Share Sprint' });
      shareBtn.addEventListener('click', async () => {
        const res = await copyShareText(shareText, { onFallback: onShareFallback });
        if (res.ok) showToast('Sprint score card copied!', { tone: 'success' });
      });

      const duelBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-lg', text: 'Challenge Friend' });
      const copySprintDuel = async (senderName) => {
        const url = createChallengeUrl(createChallengePayload({
          gameId: 'sprint',
          seed: sprintSeed,
          targetMetric: score,
          higherIsBetter: true,
          sender: senderName,
        }));
        const msg = buildChallengeMessage({
          gameName: '60s Gut Sprint',
          metricText: `${score} pts`,
          url,
          sender: senderName,
        });
        const res = await copyShareText(msg, { onFallback: onShareFallback });
        if (res.ok) showToast(`Sprint challenge copied as ${senderName}!`, { tone: 'accent' });
      };
      duelBtn.addEventListener('click', () => {
        const check = validatePlayerName(loadState().settings.playerName);
        const modalRoot = typeof document !== 'undefined' ? document.getElementById('modal-root') : null;
        if (!check.valid && modalRoot) {
          openNamePromptModal({
            modalRoot,
            title: 'Enter Your Name to Challenge',
            subtitle: 'Your friend will see your name on the Sprint duel link.',
            confirmLabel: 'Copy Challenge',
            onConfirm: (cleaned) => { copySprintDuel(cleaned); },
          });
        } else {
          copySprintDuel(check.valid ? check.cleaned : 'Player');
        }
      });

      stage.innerHTML = '';
      stage.appendChild(el('div', { class: 'result-card anim-pop' }, [
        duelBanner,
        isNewPb ? el('span', { class: 'badge-pb', text: 'New Sprint Record!' }) : el('span', { class: 'badge-muted', text: `Best: ${best} pts` }),
        el('div', { class: 'result-headline', text: `${score} pts` }),
        el('p', { class: 'result-subline', text: `${rounds} rounds cleared • ${acc}% accurate` }),
        el('div', { class: 'result-metrics' }, [
          { label: 'Rounds', value: String(rounds) },
          { label: 'Accuracy', value: `${acc}%`, highlight: true },
          { label: 'Max Combo', value: `×${maxCombo}` },
        ].map((m) => el('div', { class: `metric-box ${m.highlight ? 'is-highlight' : ''}` }, [
          el('span', { class: 'metric-label', text: m.label }),
          el('span', { class: 'metric-value', text: m.value }),
        ]))),
        el('div', { class: 'result-actions' }, [
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-lg',
            text: 'Sprint Again',
            onClick: startSprint,
          }),
          shareBtn,
          duelBtn,
        ]),
      ]));
    };

    const updateTop = () => {
      timerBadge.textContent = `${Math.max(0, timeLeftMs / 1000).toFixed(1)} s`;
      scoreBadge.textContent = `${score} pts`;
      comboBadge.textContent = `×${combo}`;
    };

    const tickClock = (now) => {
      if (!active) return;
      const dt = now - lastTickPerf;
      lastTickPerf = now;
      timeLeftMs -= dt;
      if (timeLeftMs <= 0) {
        timeLeftMs = 0;
        updateTop();
        finishSprint();
        return;
      }
      updateTop();
      rafId = requestAnimationFrame(tickClock);
    };
    rafId = requestAnimationFrame(tickClock);

    const recordOutcome = (rank, label = '') => {
      if (!active) return;
      rounds += 1;
      let pts = 0;
      let bonusMs = 0;

      if (rank.index === 0) {
        hits += 1;
        pts = 150 * combo;
        bonusMs = 2000;
        combo = Math.min(4, combo + 1);
      } else if (rank.index === 1) {
        hits += 1;
        pts = 100 * combo;
        bonusMs = 1000;
        combo = Math.min(4, combo + 1);
      } else if (rank.index === 2) {
        hits += 1;
        pts = 50 * combo;
      } else {
        combo = 1;
      }

      maxCombo = Math.max(maxCombo, combo);
      score += pts;
      timeLeftMs = Math.min(75000, timeLeftMs + bonusMs);
      playRankSound(rank.tier);
      updateTop();

      feedbackFlash.textContent = pts > 0
        ? `${rank.emoji} +${pts} pts${bonusMs ? ` (+${bonusMs / 1000}s)` : ''} ${label}`
        : `${rank.emoji} Miss — combo reset ${label}`;
      nextTimer = setTimeout(loadNextMicroRound, 240);
    };

    const loadNextMicroRound = () => {
      if (!active) return;
      const kinds = ['bigger', 'split', 'balance', 'count'];
      const kind = kinds[rounds % kinds.length];
      stage.innerHTML = '';
      stage.appendChild(feedbackFlash);

      if (kind === 'bigger') {
        const tier = Math.min(8, 1 + Math.floor(rounds / 4));
        const pair = buildAreaPair(rng, tier, false, rounds);
        const shownAt = performance.now();
        let locked = false;

        const pick = (side) => {
          if (locked || !active) return;
          locked = true;
          const ok = side === pair.winner;
          const ms = performance.now() - shownAt;
          const rank = ok ? classifyRank(ms, [750, 1250, 1900, 2800]) : RANKS.SUNDIAL;
          recordOutcome(rank);
        };

        stage.append(
          el('div', { class: 'setting-desc', style: 'margin-bottom:10px;font-weight:800;', text: 'Tap the LARGER area' }),
          el('div', { class: 'bigger-grid' }, [
            el('button', {
              type: 'button',
              class: 'bigger-card',
              onPointerdown: (e) => { e.preventDefault(); pick('left'); },
            }, [renderShapeSvg(pair.left, '#3B6EF5')]),
            el('button', {
              type: 'button',
              class: 'bigger-card',
              onPointerdown: (e) => { e.preventDefault(); pick('right'); },
            }, [renderShapeSvg(pair.right, '#F25F4C')]),
          ])
        );
      } else if (kind === 'split') {
        const ratio = rng.pick([0.5, 1 / 3, 2 / 3, 0.4]);
        const label = ratio === 0.5 ? 'Midpoint (50%)' : `${Math.round(ratio * 100)}% mark`;
        const tilt = rng.range(-25, 25) * (Math.PI / 180);
        const len = 260;
        const ax = 200 - Math.cos(tilt) * (len / 2);
        const ay = 130 - Math.sin(tilt) * (len / 2);
        const bx = 200 + Math.cos(tilt) * (len / 2);
        const by = 130 + Math.sin(tilt) * (len / 2);

        const wrap = el('div', { class: 'split-canvas-wrap', style: 'max-height:240px;' });
        const svg = svgEl('svg', { viewBox: '0 0 400 260', class: 'split-svg' });
        svg.append(
          svgEl('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: 'transparent', 'stroke-width': 44 }),
          svgEl('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: 'currentColor', 'stroke-width': 6, 'stroke-linecap': 'round' }),
          svgEl('circle', { cx: ax, cy: ay, r: 5, fill: 'currentColor' }),
          svgEl('circle', { cx: bx, cy: by, r: 5, fill: 'currentColor' })
        );
        let locked = false;
        svg.addEventListener('pointerdown', (e) => {
          if (locked || !active) return;
          locked = true;
          e.preventDefault();
          const rect = svg.getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width) * 400;
          const py = ((e.clientY - rect.top) / rect.height) * 260;
          const vx = bx - ax;
          const vy = by - ay;
          const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
          const errPct = Math.abs(t - ratio) * 100;
          recordOutcome(classifyRank(errPct, [2.0, 4.5, 8.0, 14.0]), `(${errPct.toFixed(1)}%)`);
        });
        wrap.appendChild(svg);
        stage.append(
          el('div', { class: 'setting-desc', style: 'margin-bottom:8px;font-weight:800;', text: `Tap the ${label}` }),
          wrap
        );
      } else if (kind === 'balance') {
        const bCount = rounds >= 6 ? 3 : 2;
        const blocks = [];
        for (let i = 0; i < bCount; i++) {
          blocks.push({ pos: rng.range(0.08 + i * 0.25, Math.min(0.92, 0.35 + i * 0.28)), mass: rng.int(1, 8), color: ['#3B6EF5', '#F25F4C', '#10B981'][i] });
        }
        const total = blocks.reduce((s, b) => s + b.mass, 0);
        const com = blocks.reduce((s, b) => s + b.mass * b.pos, 0) / total;

        const wrap = el('div', { class: 'split-canvas-wrap', style: 'max-height:240px;' });
        const svg = svgEl('svg', { viewBox: '0 0 400 240', class: 'split-svg' });
        const beamY = 155;
        svg.appendChild(svgEl('rect', { x: 45, y: beamY - 5, width: 310, height: 10, rx: 5, fill: 'currentColor' }));
        for (const b of blocks) {
          const bx = 45 + b.pos * 310;
          const sz = 22 + b.mass * 3.2;
          svg.appendChild(svgEl('rect', { x: bx - sz / 2, y: beamY - 5 - sz, width: sz, height: sz, rx: 5, fill: b.color, stroke: '#fff', 'stroke-width': 2 }));
          const t = svgEl('text', { x: bx, y: beamY - 5 - sz / 2 + 4, 'text-anchor': 'middle', fill: '#fff', 'font-size': 12, 'font-weight': 900 });
          t.textContent = String(b.mass);
          svg.appendChild(t);
        }
        let locked = false;
        svg.addEventListener('pointerdown', (e) => {
          if (locked || !active) return;
          locked = true;
          e.preventDefault();
          const rect = svg.getBoundingClientRect();
          const sx = ((e.clientX - rect.left) / rect.width) * 400;
          const userPos = Math.max(0, Math.min(1, (sx - 45) / 310));
          const errPct = Math.abs(userPos - com) * 100;
          recordOutcome(classifyRank(errPct, [2.0, 4.5, 8.0, 14.0]), `(${errPct.toFixed(1)}%)`);
        });
        wrap.appendChild(svg);
        stage.append(
          el('div', { class: 'setting-desc', style: 'margin-bottom:8px;font-weight:800;', text: 'Tap the balance point' }),
          wrap
        );
      } else {
        // Quick Count rapid flash
        const n = rng.int(4, Math.min(12, 6 + Math.floor(rounds / 3)));
        const dots = [];
        for (let i = 0; i < n; i++) {
          let x = rng.range(36, 364);
          let y = rng.range(36, 204);
          for (let k = 0; k < 20; k++) {
            if (dots.every((d) => (d.x - x) ** 2 + (d.y - y) ** 2 > 900)) break;
            x = rng.range(36, 364);
            y = rng.range(36, 204);
          }
          dots.push({ x, y });
        }
        const arena = el('div', { class: 'count-arena', style: 'max-height:220px;' });
        const svg = svgEl('svg', { viewBox: '0 0 400 240', class: 'count-svg' });
        for (const d of dots) {
          svg.appendChild(svgEl('circle', { cx: d.x, cy: d.y, r: 11, fill: '#10B981' }));
        }
        arena.appendChild(svg);
        stage.appendChild(arena);

        flashTimer = setTimeout(() => {
          if (!active) return;
          arena.innerHTML = '';
          const opts = new Set([n]);
          while (opts.size < 4) {
            const c = Math.max(1, n + rng.pick([-2, -1, 1, 2, 3]));
            opts.add(c);
          }
          const sorted = Array.from(opts).sort((a, b) => a - b);
          stage.appendChild(el('div', { class: 'count-choices' }, sorted.map((val) =>
            el('button', {
              type: 'button',
              class: 'count-choice-btn',
              text: String(val),
              onPointerdown: (e) => {
                e.preventDefault();
                const diff = Math.abs(val - n);
                recordOutcome(classifyRank(diff, [0, 1, 2, 3]), `(was ${n})`);
              },
            })
          )));
        }, 320);
      }
    };

    loadNextMicroRound();
  };

  showIntro();
  return cleanup;
}
