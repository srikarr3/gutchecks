import { loadState } from './storage.js';

let sharedCtx = null;

export function getSharedAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedCtx) {
    try {
      sharedCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function isSoundEnabled() {
  const s = loadState();
  return Boolean(s.settings?.sound);
}

function playTone(freq, startOffsetSec, durationSec, gainPeak = 0.12, type = 'sine') {
  if (!isSoundEnabled()) return;
  const ctx = getSharedAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime + startOffsetSec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  } catch {
    // Ignore audio errors
  }
}

export function playTapPop() {
  playTone(520, 0, 0.055, 0.08, 'triangle');
}

export function playRankSound(tier) {
  if (tier === 'atomic') {
    playTone(587.33, 0, 0.14, 0.11, 'triangle');
    playTone(880, 0.07, 0.18, 0.11, 'triangle');
    playTone(1174.66, 0.14, 0.28, 0.12, 'sine');
  } else if (tier === 'swiss') {
    playTone(523.25, 0, 0.12, 0.1, 'triangle');
    playTone(783.99, 0.07, 0.2, 0.1, 'sine');
  } else if (tier === 'quartz') {
    playTone(440, 0, 0.12, 0.08, 'triangle');
    playTone(554.37, 0.06, 0.14, 0.08, 'sine');
  } else {
    playTone(329.63, 0, 0.14, 0.07, 'sine');
  }
}

export function playNewPbFanfare() {
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, idx) => {
    playTone(f, idx * 0.065, 0.22, 0.1, 'triangle');
  });
}
