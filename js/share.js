import { getDayNumber } from './random.js';

export function buildGameShareText({
  gameName,
  mode,
  emojis = [],
  summary = '',
  biasNote = '',
  dayNumber = getDayNumber(),
}) {
  const parts = [];
  if (mode === 'classic' || mode === 'daily') {
    const grid = emojis.join('');
    parts.push(`GUT CHECK #${dayNumber} IST | ${gameName} (Classic)${grid ? ' ' + grid : ''}`);
  } else {
    parts.push(`GUT CHECK | ${gameName} (Endless)${emojis.length ? ' ' + emojis.join('') : ''}`);
  }
  if (summary) parts.push(summary);
  if (biasNote) parts.push(biasNote);
  return parts.join(' | ');
}

export function buildDailyOverviewShareText(state, gamesMeta, todayKey) {
  const dayNumber = getDayNumber();
  const lines = [`GUT CHECK #${dayNumber} IST — Classic Arcade`];
  for (const meta of gamesMeta) {
    const rec = state.games[meta.id]?.dailyCompletions?.[todayKey];
    if (rec) {
      const grid = (rec.emojis || []).join('');
      lines.push(`${meta.shortName}: ${grid} (${rec.summary})`);
    } else {
      lines.push(`${meta.shortName}: ⬜⬜⬜⬜⬜`);
    }
  }
  return lines.join('\n');
}

export async function copyShareText(text, { onFallback } = {}) {
  // 1. Modern Clipboard API
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: 'clipboard' };
    } catch {
      // Fall through to legacy fallback
    }
  }

  // 2. Legacy textarea + execCommand fallback
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    document.body.removeChild(ta);
    if (copied) {
      return { ok: true, method: 'execCommand' };
    }
  } catch {
    // Fall through to manual modal
  }

  // 3. UI Modal fallback
  if (typeof onFallback === 'function') {
    onFallback(text);
  }
  return { ok: false, method: 'manual' };
}
