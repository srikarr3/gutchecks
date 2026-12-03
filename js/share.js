import { getDayNumber } from './random.js';

export function getShareBaseUrl() {
  if (typeof window !== 'undefined' && window.location && window.location.origin !== 'null') {
    return `${window.location.origin}${window.location.pathname}`;
  }
  return 'https://srikarr3.github.io/gutchecks/';
}

export function buildGameShareText({
  gameName,
  mode,
  emojis = [],
  rankLabel = '',
  headline = '',
  subline = '',
  metrics = [],
  rounds = [],
  summary = '',
  biasNote = '',
  leagueText = '',
  streak = 0,
  dayNumber = getDayNumber(),
  url = getShareBaseUrl(),
}) {
  const isClassic = mode === 'classic' || mode === 'daily';
  const grid = emojis.join('');
  const lines = [];

  if (isClassic) {
    lines.push(`GUT CHECK #${dayNumber} IST — ${gameName} (Classic)`);
    const summaryLine = [grid, summary || headline].filter(Boolean).join(' · ');
    if (summaryLine) lines.push(summaryLine);
    if (Array.isArray(rounds) && rounds.length > 0) {
      for (const r of rounds) {
        lines.push(`• ${r.label}: ${r.value} ${r.emoji || ''}`.trim());
      }
    }
  } else {
    lines.push(`GUT CHECK — ${gameName} (Endless)`);
    const rankPart = [grid, rankLabel].filter(Boolean).join(' ');
    const topLine = [rankPart, headline || summary].filter(Boolean).join(' · ');
    if (topLine) lines.push(topLine);
    if (metrics && metrics.length > 0) {
      lines.push(metrics.map((m) => `${m.label}: ${m.value}`).join(' · '));
    } else if (subline) {
      lines.push(subline);
    }
  }

  if (biasNote) lines.push(biasNote);

  const footerBits = [];
  if (leagueText) footerBits.push(`League: ${leagueText}`);
  if (streak > 0) footerBits.push(isClassic ? `Streak: ${streak}d` : `Run: ${streak}`);
  footerBits.push(`Play: ${url}`);
  lines.push(footerBits.join(' · '));

  return lines.join('\n');
}

export function buildDailyOverviewShareText(state, gamesMeta, todayKey, { rating = null } = {}) {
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
  if (rating !== null) {
    lines.push(`Gut Rating: ${rating} / 1000`);
  }
  lines.push(`Play: ${getShareBaseUrl()}`);
  return lines.join('\n');
}

export function buildInviteShareText({
  senderName,
  rating = 0,
  target = 'arcade',
  dayNumber = getDayNumber(),
  url = getShareBaseUrl(),
}) {
  if (target === 'sprint') {
    return `${senderName} challenged you to a 60s Gut Sprint on GUT CHECK!\nTest your speed & intuition in 60 seconds: ${url}#sprint`;
  }
  if (target === 'classic') {
    return `${senderName} invited you to Today’s Classic #${dayNumber} IST on GUT CHECK!\nSame 5 seeded challenges for everyone: ${url}`;
  }
  const scoreNote = rating > 0 ? `Can you beat my ${rating}/1000 Gut Rating across 8 intuition games?` : 'Test your timing, vision, colour memory & physics in 2 mins!';
  return `${senderName} invited you to GUT CHECK!\n${scoreNote}\nPlay here: ${url}`;
}

export async function copyShareText(text, { onFallback } = {}) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: 'clipboard' };
    } catch {
      // Fall through to legacy fallback
    }
  }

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

  if (typeof onFallback === 'function') {
    onFallback(text);
  }
  return { ok: false, method: 'manual' };
}
