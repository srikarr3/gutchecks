import { el } from './engine.js';
import { createSeededRng } from './random.js';
import { loadState, recordDuelResult } from './storage.js';
import { playRankSound, playNewPbFanfare } from './audio.js';
import { launchConfetti } from './celebrate.js';
import { showToast } from './toast.js';
import { buildAreaPair, renderShapeSvg } from './games/which-is-bigger.js';

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function buildMatchSet(seed, modeType) {
  const rng = createSeededRng(seed);
  const kinds = modeType === 'medley'
    ? ['time', 'count', 'split', 'balance', 'bigger']
    : Array(5).fill(modeType);

  return kinds.map((kind, i) => {
    if (kind === 'time') {
      const targetSec = Math.round(rng.range(3.5, 9.5) * 10) / 10;
      return { kind: 'time', label: `Feel the Time (${targetSec.toFixed(1)}s)`, targetMs: targetSec * 1000, unit: 'ms' };
    }
    if (kind === 'count') {
      const n = rng.int(6 + i, 11 + i);
      const dots = [];
      for (let k = 0; k < n; k++) {
        let x = rng.range(36, 364);
        let y = rng.range(36, 204);
        for (let t = 0; t < 20; t++) {
          if (dots.every((d) => (d.x - x) ** 2 + (d.y - y) ** 2 > 900)) break;
          x = rng.range(36, 364);
          y = rng.range(36, 204);
        }
        dots.push({ x, y });
      }
      return { kind: 'count', label: `Quick Count (${n} dots)`, n, dots, unit: 'off' };
    }
    if (kind === 'split') {
      const ratio = rng.pick([0.5, 1 / 3, 2 / 3, 0.4, 0.618]);
      const tilt = rng.range(-28, 28);
      return { kind: 'split', label: `Split It (${Math.round(ratio * 100)}%)`, ratio, tilt, unit: '%' };
    }
    if (kind === 'balance') {
      const blocks = [];
      const cnt = i >= 3 ? 3 : 2;
      for (let b = 0; b < cnt; b++) {
        blocks.push({ pos: rng.range(0.08 + b * 0.25, Math.min(0.92, 0.36 + b * 0.28)), mass: rng.int(1, 8), color: ['#3B6EF5', '#F25F4C', '#10B981'][b] });
      }
      const total = blocks.reduce((s, b) => s + b.mass, 0);
      const com = blocks.reduce((s, b) => s + b.mass * b.pos, 0) / total;
      return { kind: 'balance', label: `Balance Point (${cnt} weights)`, blocks, com, unit: '%' };
    }
    const pair = buildAreaPair(rng, 2 + i, false, i);
    return { kind: 'bigger', label: `Which Is Bigger? (${pair.left.type} vs ${pair.right.type})`, pair, unit: 'ms' };
  });
}

export function mountPassAndPlay({ container, onBackHome }) {
  container.innerHTML = '';
  const state = loadState();
  const root = el('div', { class: 'game-view accent-hue' });
  const hudPill = el('span', { class: 'hud-pill', text: 'Setup' });

  let timerId = 0;
  const cleanup = () => {
    if (timerId) clearTimeout(timerId);
    timerId = 0;
  };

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
    el('div', { class: 'game-topbar-right' }, [hudPill]),
  ]);

  const titleRow = el('div', { class: 'game-heading' }, [
    el('div', { class: 'game-heading-text' }, [
      el('h1', { class: 'game-title', text: '1v1 Pass & Play Duel' }),
      el('p', { class: 'game-instruction', text: 'Two players share one device on the exact same 5-round seed.' }),
    ]),
  ]);

  const stage = el('main', { class: 'game-stage' });
  root.append(header, titleRow, stage);
  container.appendChild(root);

  const showSetup = () => {
    cleanup();
    hudPill.textContent = 'Setup';
    const p1Input = el('input', {
      type: 'text',
      class: 'name-input',
      style: 'width:100%;',
      value: state.settings.playerName || 'Player 1',
      maxlength: '20',
      'aria-label': 'Player 1 name',
    });
    const p2Input = el('input', {
      type: 'text',
      class: 'name-input',
      style: 'width:100%;',
      value: 'Player 2',
      maxlength: '20',
      'aria-label': 'Player 2 name',
    });

    let chosenType = 'medley';
    const modes = [
      { id: 'medley', label: '5-Game Medley' },
      { id: 'split', label: '5× Split It' },
      { id: 'bigger', label: '5× Which Is Bigger' },
      { id: 'time', label: '5× Feel the Time' },
    ];
    const modeBtns = modes.map((m) => {
      const b = el('button', {
        type: 'button',
        class: `level-chip ${m.id === chosenType ? 'is-active' : ''}`,
        text: m.label,
      });
      b.addEventListener('click', () => {
        chosenType = m.id;
        modeBtns.forEach((x, idx) => x.classList.toggle('is-active', modes[idx].id === chosenType));
      });
      return b;
    });

    stage.innerHTML = '';
    stage.appendChild(el('div', { class: 'result-card anim-pop', style: 'max-width:440px;' }, [
      el('div', { style: 'width:100%;display:grid;grid-template-columns:1fr 1fr;gap:12px;text-align:left;' }, [
        el('div', {}, [
          el('label', { class: 'metric-label', text: 'Player 1' }),
          p1Input,
        ]),
        el('div', {}, [
          el('label', { class: 'metric-label', text: 'Player 2' }),
          p2Input,
        ]),
      ]),
      el('div', { style: 'width:100%;text-align:left;' }, [
        el('div', { class: 'metric-label', style: 'margin-bottom:8px;', text: 'Duel Format' }),
        el('div', { class: 'level-strip' }, modeBtns),
      ]),
      el('button', {
        type: 'button',
        class: 'btn btn-primary btn-xl',
        text: 'Start 1v1 Duel',
        onClick: () => {
          const p1Name = p1Input.value.trim() || 'Player 1';
          const p2Name = p2Input.value.trim() || 'Player 2';
          const matchSet = buildMatchSet(`duel-${Date.now()}-${Math.random()}`, chosenType);
          showToast(`${p1Name} vs ${p2Name} — Duel started!`, { tone: 'accent' });
          runPlayerTurn({ p1Name, p2Name, matchSet, playerNum: 1, p1Scores: [], p2Scores: [] });
        },
      }),
    ]));
  };

  const runPlayerTurn = ({ p1Name, p2Name, matchSet, playerNum, p1Scores, p2Scores }) => {
    const activeName = playerNum === 1 ? p1Name : p2Name;
    const scores = playerNum === 1 ? p1Scores : p2Scores;
    const roundIdx = scores.length;

    if (roundIdx >= matchSet.length) {
      if (playerNum === 1) {
        hudPill.textContent = `Pass to ${p2Name}`;
        stage.innerHTML = '';
        stage.appendChild(el('div', { class: 'result-card anim-pop' }, [
          el('span', { class: 'pill pill-accent', text: `${p1Name} Finished!` }),
          el('h2', { class: 'result-headline', text: `Pass device to ${p2Name}` }),
          el('p', { class: 'result-subline', text: `${p1Name}’s scores are hidden until ${p2Name} completes the same 5 rounds.` }),
          el('button', {
            type: 'button',
            class: 'btn btn-primary btn-xl',
            text: `Start ${p2Name}’s Turn`,
            onClick: () => runPlayerTurn({ p1Name, p2Name, matchSet, playerNum: 2, p1Scores, p2Scores }),
          }),
        ]));
      } else {
        showMatchSummary({ p1Name, p2Name, matchSet, p1Scores, p2Scores });
      }
      return;
    }

    const ch = matchSet[roundIdx];
    hudPill.textContent = `${activeName} • R${roundIdx + 1}/5`;
    stage.innerHTML = '';

    const submitScore = (errVal, displayText) => {
      scores.push({ errVal, displayText });
      playRankSound(errVal <= 50 ? 'atomic' : 'swiss');
      stage.innerHTML = '';
      stage.appendChild(el('div', { class: 'result-card anim-pop' }, [
        el('span', { class: 'pill', text: `${activeName} • Round ${roundIdx + 1}` }),
        el('div', { class: 'result-headline', text: displayText }),
        el('button', {
          type: 'button',
          class: 'btn btn-primary btn-lg',
          text: roundIdx === 4 ? (playerNum === 1 ? `Finish ${p1Name}’s Turn` : 'See Duel Winner') : 'Next Round',
          onClick: () => runPlayerTurn({ p1Name, p2Name, matchSet, playerNum, p1Scores, p2Scores }),
        }),
      ]));
    };

    if (ch.kind === 'time') {
      let running = false;
      let startPerf = 0;
      const btn = el('button', { type: 'button', class: 'btn btn-primary btn-xl', text: 'Start Timer' });
      const info = el('div', { class: 'time-target-big', text: `${(ch.targetMs / 1000).toFixed(1)} s` });
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (!running) {
          running = true;
          startPerf = performance.now();
          info.textContent = 'Counting…';
          btn.textContent = 'Stop Timer';
        } else {
          const err = Math.abs((performance.now() - startPerf) - ch.targetMs);
          submitScore(err, `±${Math.round(err)} ms`);
        }
      });
      stage.append(el('div', { class: 'time-target-label', text: `${activeName}: ${ch.label}` }), info, btn);
    } else if (ch.kind === 'count') {
      const arena = el('div', { class: 'count-arena', style: 'max-height:220px;' });
      const flashBtn = el('button', {
        type: 'button',
        class: 'btn btn-primary btn-xl',
        text: 'Flash Dots',
        onPointerdown: (e) => {
          e.preventDefault();
          arena.innerHTML = '';
          const svg = svgEl('svg', { viewBox: '0 0 400 240', class: 'count-svg' });
          for (const d of ch.dots) svg.appendChild(svgEl('circle', { cx: d.x, cy: d.y, r: 10, fill: '#10B981' }));
          arena.appendChild(svg);
          timerId = setTimeout(() => {
            arena.innerHTML = '';
            const opts = Array.from(new Set([ch.n, ch.n - 2, ch.n - 1, ch.n + 1, ch.n + 2].filter((v) => v > 0))).slice(0, 4).sort((a, b) => a - b);
            stage.appendChild(el('div', { class: 'count-choices' }, opts.map((v) =>
              el('button', {
                type: 'button',
                class: 'count-choice-btn',
                text: String(v),
                onPointerdown: (ev) => {
                  ev.preventDefault();
                  const diff = Math.abs(v - ch.n);
                  submitScore(diff, diff === 0 ? 'Exact!' : `Off by ${diff}`);
                },
              })
            )));
          }, 360);
        },
      });
      arena.appendChild(flashBtn);
      stage.append(el('div', { class: 'setting-desc', style: 'margin-bottom:8px;font-weight:800;', text: `${activeName}: Quick Count` }), arena);
    } else if (ch.kind === 'split') {
      const rad = (ch.tilt * Math.PI) / 180;
      const len = 260;
      const ax = 200 - Math.cos(rad) * (len / 2);
      const ay = 130 - Math.sin(rad) * (len / 2);
      const bx = 200 + Math.cos(rad) * (len / 2);
      const by = 130 + Math.sin(rad) * (len / 2);
      const wrap = el('div', { class: 'split-canvas-wrap', style: 'max-height:240px;' });
      const svg = svgEl('svg', { viewBox: '0 0 400 260', class: 'split-svg' });
      svg.append(
        svgEl('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: 'transparent', 'stroke-width': 44 }),
        svgEl('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: 'currentColor', 'stroke-width': 6, 'stroke-linecap': 'round' }),
        svgEl('circle', { cx: ax, cy: ay, r: 5, fill: 'currentColor' }),
        svgEl('circle', { cx: bx, cy: by, r: 5, fill: 'currentColor' })
      );
      svg.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const rect = svg.getBoundingClientRect();
        const px = ((e.clientX - rect.left) / rect.width) * 400;
        const py = ((e.clientY - rect.top) / rect.height) * 260;
        const vx = bx - ax;
        const vy = by - ay;
        const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
        const err = Math.abs(t - ch.ratio) * 100;
        submitScore(err, `${err.toFixed(1)}% off`);
      });
      wrap.appendChild(svg);
      stage.append(el('div', { class: 'setting-desc', style: 'margin-bottom:8px;font-weight:800;', text: `${activeName}: ${ch.label}` }), wrap);
    } else if (ch.kind === 'balance') {
      const wrap = el('div', { class: 'split-canvas-wrap', style: 'max-height:240px;' });
      const svg = svgEl('svg', { viewBox: '0 0 400 240', class: 'split-svg' });
      const beamY = 155;
      svg.appendChild(svgEl('rect', { x: 45, y: beamY - 5, width: 310, height: 10, rx: 5, fill: 'currentColor' }));
      for (const b of ch.blocks) {
        const bx = 45 + b.pos * 310;
        const sz = 22 + b.mass * 3.2;
        svg.appendChild(svgEl('rect', { x: bx - sz / 2, y: beamY - 5 - sz, width: sz, height: sz, rx: 5, fill: b.color, stroke: '#fff', 'stroke-width': 2 }));
        const t = svgEl('text', { x: bx, y: beamY - 5 - sz / 2 + 4, 'text-anchor': 'middle', fill: '#fff', 'font-size': 12, 'font-weight': 900 });
        t.textContent = String(b.mass);
        svg.appendChild(t);
      }
      svg.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const rect = svg.getBoundingClientRect();
        const sx = ((e.clientX - rect.left) / rect.width) * 400;
        const userPos = Math.max(0, Math.min(1, (sx - 45) / 310));
        const err = Math.abs(userPos - ch.com) * 100;
        submitScore(err, `${err.toFixed(1)}% off`);
      });
      wrap.appendChild(svg);
      stage.append(el('div', { class: 'setting-desc', style: 'margin-bottom:8px;font-weight:800;', text: `${activeName}: ${ch.label}` }), wrap);
    } else {
      const shownAt = performance.now();
      const pick = (side) => {
        const ms = Math.round(performance.now() - shownAt);
        const ok = side === ch.pair.winner;
        submitScore(ok ? ms : 9999, ok ? `${ms} ms` : 'Wrong');
      };
      stage.append(
        el('div', { class: 'setting-desc', style: 'margin-bottom:8px;font-weight:800;', text: `${activeName}: Tap LARGER shape` }),
        el('div', { class: 'bigger-grid' }, [
          el('button', { type: 'button', class: 'bigger-card', onPointerdown: (e) => { e.preventDefault(); pick('left'); } }, [renderShapeSvg(ch.pair.left, '#3B6EF5')]),
          el('button', { type: 'button', class: 'bigger-card', onPointerdown: (e) => { e.preventDefault(); pick('right'); } }, [renderShapeSvg(ch.pair.right, '#F25F4C')]),
        ])
      );
    }
  };

  const showMatchSummary = ({ p1Name, p2Name, matchSet, p1Scores, p2Scores }) => {
    hudPill.textContent = 'Final Score';
    let p1Wins = 0;
    let p2Wins = 0;

    const rows = matchSet.map((ch, idx) => {
      const a = p1Scores[idx];
      const b = p2Scores[idx];
      let tag = 'Tie';
      if (a.errVal < b.errVal - 0.001) { p1Wins++; tag = `${p1Name}`; }
      else if (b.errVal < a.errVal - 0.001) { p2Wins++; tag = `${p2Name}`; }
      return el('div', { class: 'daily-round-row' }, [
        el('span', { class: 'daily-round-label', text: `R${idx + 1} ${ch.kind}` }),
        el('span', { class: 'mono', text: `${a.displayText} vs ${b.displayText}` }),
        el('span', { class: 'pill pill-accent', text: tag }),
      ]);
    });

    const winnerHeadline = p1Wins === p2Wins
      ? `Draw (${p1Wins}–${p2Wins})!`
      : `${p1Wins > p2Wins ? p1Name : p2Name} Wins (${Math.max(p1Wins, p2Wins)}–${Math.min(p1Wins, p2Wins)})!`;

    recordDuelResult(p1Wins > p2Wins);
    playNewPbFanfare();
    launchConfetti(stage, { count: 34 });

    stage.innerHTML = '';
    stage.appendChild(el('div', { class: 'result-card anim-pop' }, [
      el('span', { class: 'badge-pb', text: '1v1 Match Complete' }),
      el('div', { class: 'result-headline', text: winnerHeadline }),
      el('div', { class: 'daily-round-list' }, rows),
      el('div', { class: 'result-actions' }, [
        el('button', { type: 'button', class: 'btn btn-primary btn-lg', text: 'Rematch', onClick: showSetup }),
        el('button', { type: 'button', class: 'btn btn-secondary btn-lg', text: 'Back to Arcade', onClick: onBackHome }),
      ]),
    ]));
  };

  showSetup();
  return cleanup;
}
