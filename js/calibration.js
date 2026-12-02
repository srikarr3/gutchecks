import { el } from './engine.js';
import { loadState, updateState } from './storage.js';
import { showToast } from './toast.js';

export function computeMedian(values) {
  if (!values || values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

export function openCalibrationModal({ modalRoot, onUpdated }) {
  modalRoot.innerHTML = '';

  const TOTAL_TRIALS = 10;
  let samples = [];
  let phase = 'idle'; // 'idle' | 'waiting' | 'lit' | 'early' | 'done'
  let timerId = null;
  let flashShownAt = 0;

  const close = () => {
    if (timerId) clearTimeout(timerId);
    modalRoot.innerHTML = '';
    if (typeof onUpdated === 'function') onUpdated();
  };

  const state = loadState();

  const statusText = el('div', { class: 'cal-status-title', text: 'Tap 10 flashes to measure your input latency' });
  const subText = el('div', { class: 'setting-desc', text: 'Press Start below, then tap the pad the instant it flashes green.' });
  const pad = el('button', { type: 'button', class: 'cal-flash-pad' }, [statusText, subText]);

  const progressText = el('div', { class: 'pill', text: `0 / ${TOTAL_TRIALS} taps` });
  const resultNote = el('div', { class: 'setting-desc' });

  const compToggle = el('input', {
    type: 'checkbox',
    checked: state.settings.useCalibration ? 'checked' : null,
  });

  const refreshResultNote = (s) => {
    const med = s.calibration.medianMs;
    if (typeof med === 'number') {
      resultNote.textContent = `Saved median latency: ${Math.round(med)} ms (${s.calibration.samples.length} samples).`;
    } else {
      resultNote.textContent = 'No calibration saved yet.';
    }
  };
  refreshResultNote(state);

  compToggle.addEventListener('change', () => {
    updateState((s) => {
      s.settings.useCalibration = compToggle.checked;
    });
    if (typeof onUpdated === 'function') onUpdated();
  });

  const scheduleNextFlash = () => {
    if (timerId) clearTimeout(timerId);
    phase = 'waiting';
    pad.className = 'cal-flash-pad';
    statusText.textContent = `Trial ${samples.length + 1} of ${TOTAL_TRIALS} — Wait for green…`;
    subText.textContent = 'Do not tap yet.';
    const delay = 850 + Math.random() * 1450;
    timerId = setTimeout(() => {
      phase = 'lit';
      pad.className = 'cal-flash-pad is-lit';
      statusText.textContent = 'TAP NOW!';
      subText.textContent = '';
      flashShownAt = performance.now();
    }, delay);
  };

  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const now = performance.now();

    if (phase === 'idle' || phase === 'done') {
      samples = [];
      progressText.textContent = `0 / ${TOTAL_TRIALS} taps`;
      scheduleNextFlash();
      return;
    }

    if (phase === 'waiting') {
      if (timerId) clearTimeout(timerId);
      phase = 'early';
      pad.className = 'cal-flash-pad is-early';
      statusText.textContent = 'Too early!';
      subText.textContent = 'Retrying this trial…';
      timerId = setTimeout(scheduleNextFlash, 900);
      return;
    }

    if (phase === 'lit') {
      const latency = Math.max(0, now - flashShownAt);
      samples.push(latency);
      progressText.textContent = `${samples.length} / ${TOTAL_TRIALS} taps (${Math.round(latency)} ms)`;

      if (samples.length >= TOTAL_TRIALS) {
        phase = 'done';
        const median = computeMedian(samples);
        const updated = updateState((s) => {
          s.calibration = {
            medianMs: Math.round(median * 10) / 10,
            samples: samples.map((v) => Math.round(v * 10) / 10),
            updatedAt: new Date().toISOString(),
          };
          s.settings.useCalibration = true;
        });
        compToggle.checked = true;
        refreshResultNote(updated);
        pad.className = 'cal-flash-pad';
        statusText.textContent = `Median Latency: ${Math.round(median)} ms`;
        subText.textContent = 'Compensation enabled! Tap pad to recalibrate anytime.';
        showToast(`Calibration saved (${Math.round(median)} ms)`, { tone: 'success' });
        if (typeof onUpdated === 'function') onUpdated();
      } else {
        scheduleNextFlash();
      }
    }
  });

  const backdrop = el('div', {
    class: 'modal-backdrop',
    onClick: (e) => {
      if (e.target === backdrop) close();
    },
  }, [
    el('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Latency Calibration' }, [
      el('div', { class: 'modal-header' }, [
        el('h2', { class: 'modal-title', text: 'Input Latency Calibration' }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Close', onClick: close }),
      ]),
      el('p', {
        class: 'setting-desc',
        text: 'Measures your device + reaction offset over 10 flashes. When enabled, timing games subtract your median offset.',
      }),
      el('div', { style: 'margin-top: 10px; display:flex; justify-content:space-between; align-items:center;' }, [
        progressText,
        el('button', {
          type: 'button',
          class: 'btn btn-secondary btn-sm',
          text: 'Start 10-Tap Test',
          onClick: () => {
            samples = [];
            progressText.textContent = `0 / ${TOTAL_TRIALS} taps`;
            scheduleNextFlash();
          },
        }),
      ]),
      pad,
      resultNote,
      el('label', { class: 'setting-row', style: 'cursor:pointer; margin-top:8px;' }, [
        el('div', {}, [
          el('div', { class: 'setting-title', text: 'Apply latency compensation' }),
          el('div', { class: 'setting-desc', text: 'Used in Feel the Time and Beat Keeper.' }),
        ]),
        compToggle,
      ]),
    ]),
  ]);

  modalRoot.appendChild(backdrop);
}
