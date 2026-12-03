/**
 * Accessible modal dialogs.
 *
 *   const { el, close, closed } = openModal({
 *     title: 'Add doctor',
 *     description: 'New doctors start as available.',   // optional, under the title
 *     body: html`<form id="doc-form" class="stack">…</form>`,  // SafeHtml/string or a DOM Node
 *     size: 'md',                                          // 'sm' | 'md' | 'lg'
 *     actions: [
 *       { label: 'Cancel', variant: 'ghost' },             // no onClick → just closes
 *       { label: 'Add doctor', variant: 'primary', icon: 'plus', type: 'submit', form: 'doc-form',
 *         onClick: async ({ close, el, button }) => { await api.doctors.create(…); } },
 *     ],
 *     onClose: (result) => {},
 *   });
 *
 * A `type: 'submit'` action runs native form validation (reportValidity) on its `form` (or the
 * first form in the body) before onClick; pressing Enter in that form triggers the same action.
 * Action onClick may be async: the button shows a spinner (aria-busy) while it runs.
 * Return `false` to keep the modal open; throwing keeps it open and shows a toast.
 * Esc, the close button and clicking the backdrop close the modal (unless dismissible: false).
 * Focus is trapped inside and restored to the previously focused element on close.
 *
 *   if (await confirmDialog({ title: 'Cancel appointment?', message: '…', confirmLabel: 'Cancel appointment', tone: 'danger' })) …
 */
import { html } from '../core/utils.js';
import { icon } from './icons.js';
import { toast } from './toast.js';

const stack = [];
let uid = 0;

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function modalRoot() {
  let el = document.getElementById('modal-root');
  if (!el) {
    el = document.createElement('div');
    el.id = 'modal-root';
    document.body.append(el);
  }
  return el;
}

export function getFocusable(container) {
  return Array.from(container.querySelectorAll(FOCUSABLE)).filter(
    (n) => n.offsetParent !== null || n === document.activeElement,
  );
}

/** Keep Tab / Shift+Tab inside `container`. Returns a remover. Shared with drawer.js. */
export function trapFocus(container) {
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const items = getFocusable(container);
    if (!items.length) {
      e.preventDefault();
      container.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !container.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  container.addEventListener('keydown', onKey);
  return () => container.removeEventListener('keydown', onKey);
}

function onGlobalKey(e) {
  if (e.key !== 'Escape' || !stack.length) return;
  const top = stack[stack.length - 1];
  if (top.dismissible) {
    e.preventDefault();
    e.stopPropagation();
    top.close(null);
  }
}

function renderActions(actions) {
  if (!actions) return '';
  if (!Array.isArray(actions)) return actions; // pre-rendered html
  return actions.map(
    (a, i) => html`<button type="${a.type || 'button'}" class="btn btn-${a.variant || 'secondary'}"
        data-action-index="${i}" ${a.form ? html`form="${a.form}"` : ''} ${a.autofocus ? 'data-autofocus' : ''}
        ${a.disabled ? 'disabled' : ''}>${a.icon ? icon(a.icon, { size: 16 }) : ''}<span>${a.label}</span></button>`,
  );
}

/**
 * @returns {{ el: HTMLElement, body: HTMLElement, close: (result?: any) => void, closed: Promise<any>,
 *             setDismissible: (v: boolean) => void }}
 */
export function openModal({
  title = '',
  description = '',
  body = '',
  actions = null,
  size = 'md',
  dismissible = true,
  onClose = null,
  className = '',
} = {}) {
  const id = `modal-${++uid}`;
  const previouslyFocused = document.activeElement;

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = html`
    <div class="modal modal-${size} ${className}" role="dialog" aria-modal="true"
         ${title ? html`aria-labelledby="${id}-title"` : ''} ${description ? html`aria-describedby="${id}-desc"` : ''} tabindex="-1">
      ${title || dismissible
        ? html`<header class="modal-header">
            <div class="modal-heading">
              ${title ? html`<h2 class="modal-title" id="${id}-title">${title}</h2>` : ''}
              ${description ? html`<p class="modal-description" id="${id}-desc">${description}</p>` : ''}
            </div>
            ${dismissible ? html`<button type="button" class="btn btn-ghost btn-icon btn-sm modal-close" aria-label="Close dialog">${icon('x', { size: 18 })}</button>` : ''}
          </header>`
        : ''}
      <div class="modal-body"></div>
      ${actions ? html`<footer class="modal-footer">${renderActions(actions)}</footer>` : ''}
    </div>`;

  const dialog = overlay.querySelector('.modal');
  const bodyEl = overlay.querySelector('.modal-body');
  if (body instanceof Node) bodyEl.append(body);
  else bodyEl.innerHTML = body ?? '';

  let resolveClosed;
  const closed = new Promise((r) => {
    resolveClosed = r;
  });
  let isClosed = false;
  const releaseTrap = trapFocus(dialog);

  const entry = { dismissible, close: null };

  function close(result = null) {
    if (isClosed) return;
    isClosed = true;
    releaseTrap();
    const idx = stack.indexOf(entry);
    if (idx >= 0) stack.splice(idx, 1);
    if (!stack.length) {
      document.removeEventListener('keydown', onGlobalKey, true);
      document.documentElement.classList.remove('has-modal');
    }
    const finish = () => {
      overlay.remove();
      if (previouslyFocused && typeof previouslyFocused.focus === 'function' && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
    if (reducedMotion()) finish();
    else {
      overlay.classList.add('is-closing');
      setTimeout(finish, 160);
    }
    try {
      onClose?.(result);
    } finally {
      resolveClosed(result);
    }
  }
  entry.close = close;

  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay && entry.dismissible) overlay.dataset.downOnBackdrop = '1';
  });
  overlay.addEventListener('click', (e) => {
    const downOnBackdrop = overlay.dataset.downOnBackdrop === '1';
    delete overlay.dataset.downOnBackdrop;
    if (e.target === overlay && downOnBackdrop && entry.dismissible) close(null);
  });
  overlay.querySelector('.modal-close')?.addEventListener('click', () => close(null));

  if (Array.isArray(actions)) {
    overlay.querySelectorAll('[data-action-index]').forEach((btn) => {
      const action = actions[Number(btn.dataset.actionIndex)];
      btn.addEventListener('click', async (e) => {
        if (action.type === 'submit') {
          // Native validation first; the action's onClick replaces the native submit.
          e.preventDefault();
          const form = action.form ? document.getElementById(action.form) : bodyEl.querySelector('form');
          if (form && !form.reportValidity()) return;
        }
        if (!action.onClick) {
          close(action.value ?? action.label);
          return;
        }
        if (btn.getAttribute('aria-busy') === 'true') return;
        btn.setAttribute('aria-busy', 'true');
        btn.disabled = true;
        try {
          const result = await action.onClick({ close, el: dialog, body: bodyEl, button: btn, event: e });
          if (result !== false) close(result === undefined ? action.value ?? true : result);
        } catch (err) {
          console.error(err);
          toast.error(err?.message || 'Something went wrong.');
        } finally {
          btn.removeAttribute('aria-busy');
          btn.disabled = false;
        }
      });
    });
  }

  // Enter inside a form in the body must never reload the page: route it to the submit action.
  bodyEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const submitBtn = overlay.querySelector('.modal-footer button[type="submit"]');
    if (submitBtn && !submitBtn.disabled) submitBtn.click();
  });

  modalRoot().append(overlay);
  stack.push(entry);
  if (stack.length === 1) document.addEventListener('keydown', onGlobalKey, true);
  document.documentElement.classList.add('has-modal');

  // initial focus: [data-autofocus] → first field in body → first focusable → dialog
  requestAnimationFrame(() => {
    const target =
      dialog.querySelector('[data-autofocus], [autofocus]') ||
      bodyEl.querySelector('input:not([type="hidden"]):not([disabled]), select, textarea') ||
      getFocusable(dialog).find((n) => !n.classList.contains('modal-close')) ||
      dialog;
    target.focus({ preventScroll: true });
  });

  return {
    el: dialog,
    body: bodyEl,
    close,
    closed,
    setDismissible(v) {
      entry.dismissible = !!v;
      const btn = overlay.querySelector('.modal-close');
      if (btn) btn.disabled = !v;
    },
  };
}

/** Close every open modal (used by main.js on navigation). Pending promises resolve with null. */
export function closeAllModals() {
  [...stack].reverse().forEach((entry) => entry.close(null));
}

/**
 * Promise-based confirmation.
 * @param {{ title?: string, message?: string, confirmLabel?: string, cancelLabel?: string,
 *           tone?: 'primary'|'danger'|'success' }} opts
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
} = {}) {
  const toneIcon = tone === 'danger' ? 'alert-triangle' : tone === 'success' ? 'check-circle' : 'info';
  const { closed } = openModal({
    size: 'sm',
    className: `confirm-dialog confirm-${tone}`,
    body: html`<div class="confirm-layout">
        <span class="confirm-icon">${icon(toneIcon, { size: 22 })}</span>
        <div>
          <h2 class="modal-title">${title}</h2>
          ${message ? html`<p class="confirm-message">${message}</p>` : ''}
        </div>
      </div>`,
    dismissible: true,
    actions: [
      { label: cancelLabel, variant: 'ghost', value: false },
      { label: confirmLabel, variant: tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'primary', value: true, autofocus: true },
    ],
  });
  return closed.then((v) => v === true);
}
