import { el } from './engine.js';
import { loadState, updateState } from './storage.js';
import { validatePlayerName } from './challenge.js';
import { buildInviteShareText, copyShareText } from './share.js';
import { showToast } from './toast.js';

export function openNamePromptModal({
  modalRoot,
  title = 'Enter Your Name',
  subtitle = 'Used on your challenge links and friend invites.',
  confirmLabel = 'Save & Continue',
  initialValue = undefined,
  placeholder = 'e.g. Srikar',
  disallowName = '',
  onConfirm,
}) {
  modalRoot.innerHTML = '';
  const state = loadState();
  const close = () => { modalRoot.innerHTML = ''; };
  const startVal = initialValue !== undefined ? initialValue : (state.settings.playerName || '');

  const input = el('input', {
    type: 'text',
    class: 'name-input name-input-full',
    maxlength: '18',
    placeholder,
    value: startVal,
    autocomplete: 'nickname',
    'aria-label': 'Your name',
  });

  const hint = el('div', {
    class: 'setting-desc',
    style: 'margin-top:6px;',
    text: '2–18 characters: letters, numbers, spaces, hyphens (-), or underscores (_).',
  });

  const errorEl = el('div', { class: 'form-error', text: '' });

  const submitBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-lg',
    text: confirmLabel,
  });

  const checkDistinct = (res) => {
    if (res.valid && disallowName && res.cleaned.toLowerCase() === disallowName.trim().toLowerCase()) {
      return {
        valid: false,
        cleaned: res.cleaned,
        error: `Pick a distinct name from ${disallowName} (e.g. ${res.cleaned} 2).`,
      };
    }
    return res;
  };

  const validateLive = () => {
    const res = checkDistinct(validatePlayerName(input.value));
    if (!input.value.trim()) {
      errorEl.textContent = '';
      return res;
    }
    errorEl.textContent = res.valid ? '' : res.error;
    return res;
  };

  input.addEventListener('input', validateLive);

  const handleConfirm = () => {
    const res = checkDistinct(validatePlayerName(input.value));
    if (!res.valid) {
      errorEl.textContent = res.error;
      input.focus();
      return;
    }
    updateState((s) => {
      s.settings.playerName = res.cleaned;
    });
    close();
    if (typeof onConfirm === 'function') {
      onConfirm(res.cleaned);
    }
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleConfirm();
    }
  });
  submitBtn.addEventListener('click', handleConfirm);

  const backdrop = el('div', {
    class: 'modal-backdrop',
    onClick: (e) => { if (e.target === backdrop) close(); },
  }, [
    el('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, [
      el('div', { class: 'modal-header' }, [
        el('h2', { class: 'modal-title', text: title }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Close', onClick: close }),
      ]),
      el('p', { class: 'setting-desc', style: 'margin-bottom:12px;', text: subtitle }),
      input,
      hint,
      errorEl,
      el('div', { style: 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px;' }, [
        el('button', { type: 'button', class: 'btn btn-ghost btn-md', text: 'Cancel', onClick: close }),
        submitBtn,
      ]),
    ]),
  ]);

  modalRoot.appendChild(backdrop);
  setTimeout(() => input.focus(), 20);
}

export function openInviteModal({ modalRoot, rating = 0, onShareFallback, onUpdated }) {
  modalRoot.innerHTML = '';
  const state = loadState();
  const close = () => { modalRoot.innerHTML = ''; };

  let target = 'arcade';
  const targets = [
    { id: 'arcade', label: 'Full Arcade' },
    { id: 'classic', label: 'Today’s Classic' },
    { id: 'sprint', label: '60s Gut Sprint' },
  ];

  const input = el('input', {
    type: 'text',
    class: 'name-input name-input-full',
    maxlength: '18',
    placeholder: 'Enter your name (required)',
    value: state.settings.playerName || '',
    autocomplete: 'nickname',
    'aria-label': 'Your name for invite',
  });

  const errorEl = el('div', { class: 'form-error', text: '' });
  const previewEl = el('pre', { class: 'invite-preview mono' });

  const syncPreview = () => {
    const check = validatePlayerName(input.value);
    const display = check.valid ? check.cleaned : '<Your Name>';
    previewEl.textContent = buildInviteShareText({
      senderName: display,
      rating,
      target,
    });
    if (input.value.trim().length > 0 && !check.valid) {
      errorEl.textContent = check.error;
    } else {
      errorEl.textContent = '';
    }
  };

  const targetBtns = targets.map((t) => {
    const btn = el('button', {
      type: 'button',
      class: `level-chip ${t.id === target ? 'is-active' : ''}`,
      text: t.label,
    });
    btn.addEventListener('click', () => {
      target = t.id;
      targetBtns.forEach((b, idx) => b.classList.toggle('is-active', targets[idx].id === target));
      syncPreview();
    });
    return btn;
  });

  input.addEventListener('input', syncPreview);
  syncPreview();

  const copyBtn = el('button', {
    type: 'button',
    class: 'btn btn-primary btn-lg',
    text: 'Copy Invite',
  });

  const getValidatedAndSave = () => {
    const res = validatePlayerName(input.value);
    if (!res.valid) {
      errorEl.textContent = res.error;
      input.focus();
      return null;
    }
    updateState((s) => {
      s.settings.playerName = res.cleaned;
    });
    if (typeof onUpdated === 'function') onUpdated();
    return res.cleaned;
  };

  copyBtn.addEventListener('click', async () => {
    const name = getValidatedAndSave();
    if (!name) return;
    const msg = buildInviteShareText({ senderName: name, rating, target });
    const res = await copyShareText(msg, { onFallback: onShareFallback });
    if (res.ok) {
      showToast(`Invite copied as ${name}!`, { tone: 'success' });
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = 'Copy Invite'; }, 1800);
    }
  });

  const nativeShareBtn = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
    ? el('button', {
        type: 'button',
        class: 'btn btn-secondary btn-lg',
        text: 'Share…',
        onClick: async () => {
          const name = getValidatedAndSave();
          if (!name) return;
          const msg = buildInviteShareText({ senderName: name, rating, target });
          try {
            await navigator.share({ title: 'GUT CHECK', text: msg });
          } catch {
            // User dismissed native share sheet
          }
        },
      })
    : null;

  const backdrop = el('div', {
    class: 'modal-backdrop',
    onClick: (e) => { if (e.target === backdrop) close(); },
  }, [
    el('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Invite Friends' }, [
      el('div', { class: 'modal-header' }, [
        el('h2', { class: 'modal-title', text: 'Invite Friends' }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Close', onClick: close }),
      ]),
      el('label', { class: 'metric-label', style: 'display:block;margin-bottom:6px;', text: 'Your Name (2–18 chars, letters/numbers/_/-)' }),
      input,
      errorEl,
      el('div', { style: 'margin-top:14px;' }, [
        el('div', { class: 'metric-label', style: 'margin-bottom:6px;', text: 'Invite Link Mode' }),
        el('div', { class: 'level-strip' }, targetBtns),
      ]),
      el('div', { style: 'margin-top:14px;' }, [
        el('div', { class: 'metric-label', style: 'margin-bottom:6px;', text: 'Message Preview' }),
        previewEl,
      ]),
      el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;' }, [
        copyBtn,
        nativeShareBtn,
      ]),
    ]),
  ]);

  modalRoot.appendChild(backdrop);
  if (!state.settings.playerName) {
    setTimeout(() => input.focus(), 20);
  }
}
