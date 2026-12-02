/**
 * Non-blocking floating toast notification system for GUT CHECK.
 */

let regionEl = null;

function ensureRegion() {
  if (typeof document === 'undefined') return null;
  if (regionEl && document.body.contains(regionEl)) return regionEl;
  regionEl = document.createElement('div');
  regionEl.id = 'toast-region';
  regionEl.className = 'toast-region';
  regionEl.setAttribute('aria-live', 'polite');
  regionEl.setAttribute('aria-atomic', 'false');
  document.body.appendChild(regionEl);
  return regionEl;
}

/**
 * Show a short toast pill.
 * @param {string} message
 * @param {{ tone?: 'info'|'success'|'accent'|'warn', durationMs?: number }} opts
 */
export function showToast(message, { tone = 'info', durationMs = 2400 } = {}) {
  const region = ensureRegion();
  if (!region) return;

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${tone}`;
  toast.setAttribute('role', 'status');
  toast.textContent = message;

  // Keep at most 3 stacked toasts
  while (region.children.length >= 3) {
    region.removeChild(region.firstElementChild);
  }
  region.appendChild(toast);

  const remove = () => {
    toast.classList.add('is-leaving');
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 180);
  };

  setTimeout(remove, durationMs);
}
