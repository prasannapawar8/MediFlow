/**
 * Toast notifications (bottom-right, stacked, auto-dismiss, pause on hover).
 *
 *   toast.success('Patient registered', { title: 'Token T009' });
 *   toast.error(err.message);                       // ApiError messages are user-ready
 *   toast.info('Copied'); toast.warning('Model not loaded — using heuristic');
 *   const t = toast.show({ tone: 'info', message: '…', duration: 0 }); t.close();  // duration 0 = sticky
 */
import { html } from '../core/utils.js';
import { icon } from './icons.js';

const TONE_ICON = {
  success: 'check-circle',
  error: 'alert-circle',
  warning: 'alert-triangle',
  info: 'info',
};
const DEFAULT_DURATION = { success: 3800, info: 3800, warning: 5000, error: 6000 };
const MAX_VISIBLE = 4;

function region() {
  let el = document.getElementById('toast-region');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast-region';
    el.className = 'toast-region';
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  return el;
}

/**
 * @param {{ tone?: 'success'|'error'|'warning'|'info', title?: string, message: string, duration?: number }} opts
 * @returns {{ el: HTMLElement, close: () => void }}
 */
function show({ tone = 'info', title = '', message = '', duration } = {}) {
  const root = region();
  const el = document.createElement('div');
  el.className = `toast toast-${tone}`;
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  el.innerHTML = html`
    <span class="toast-icon">${icon(TONE_ICON[tone] || 'info', { size: 18 })}</span>
    <div class="toast-content">
      ${title ? html`<p class="toast-title">${title}</p>` : ''}
      <p class="toast-message">${message}</p>
    </div>
    <button type="button" class="toast-close" aria-label="Dismiss notification">${icon('x', { size: 16 })}</button>
    <span class="toast-progress" aria-hidden="true"></span>`;

  const ms = duration ?? DEFAULT_DURATION[tone] ?? 4000;
  let timer = null;
  let remaining = ms;
  let startedAt = 0;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    el.classList.add('is-leaving');
    const done = () => el.remove();
    el.addEventListener('animationend', done, { once: true });
    setTimeout(done, 300);
  };
  const startTimer = () => {
    if (!ms) return;
    startedAt = Date.now();
    timer = setTimeout(close, remaining);
    el.style.setProperty('--toast-remaining', `${remaining}ms`);
    el.classList.remove('is-paused');
  };
  const pauseTimer = () => {
    if (!ms) return;
    clearTimeout(timer);
    remaining = Math.max(400, remaining - (Date.now() - startedAt));
    el.classList.add('is-paused');
  };

  el.querySelector('.toast-close').addEventListener('click', close);
  el.addEventListener('mouseenter', pauseTimer);
  el.addEventListener('mouseleave', startTimer);
  el.addEventListener('focusin', pauseTimer);
  el.addEventListener('focusout', startTimer);

  el.style.setProperty('--toast-duration', `${ms}ms`);
  if (!ms) el.classList.add('is-sticky');
  root.append(el);
  startTimer();

  const toasts = root.querySelectorAll('.toast:not(.is-leaving)');
  if (toasts.length > MAX_VISIBLE) toasts[0].querySelector('.toast-close')?.click();

  return { el, close };
}

const make = (tone) => (message, opts = {}) => show({ ...opts, tone, message });

export const toast = {
  show,
  success: make('success'),
  error: make('error'),
  warning: make('warning'),
  info: make('info'),
};

export default toast;
