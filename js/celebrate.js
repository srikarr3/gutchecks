import { prefersReducedMotion } from './engine.js';

const DEFAULT_COLORS = ['#3B6EF5', '#10B981', '#F59E0B', '#F25F4C', '#8B5CF6'];

/**
 * Lightweight zero-dependency confetti burst inside a stage or viewport.
 */
export function launchConfetti(hostEl, { count = 28, colors = DEFAULT_COLORS } = {}) {
  if (typeof document === 'undefined' || prefersReducedMotion() || !hostEl) return;

  const layer = document.createElement('div');
  layer.className = 'confetti-layer';
  layer.setAttribute('aria-hidden', 'true');

  for (let i = 0; i < count; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
    const dist = 65 + Math.random() * 145;
    const tx = Math.cos(angle) * dist;
    const ty = Math.sin(angle) * dist - 35;
    const rot = Math.round((Math.random() - 0.5) * 540);
    const size = 6 + Math.floor(Math.random() * 6);

    piece.style.backgroundColor = colors[i % colors.length];
    piece.style.width = `${size}px`;
    piece.style.height = `${Math.round(size * 0.7)}px`;
    piece.style.setProperty('--tx', `${tx.toFixed(1)}px`);
    piece.style.setProperty('--ty', `${ty.toFixed(1)}px`);
    piece.style.setProperty('--rot', `${rot}deg`);
    piece.style.animationDelay = `${Math.floor(Math.random() * 90)}ms`;
    layer.appendChild(piece);
  }

  hostEl.appendChild(layer);
  setTimeout(() => {
    if (layer.parentNode) layer.remove();
  }, 1100);
}
