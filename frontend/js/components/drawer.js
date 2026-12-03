/**
 * Side drawer (slides in from the right).
 *
 *   openPatientDrawer('T009');          // fetches the patient and renders details + status timeline
 *   const d = openDrawer({ title: 'Details', body: html`…`, footer: html`…` });  d.setBody(html`…`); d.close();
 *
 * Esc, the close button and the overlay close it. Focus is trapped and restored.
 * Only one drawer is open at a time (opening another replaces it).
 */
import { api } from '../core/api.js';
import { emit } from '../core/store.js';
import { html, formatTime, formatDate, formatMinutes, inr, relativeTime, parseISO } from '../core/utils.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { trapFocus } from './modal.js';
import { statusBadge, priorityBadge, deptChip, tokenTag, skeleton, emptyState, errorState, badge } from './ui.js';
import { collectPayment, methodLabel } from '../core/payment.js';
import { getDepartments } from '../core/store.js';
import { can } from '../core/session.js';

let active = null;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * @param {{ title?: any, subtitle?: any, body?: any, footer?: any, width?: number, onClose?: () => void }} opts
 * @returns {{ el: HTMLElement, close: () => void, setBody: (h) => void, setHeader: (title, subtitle?) => void, setFooter: (h) => void, isOpen: () => boolean }}
 */
export function openDrawer({ title = '', subtitle = '', body = '', footer = '', width = 440, onClose = null } = {}) {
  active?.close();

  const previouslyFocused = document.activeElement;
  const root = document.createElement('div');
  root.className = 'drawer-root';
  root.innerHTML = html`
    <div class="drawer-overlay" data-drawer-close></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabindex="-1" style="--drawer-w: ${width}px">
      <header class="drawer-header">
        <div class="drawer-heading">
          <h2 class="drawer-title" id="drawer-title"></h2>
          <p class="drawer-subtitle"></p>
        </div>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-drawer-close aria-label="Close panel">${icon('x', { size: 18 })}</button>
      </header>
      <div class="drawer-body"></div>
      <footer class="drawer-footer" hidden></footer>
    </aside>`;

  const panel = root.querySelector('.drawer');
  const titleEl = root.querySelector('.drawer-title');
  const subEl = root.querySelector('.drawer-subtitle');
  const bodyEl = root.querySelector('.drawer-body');
  const footerEl = root.querySelector('.drawer-footer');
  const releaseTrap = trapFocus(panel);
  let open = true;

  const api_ = {
    el: panel,
    body: bodyEl,
    setHeader(t, s = '') {
      titleEl.innerHTML = t ?? '';
      subEl.innerHTML = s ?? '';
      subEl.hidden = !s;
    },
    setBody(h) {
      if (h instanceof Node) bodyEl.replaceChildren(h);
      else bodyEl.innerHTML = h ?? '';
    },
    setFooter(h) {
      footerEl.innerHTML = h ?? '';
      footerEl.hidden = !h || !String(h).trim();
    },
    isOpen: () => open,
    close,
  };

  function onKey(e) {
    if (e.key === 'Escape' && !document.querySelector('.modal-overlay')) {
      e.preventDefault();
      close();
    }
  }

  function close() {
    if (!open) return;
    open = false;
    releaseTrap();
    document.removeEventListener('keydown', onKey);
    if (active === api_) active = null;
    const finish = () => {
      root.remove();
      if (previouslyFocused?.focus && document.contains(previouslyFocused)) previouslyFocused.focus({ preventScroll: true });
    };
    if (reducedMotion()) finish();
    else {
      root.classList.add('is-closing');
      setTimeout(finish, 200);
    }
    onClose?.();
  }

  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-drawer-close]')) close();
  });
  document.addEventListener('keydown', onKey);

  api_.setHeader(title, subtitle);
  api_.setBody(body);
  api_.setFooter(footer);
  document.body.append(root);
  requestAnimationFrame(() => panel.focus({ preventScroll: true }));

  active = api_;
  return api_;
}

/** Close the open drawer, if any (used by main.js on navigation). */
export function closeDrawer() {
  active?.close();
}

/* ------------------------------------------------------- patient drawer */

const STEPS = [
  { key: 'registered_at', label: 'Registered', icon: 'user-plus', pending: 'Pending' },
  { key: 'called_at', label: 'Called', icon: 'bell', pending: 'Waiting to be called' },
  { key: 'started_at', label: 'In consultation', icon: 'stethoscope', pending: 'Waiting for the doctor' },
  { key: 'completed_at', label: 'Completed', icon: 'check', pending: 'Consultation in progress' },
];
const STATUS_INDEX = { Waiting: 0, Called: 1, 'In Consultation': 2, Completed: 3 };

function gapLabel(fromIso, toIso) {
  const a = parseISO(fromIso);
  const b = parseISO(toIso);
  if (!a || !b) return '';
  const min = Math.max(0, (b - a) / 60000);
  return min < 1 ? 'under a minute later' : `${formatMinutes(min).replace('~', '')} later`;
}

function timeline(p) {
  const currentIdx = STATUS_INDEX[p.status] ?? 0;
  return html`<ol class="timeline">
    ${STEPS.map((s, i) => {
      const at = p[s.key];
      // done = reached; current = the next step the patient is waiting for; todo = later
      const state = i <= currentIdx ? 'done' : i === currentIdx + 1 ? 'current' : 'todo';
      const prev = i > 0 ? p[STEPS[i - 1].key] : null;
      return html`<li class="timeline-item is-${state}">
        <span class="timeline-marker" aria-hidden="true">${state === 'done' ? icon('check', { size: 13, strokeWidth: 2.5 }) : icon(s.icon, { size: 13 })}</span>
        <div class="timeline-content">
          <p class="timeline-label">${s.label}${state === 'current' ? html` <span class="sr-only">(next step)</span>` : ''}</p>
          <p class="timeline-meta">
            ${at && state === 'done'
              ? html`<time datetime="${at}">${formatTime(at)}</time>${prev ? html`<span class="timeline-gap">${gapLabel(prev, at)}</span>` : ''}`
              : html`<span>${state === 'current' ? s.pending : 'Pending'}</span>`}
          </p>
        </div>
      </li>`;
    })}
  </ol>`;
}

function detailRow(iconName, label, value) {
  return html`<div class="kv-row"><dt>${icon(iconName, { size: 15 })}<span>${label}</span></dt><dd>${value}</dd></div>`;
}

function patientBody(p) {
  const waiting = p.status === 'Waiting';
  return html`
    <div class="patient-drawer">
      <div class="patient-drawer-badges">
        ${statusBadge(p.status)} ${priorityBadge(p.priority)} ${deptChip(p.department)}
        ${!p.payment_id ? badge('Fee due', 'called', 'wallet') : ''}
      </div>

      ${waiting
        ? html`<div class="drawer-highlight">
            <div>
              <p class="drawer-highlight-label">Queue position</p>
              <p class="drawer-highlight-value">#${p.queue_position ?? '—'}</p>
            </div>
            <div>
              <p class="drawer-highlight-label">Estimated wait</p>
              <p class="drawer-highlight-value">${formatMinutes(p.estimated_wait_min)}</p>
            </div>
            ${p.estimate_source
              ? html`<p class="drawer-highlight-note">${icon(p.estimate_source === 'model' ? 'cpu' : 'activity', { size: 13 })}
                  ${p.estimate_source === 'model' ? 'Estimated by the AI model' : 'Heuristic estimate (model unavailable)'}</p>`
              : ''}
          </div>`
        : ''}

      <section class="drawer-section">
        <h3 class="drawer-section-title">Patient</h3>
        <dl class="kv">
          ${detailRow('user', 'Age / gender', `${p.age ?? '—'} yrs · ${p.gender ?? '—'}`)}
          ${detailRow('phone', 'Mobile', p.mobile || '—')}
          ${detailRow('map-pin', 'Place', p.place || '—')}
          ${detailRow('calendar', 'Registered', `${formatDate(p.registered_at)}, ${formatTime(p.registered_at)}`)}
        </dl>
      </section>

      <section class="drawer-section">
        <h3 class="drawer-section-title">Visit progress</h3>
        ${timeline(p)}
      </section>

      <section class="drawer-section">
        <h3 class="drawer-section-title">Payment</h3>
        ${p.payment_id
          ? html`<dl class="kv">
              ${detailRow('indian-rupee', 'Amount paid', html`<span class="num">${inr(p.amount_paid)}</span>`)}
              ${detailRow('file-text', 'Receipt no', html`<span class="mono">${p.payment_id}</span>`)}
              ${detailRow('wallet', 'Method', html`${methodLabel(p.payment_method, { short: false }) || '—'}`)}
              ${p.payment_ref ? detailRow('hash', p.payment_method === 'online' ? 'Razorpay id' : 'Reference', html`<span class="mono text-2">${p.payment_ref}</span>`) : ''}
              ${p.paid_at ? detailRow('clock', 'Paid at', `${formatTime(p.paid_at)}, ${formatDate(p.paid_at)}`) : ''}
            </dl>`
          : html`<div class="drawer-unpaid">
              <p class="drawer-muted">${icon('alert-circle', { size: 15 })} Fee not paid yet (registered with “Pay later”).</p>
              ${can('patients.pay') && p.status !== 'Completed'
                ? html`<button type="button" class="btn btn-soft btn-sm" data-patient-action="pay">${icon('wallet', { size: 15 })}<span>Collect payment</span></button>`
                : ''}
            </div>`}
      </section>
    </div>`;
}

function patientFooter(p) {
  const action =
    p.status === 'Called'
      ? html`<button type="button" class="btn btn-primary" data-patient-action="start">${icon('play', { size: 15 })}<span>Start consultation</span></button>`
      : p.status === 'In Consultation'
        ? html`<button type="button" class="btn btn-success" data-patient-action="complete">${icon('check', { size: 16 })}<span>Mark completed</span></button>`
        : '';
  return html`
    <a class="btn btn-secondary" href="#/queue?department=${encodeURIComponent(p.department)}" data-drawer-close>${icon('list-ordered', { size: 16 })}<span>Open queue</span></a>
    <span class="spacer"></span>
    ${action}`;
}

/**
 * Open the patient side panel for a token (case-insensitive, e.g. "t9" is not normalised here —
 * pass "T009"). Returns the drawer handle.
 */
export function openPatientDrawer(token) {
  const tok = String(token || '').trim().toUpperCase();
  const drawer = openDrawer({
    title: html`<span class="drawer-token">${tokenTag(tok, { size: 'md' })}</span>`,
    subtitle: 'Loading patient…',
    body: html`<div class="stack">${skeleton(2)}${skeleton(4, { avatar: true })}</div>`,
  });

  async function load() {
    try {
      const p = await api.patients.get(tok);
      if (!drawer.isOpen()) return;
      drawer.setHeader(
        html`<span class="drawer-token">${tokenTag(p.token, { size: 'md' })}</span><span class="drawer-name">${p.name}</span>`,
        html`Registered ${relativeTime(p.registered_at)}`,
      );
      drawer.setBody(patientBody(p));
      drawer.setFooter(patientFooter(p));
      bindActions(p);
    } catch (err) {
      if (!drawer.isOpen()) return;
      if (err.status === 404) {
        drawer.setHeader(html`<span class="drawer-token">${tokenTag(tok, { size: 'md' })}</span>`, 'Not found');
        drawer.setBody(
          emptyState({
            icon: 'search',
            title: `No patient with token ${tok}`,
            text: 'Check the number on the slip. Tokens look like T009.',
          }),
        );
        drawer.setFooter('');
      } else {
        drawer.setHeader(html`<span class="drawer-token">${tokenTag(tok, { size: 'md' })}</span>`, '');
        drawer.setBody(errorState({ message: err.message }));
        drawer.setFooter('');
        drawer.body.querySelector('[data-action="retry"]')?.addEventListener('click', load);
      }
    }
  }

  function bindActions(p) {
    drawer.el.querySelectorAll('[data-patient-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const kind = btn.dataset.patientAction;
        if (kind === 'pay') {
          collectFor(p, btn);
          return;
        }
        btn.setAttribute('aria-busy', 'true');
        btn.disabled = true;
        try {
          if (kind === 'start') await api.patients.start(p.token);
          else await api.patients.complete(p.token);
          toast.success(kind === 'start' ? `${p.token} is now in consultation` : `${p.token} marked completed`);
          emit('data:changed', { source: 'drawer' });
          await load();
        } catch (err) {
          toast.error(err.message);
          btn.removeAttribute('aria-busy');
          btn.disabled = false;
        }
      });
    });
  }

  /** Collect the fee of a "pay later" patient → POST /patients/{token}/confirm-payment. */
  async function collectFor(p, btn) {
    let fee = null;
    try {
      fee = (await getDepartments()).find((d) => d.name === p.department)?.consultation_fee ?? null;
    } catch {
      /* the sheet still works without the informational amount */
    }
    if (!drawer.isOpen()) return;
    const payment = await collectPayment({
      purpose: 'registration',
      amount: fee,
      name: p.name,
      mobile: p.mobile,
      context: { department: p.department, label: `Consultation fee, ${p.department} (${p.token})` },
    });
    if (!payment || !drawer.isOpen()) return;
    btn.setAttribute('aria-busy', 'true');
    btn.disabled = true;
    try {
      const saved = await api.patients.confirmPayment(p.token, payment);
      toast.success(`${inr(saved.amount_paid)} by ${methodLabel(saved.payment_method)}. Receipt ${saved.payment_id}.`, { title: `${p.token} paid` });
      emit('data:changed', { source: 'drawer' });
    } catch (err) {
      if (err.status === 409) {
        toast.warning(`${p.token}’s fee was already recorded, so nothing was added. Don’t collect it twice.`, { title: 'Already paid' });
        emit('data:changed', { source: 'drawer' });
      } else {
        toast.error(`${err.message}. Nothing was recorded; press Collect payment to try again.`, { title: "Payment not recorded" });
        btn.removeAttribute('aria-busy');
        btn.disabled = false;
        return;
      }
    }
    if (drawer.isOpen()) await load();
  }

  load();
  return drawer;
}
