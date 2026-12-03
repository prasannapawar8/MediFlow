/**
 * Departments — one card per configured department with live load, fees and quick actions.
 * Route: #/departments
 *
 * First render builds the page (cards fade up in a short stagger, summary numbers count up).
 * Later polls patch the numbers in place: changed values tween and flash, bars glide, and
 * nothing re-enters. Only a change in the department list rebuilds the page.
 */
import { can } from '../core/session.js';
import { html, inr, formatMinutes, plural } from '../core/utils.js';
import { getDepartments, on } from '../core/store.js';
import { createPoller } from '../core/poller.js';
import { deptMeta, deptStyle } from '../core/departments.js';
import { icon } from '../components/icons.js';
import { badge, deptIcon, errorState, progressBar } from '../components/ui.js';
import { animateNumber, flashChange, stagger } from '../core/motion.js';

const POLL_MS = 15000;

/** Load level from the live estimate, so the badge reads as a short summary of the card. */
function loadLevel(d) {
  if (!d.doctors_available) return { text: 'No doctor on duty', tone: 'danger', icon: 'alert-circle' };
  if (!d.waiting) return { text: 'No queue', tone: 'done', icon: 'check-circle' };
  const est = Number(d.estimated_wait_new_min) || 0;
  if (est >= 45) return { text: 'Busy', tone: 'called', icon: 'hourglass' };
  if (est >= 20) return { text: 'Steady', tone: 'waiting', icon: 'activity' };
  return { text: 'Quiet', tone: 'done', icon: 'check-circle' };
}

const doctorTone = (d) => (!d.doctors_available ? 'danger' : d.doctors_available < d.doctors_total ? 'warning' : 'success');

/* ------------------------------------------------------------------ motion */

const int = (n) => String(Math.round(n));
/** formatMinutes without the "< 1 min" flicker at the start of a count-up. */
const minutesFormat = (target) => (n) => formatMinutes(target < 1 ? n : Math.max(1, n));

/** Tween a number (counts up from 0 the first time); flash it when a poll changed it. */
function setNumber(el, value, { format = int, intro = false } = {}) {
  if (!el) return;
  if (animateNumber(el, value, { format }) && !intro) flashChange(el);
}

function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

/* ----------------------------------------------------------------- summary */

function summaryData(depts) {
  const busiest = depts
    .filter((d) => d.waiting > 0)
    .sort((a, b) => (b.estimated_wait_new_min || 0) - (a.estimated_wait_new_min || 0))[0];
  const waiting = depts.reduce((s, d) => s + (d.waiting || 0), 0);
  const activeDepts = depts.filter((d) => d.waiting > 0).length;
  return {
    count: depts.length,
    onDuty: depts.reduce((s, d) => s + (d.doctors_available || 0), 0),
    total: depts.reduce((s, d) => s + (d.doctors_total || 0), 0),
    waiting,
    waitingHint: waiting ? `across ${plural(activeDepts, 'department')}` : 'All queues are clear',
    longest: busiest ? Number(busiest.estimated_wait_new_min) || 0 : null,
    longestHint: busiest ? busiest.name : 'No one is waiting',
  };
}

/**
 * Summary strip. On first render the numbers count up (updateSummary); when the page is
 * rebuilt later, `seed` records the shown values so the next poll tweens from them.
 */
function summaryStrip(depts, { seed = false } = {}) {
  const s = summaryData(depts);
  const mv = (v) => (seed && v != null ? html` data-motion-value="${v}"` : '');
  return html`<section class="card depts-summary" aria-label="Hospital summary">
      <div class="depts-summary-item">
        <span class="depts-summary-icon tone-primary">${icon('building', { size: 18 })}</span>
        <div>
          <p class="depts-summary-label">Departments</p>
          <p class="depts-summary-value num"><span data-sum="count"${mv(s.count)}>${s.count}</span></p>
        </div>
      </div>
      <div class="depts-summary-item">
        <span class="depts-summary-icon tone-success">${icon('stethoscope', { size: 18 })}</span>
        <div>
          <p class="depts-summary-label">Doctors on duty</p>
          <p class="depts-summary-value"><span class="num" data-sum="onDuty"${mv(s.onDuty)}>${s.onDuty}</span><span class="depts-summary-of"> of <span data-sum="total">${s.total}</span></span></p>
        </div>
      </div>
      <div class="depts-summary-item">
        <span class="depts-summary-icon tone-waiting">${icon('users', { size: 18 })}</span>
        <div>
          <p class="depts-summary-label">Patients waiting</p>
          <p class="depts-summary-value num"><span data-sum="waiting"${mv(s.waiting)}>${s.waiting}</span></p>
          <p class="depts-summary-hint" data-sum="waitingHint">${s.waitingHint}</p>
        </div>
      </div>
      <div class="depts-summary-item">
        <span class="depts-summary-icon tone-warning">${icon('hourglass', { size: 18 })}</span>
        <div>
          <p class="depts-summary-label">Longest wait for a new patient</p>
          <p class="depts-summary-value num"><span data-sum="longest"${mv(s.longest)}>${s.longest == null ? '—' : formatMinutes(s.longest)}</span></p>
          <p class="depts-summary-hint" data-sum="longestHint">${s.longestHint}</p>
        </div>
      </div>
    </section>`;
}

function updateSummary(root, depts, { intro }) {
  const s = summaryData(depts);
  const f = (k) => root.querySelector(`[data-sum="${k}"]`);
  setNumber(f('count'), s.count, { intro });
  setNumber(f('onDuty'), s.onDuty, { intro });
  setText(f('total'), String(s.total));
  setNumber(f('waiting'), s.waiting, { intro });
  setText(f('waitingHint'), s.waitingHint);
  const longest = f('longest');
  if (s.longest == null) {
    setText(longest, '—');
    delete longest.dataset.motionValue;
  } else {
    setNumber(longest, s.longest, { intro, format: minutesFormat(s.longest) });
  }
  setText(f('longestHint'), s.longestHint);
}

/* -------------------------------------------------------------------- card */

function deptCard(d) {
  const meta = deptMeta(d.name);
  const level = loadLevel(d);
  const q = encodeURIComponent(d.name);
  const est = Number(d.estimated_wait_new_min) || 0;

  return html`<article class="card depts-card" data-dept="${d.name}" style="${deptStyle(d.name)}" aria-labelledby="dept-${meta.short}">
      <header class="depts-card-head">
        ${deptIcon(d.name, { size: 44 })}
        <div class="depts-card-heading">
          <h2 class="depts-card-name" id="dept-${meta.short}">${d.name}</h2>
          <p class="depts-card-sub">${icon('timer', { size: 13 })}<span><span class="num" data-f="avg">${d.avg_service_time}</span> min per consultation</span></p>
        </div>
      </header>

      <div class="depts-card-wait">
        <div>
          <p class="depts-metric-label">Wait if registered now</p>
          <p class="depts-wait-value num"><span data-f="wait" data-motion-value="${est}">${formatMinutes(d.estimated_wait_new_min)}</span></p>
        </div>
        <span class="depts-level" data-f="level" data-level="${level.text}">${badge(level.text, level.tone, level.icon)}</span>
      </div>

      <dl class="depts-card-metrics">
        <div class="depts-metric">
          <dt class="depts-metric-label">Waiting now</dt>
          <dd class="depts-metric-value"><span><span class="num" data-f="waiting" data-motion-value="${d.waiting}">${d.waiting}</span> <span class="depts-metric-unit" data-f="waiting-unit">${d.waiting === 1 ? 'patient' : 'patients'}</span></span></dd>
        </div>
        <div class="depts-metric">
          <dt class="depts-metric-label">Doctors on duty</dt>
          <dd class="depts-metric-value">
            <span><span class="num" data-f="doctors" data-motion-value="${d.doctors_available}">${d.doctors_available}</span> <span class="depts-metric-unit">of <span data-f="doctors-total">${d.doctors_total}</span></span></span>
            ${progressBar(d.doctors_available, d.doctors_total, { tone: doctorTone(d), label: `${d.doctors_available} of ${d.doctors_total} doctors on duty` })}
          </dd>
        </div>
      </dl>

      <dl class="depts-fees">
        <div><dt>Consultation</dt><dd class="num" data-f="fee">${inr(d.consultation_fee)}</dd></div>
        <div><dt>Appointment</dt><dd class="num" data-f="appt-fee">${inr(d.appointment_fee)}</dd></div>
      </dl>

      <footer class="depts-card-actions">
        ${can('patients.register') ? html`<a class="btn btn-sm btn-primary" href="#/register?department=${q}">${icon('user-plus', { size: 15 })}<span>Register</span></a>` : ''}
        ${can('appointments.create') ? html`<a class="btn btn-sm btn-secondary" href="#/appointments?department=${q}">${icon('calendar-plus', { size: 15 })}<span>Book</span></a>` : ''}
        <a class="btn btn-sm btn-ghost depts-queue-link" href="#/queue?department=${q}">${icon('list-ordered', { size: 15 })}<span>View queue</span></a>
      </footer>
    </article>`;
}

/** Patch one card in place after a poll. */
function updateCard(card, d) {
  const f = (k) => card.querySelector(`[data-f="${k}"]`);
  setText(f('avg'), String(d.avg_service_time));
  const est = Number(d.estimated_wait_new_min) || 0;
  setNumber(f('wait'), est, { format: minutesFormat(est) });

  const level = loadLevel(d);
  const lv = f('level');
  if (lv.dataset.level !== level.text) {
    lv.dataset.level = level.text;
    lv.innerHTML = badge(level.text, level.tone, level.icon);
    lv.classList.remove('is-swapped');
    void lv.offsetWidth; // replay the fade if it changes on consecutive polls
    lv.classList.add('is-swapped');
  }

  setNumber(f('waiting'), d.waiting);
  setText(f('waiting-unit'), d.waiting === 1 ? 'patient' : 'patients');
  setNumber(f('doctors'), d.doctors_available);
  setText(f('doctors-total'), String(d.doctors_total));
  const bar = card.querySelector('.progress');
  if (bar) {
    const pct = d.doctors_total > 0 ? Math.max(0, Math.min(100, (d.doctors_available / d.doctors_total) * 100)) : 0;
    bar.className = `progress tone-${doctorTone(d)}`;
    bar.setAttribute('aria-valuenow', String(d.doctors_available));
    bar.setAttribute('aria-valuemax', String(d.doctors_total));
    bar.setAttribute('aria-label', `${d.doctors_available} of ${d.doctors_total} doctors on duty`);
    bar.firstElementChild.style.width = `${pct.toFixed(1)}%`; // .progress-bar has a width transition
  }
  setText(f('fee'), inr(d.consultation_fee));
  setText(f('appt-fee'), inr(d.appointment_fee));
}

function skeletonView() {
  return html`<div class="view-stack depts-view" aria-busy="true" aria-label="Loading departments">
      <div class="card depts-summary">
        ${Array.from({ length: 4 }, () => html`<div class="depts-summary-item"><span class="skeleton skeleton-circle"></span><div class="stack-xs" style="flex:1"><span class="skeleton skeleton-line" style="width:60%"></span><span class="skeleton skeleton-line" style="width:35%;height:20px"></span></div></div>`)}
      </div>
      <div class="depts-grid">
        ${Array.from({ length: 6 }, () => html`<div class="card depts-card depts-card-skeleton">
            <div class="row"><span class="skeleton skeleton-block" style="width:44px;height:44px"></span><div class="stack-xs" style="flex:1"><span class="skeleton skeleton-line" style="width:55%"></span><span class="skeleton skeleton-line" style="width:35%"></span></div></div>
            <span class="skeleton skeleton-line" style="width:40%;height:26px"></span>
            <span class="skeleton skeleton-line" style="width:90%"></span>
            <span class="skeleton skeleton-line" style="width:70%"></span>
          </div>`)}
      </div>
    </div>`;
}

export default {
  id: 'departments',
  title: 'Departments',
  subtitle: 'Live load, fees and quick actions',

  mount(el, ctx) {
    el.innerHTML = skeletonView();
    let lastKey = '';
    let layoutKey = ''; // department names currently on screen
    let hasData = false;

    async function load(force = true) {
      let depts;
      try {
        depts = await getDepartments(force);
      } catch (err) {
        if (!ctx.isActive()) return;
        if (hasData) return; // keep the last good data on a transient failure
        el.innerHTML = html`<div class="view-stack">${errorState({ title: 'Couldn’t load departments', message: err.message })}</div>`;
        el.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
          el.innerHTML = skeletonView();
          poller.refresh();
        });
        return;
      }
      if (!ctx.isActive()) return;
      const key = JSON.stringify(depts);
      if (key === lastKey && hasData) return; // nothing changed: leave the page untouched
      lastKey = key;

      const names = depts.map((d) => d.name).join('|');
      if (hasData && names === layoutKey) {
        // Same departments: patch in place, so focus, hover and scroll position stay put.
        updateSummary(el, depts, { intro: false });
        depts.forEach((d) => {
          const card = el.querySelector(`.depts-card[data-dept="${CSS.escape(d.name)}"]`);
          if (card) updateCard(card, d);
        });
        return;
      }

      const intro = !hasData;
      hasData = true;
      layoutKey = names;
      const focusedHref = document.activeElement?.closest?.('.depts-view') ? document.activeElement.getAttribute('href') : null;
      el.innerHTML = html`<div class="view-stack depts-view">
          ${summaryStrip(depts, { seed: !intro })}
          <div class="depts-grid">${depts.map(deptCard)}</div>
          <p class="depts-footnote">${icon('info', { size: 14 })}<span>Waiting times are live estimates and refresh every 15 seconds.</span></p>
        </div>`;
      if (intro) {
        updateSummary(el, depts, { intro: true }); // summary counts up once
        stagger(el.querySelector('.depts-grid'), ':scope > .depts-card', { step: 40 });
      }
      if (focusedHref) el.querySelector(`a[href="${CSS.escape(focusedHref)}"]`)?.focus({ preventScroll: true });
    }

    const poller = createPoller(() => load(true), POLL_MS);
    poller.start();
    const off = on('data:changed', () => poller.refresh());

    return () => {
      poller.stop();
      off();
    };
  },
};
