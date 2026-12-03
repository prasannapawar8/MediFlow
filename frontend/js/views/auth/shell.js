/**
 * Shared full-screen layout for the auth screens (login, signup, setup, change-password):
 * a calm brand panel on the left (logo, hospital name, three value lines, a small live-queue
 * illustration) and the form card on the right. Below 900 px the brand panel collapses into
 * a slim header band. Styles: css/views/auth.css (.auth- prefix).
 *
 *   el.innerHTML = authLayout({ screen: 'login', title: 'Sign in', subtitle: '…', body: html`<form…>` });
 *   const cleanup = mountAuthChrome(el);     // theme toggle + illustration timer; call on unmount
 */
import { html } from '../../core/utils.js';
import { emit, on } from '../../core/store.js';
import { getConfig, hospitalName } from '../../core/session.js';
import { deptStyle } from '../../core/departments.js';
import { reducedMotion } from '../../core/motion.js';
import { splitFlap } from '../../core/split-flap.js';
import { icon } from '../../components/icons.js';

const LOGO = html`<svg class="auth-logo-mark" viewBox="0 0 32 32" width="34" height="34" aria-hidden="true">
    <rect width="32" height="32" rx="9" fill="currentColor"/>
    <path d="M16 9.5v13M9.5 16h13" stroke="#fff" stroke-width="7" stroke-linecap="round"/>
    <path d="M7.5 16h4l1.8-3.2 2.9 6.4 2.3-4.6 1.3 1.4h4.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

const VALUES = [
  { icon: 'list-ordered', title: 'Live queues', text: 'Every department, on every desk and the waiting-room screen.' },
  { icon: 'ticket', title: 'One counter', text: 'Tokens, payments and appointments in a single flow.' },
  { icon: 'timer', title: 'Honest waits', text: 'Estimates patients can plan around, updated as the queue moves.' },
];

const SETUP_STEPS = [
  { icon: 'building', title: 'Name your hospital', text: 'Shown on tokens, receipts and the display board.' },
  { icon: 'shield-check', title: 'Create the administrator', text: 'The first account manages staff and settings.' },
  { icon: 'users', title: 'Bring in your team', text: 'Add staff or let them request an account to approve.' },
];

/** The illustrative board: plausible tokens, never real data (the screen is public). */
const BOARD = [
  { dept: 'Cardiology', token: 14, room: 'Room 3' },
  { dept: 'Pediatrics', token: 21, room: 'Room 6' },
  { dept: 'ENT', token: 9, room: 'Room 2' },
];

const tokenText = (n) => `T${String(n).padStart(3, '0')}`;

function brandPanel(variant) {
  const cfg = getConfig();
  const items = variant === 'setup' ? SETUP_STEPS : VALUES;
  const named = cfg && cfg.hospital_name && !(variant === 'setup' && cfg.needs_setup);
  return html`<aside class="auth-brand" aria-label="About MediFlow">
      <div class="auth-brand-glow" aria-hidden="true"></div>
      <div class="auth-brand-inner">
        <div class="auth-logo">
          ${LOGO}
          <span class="auth-logo-text">
            <span class="auth-logo-name">MediFlow</span>
            <span class="auth-logo-hospital" data-hospital>${named ? hospitalName() : 'Hospital front desk'}</span>
          </span>
        </div>

        <div class="auth-brand-body">
          <p class="auth-headline">${variant === 'setup' ? html`Set up your front desk<span class="auth-headline-soft"> in a minute.</span>` : html`The front desk,<span class="auth-headline-soft"> in calm flow.</span>`}</p>
          <ol class="auth-values${variant === 'setup' ? ' is-steps' : ''}">
            ${items.map((v, i) => html`<li class="auth-value">
                <span class="auth-value-icon" aria-hidden="true">${variant === 'setup' ? html`<span class="auth-step-num">${i + 1}</span>` : icon(v.icon, { size: 18 })}</span>
                <span><strong>${v.title}</strong><span class="auth-value-text">${v.text}</span></span>
              </li>`)}
          </ol>
        </div>

        ${variant === 'setup'
          ? ''
          : html`<div class="auth-board" aria-hidden="true">
              <div class="auth-board-head"><span class="live-dot"></span><span>Now serving</span><span class="auth-board-sample">Sample</span></div>
              <ul class="auth-board-rows">
                ${BOARD.map((b, i) => html`<li class="auth-board-row" style="${deptStyle(b.dept)}" data-row="${i}">
                    <span class="auth-board-dot"></span>
                    <span class="auth-board-dept">${b.dept}</span>
                    <span class="auth-board-room">${b.room}</span>
                    <span class="auth-board-token" data-token>${tokenText(b.token)}</span>
                  </li>`)}
              </ul>
            </div>`}

        <p class="auth-brand-foot">${icon('shield-check', { size: 14 })}<span>Patient data stays on your hospital’s own server${cfg?.version ? html` · v${cfg.version}` : ''}</span></p>
      </div>
    </aside>`;
}

/**
 * @param {{ screen: string, title: string, subtitle?: any, body: any, below?: any, brand?: 'default'|'setup', wide?: boolean }} o
 */
export function authLayout({ screen, title, subtitle = '', body, below = '', brand = 'default', wide = false }) {
  return html`<div class="auth" data-auth-screen="${screen}">
      ${brandPanel(brand)}
      <div class="auth-main">
        <div class="auth-topline">
          <a class="auth-display-link" href="#/display">${icon('monitor', { size: 15 })}<span>Waiting-room display</span></a>
          <button type="button" class="btn btn-ghost btn-icon auth-theme" data-auth-theme aria-label="Toggle theme"></button>
        </div>
        <div class="auth-center">
          <div class="auth-card${wide ? ' is-wide' : ''}" data-auth-card>
            <header class="auth-card-head">
              <h1 class="auth-title" id="auth-title" tabindex="-1">${title}</h1>
              ${subtitle ? html`<p class="auth-subtitle">${subtitle}</p>` : ''}
            </header>
            <div data-auth-body>${body}</div>
          </div>
          ${below ? html`<div class="auth-below">${below}</div>` : ''}
        </div>
      </div>
    </div>`;
}

function renderThemeButton(btn) {
  const dark = document.documentElement.dataset.theme === 'dark';
  btn.innerHTML = icon(dark ? 'sun' : 'moon', { size: 18 });
  const label = `Switch to ${dark ? 'light' : 'dark'} theme`;
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

/** Theme toggle + the sample board's slow token advance. Returns a cleanup function. */
export function mountAuthChrome(el) {
  const offs = [];
  const btn = el.querySelector('[data-auth-theme]');
  if (btn) {
    renderThemeButton(btn);
    btn.addEventListener('click', () => emit('theme:toggle', { origin: btn }));
    offs.push(on('theme:changed', () => renderThemeButton(btn)));
  }

  // The illustration advances one queue every few seconds: a "live" indicator, kept quiet.
  let timer = 0;
  const rows = [...el.querySelectorAll('.auth-board-row')];
  if (rows.length && !reducedMotion()) {
    const tokens = BOARD.map((b) => b.token);
    let i = 0;
    timer = window.setInterval(() => {
      if (document.hidden) return;
      const row = rows[i % rows.length];
      const idx = Number(row.dataset.row);
      const from = tokenText(tokens[idx]);
      tokens[idx] += 1 + (i % 2);
      const tokEl = row.querySelector('[data-token]');
      splitFlap(tokEl, tokenText(tokens[idx]), { from, step: 55, duration: 420 });
      row.classList.remove('is-advanced');
      void row.offsetWidth;
      row.classList.add('is-advanced');
      i += 1;
    }, 3600);
  }

  return () => {
    offs.forEach((off) => off());
    window.clearInterval(timer);
  };
}

/** Accept only in-app hashes for ?next= (never another site, never an auth screen). */
export function safeNext(next) {
  const s = String(next || '').trim();
  if (!s.startsWith('#/')) return '';
  if (/^#\/(login|signup|setup|change-password)(\?|\/|$)/.test(s)) return '';
  return s.slice(1);
}

/**
 * Inline notice inside the card (server messages are shown as-is).
 * tone: 'danger' | 'warning' | 'info' | 'success'
 */
export function noticeHtml({ tone = 'danger', title = '', message = '', iconName = '' }) {
  const ic = iconName || { danger: 'alert-circle', warning: 'alert-triangle', success: 'check-circle', info: 'info' }[tone];
  return html`<div class="notice notice-${tone} auth-notice" role="${tone === 'danger' ? 'alert' : 'status'}">
      ${icon(ic, { size: 18 })}
      <div class="auth-notice-body">${title ? html`<p class="auth-notice-title">${title}</p>` : ''}<p>${message}</p></div>
    </div>`;
}
