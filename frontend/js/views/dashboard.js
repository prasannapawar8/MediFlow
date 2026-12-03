/**
 * Dashboard — today at a glance.
 * Hero (greeting, live summary, quick actions) · 4 stat cards · metrics strip ·
 * department load · registrations per hour (SVG) · live activity feed.
 * Polls GET /stats, /departments and /activity every POLL.dashboard ms and on 'data:changed'.
 * Motion: the hero has a slow ambient light (dashboard.css). On first render, panels already
 * on screen use their normal entrance; panels below the fold fade up as they scroll in, and the
 * hourly chart grows its columns when it is first seen rather than off screen.
 */
import { html, formatMinutes, inr, plural, relativeTime, formatTime, $ } from '../core/utils.js';
import { api } from '../core/api.js';
import { createPoller } from '../core/poller.js';
import { getDepartments, on } from '../core/store.js';
import { deptStyle, deptMeta } from '../core/departments.js';
import { POLL } from '../config.js';
import { can, canView, getUser, greetingName } from '../core/session.js';
import { icon } from '../components/icons.js';
import { statCard, skeleton, errorState, emptyState, sectionHeader } from '../components/ui.js';
import { openPatientDrawer } from '../components/drawer.js';
import { animateNumber, flashChange, stagger, flip, drawPath, revealOnScroll, reducedMotion } from '../core/motion.js';
import { renderHourlyChart } from './dashboard/hourly-chart.js';

/* ------------------------------------------------------------- helpers */

function greeting(d = new Date()) {
  const h = d.getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

const DATE_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

const ACTIVITY = {
  patient_registered: { icon: 'user-plus', tone: 'waiting', label: 'Registration' },
  patient_called: { icon: 'bell', tone: 'called', label: 'Called' },
  consultation_started: { icon: 'stethoscope', tone: 'consult', label: 'Consultation started' },
  consultation_completed: { icon: 'check-circle', tone: 'done', label: 'Consultation completed' },
  payment_confirmed: { icon: 'indian-rupee', tone: 'success', label: 'Payment' },
  appointment_booked: { icon: 'calendar-plus', tone: 'primary', label: 'Appointment booked' },
  appointment_status: { icon: 'calendar', tone: 'neutral', label: 'Appointment update' },
  doctor_added: { icon: 'user', tone: 'primary', label: 'Doctor added' },
  doctor_availability: { icon: 'shield-check', tone: 'neutral', label: 'Doctor availability' },
  user_signup: { icon: 'user-plus', tone: 'called', label: 'Sign-up request' },
  user_created: { icon: 'user-check', tone: 'primary', label: 'Staff added' },
  user_updated: { icon: 'user-cog', tone: 'neutral', label: 'Staff updated' },
  backup_downloaded: { icon: 'database', tone: 'neutral', label: 'Backup downloaded' },
  settings_changed: { icon: 'settings', tone: 'neutral', label: 'Settings changed' },
};

/** Activity message with its token turned into a button that opens the patient drawer. */
function activityMessage(item) {
  const msg = String(item.message || '');
  const tok = item.token ? String(item.token) : '';
  const at = tok ? msg.indexOf(tok) : -1;
  if (at < 0) return html`${msg}`;
  return html`${msg.slice(0, at)}<button type="button" class="token dash-token-btn" data-token="${tok}" aria-label="Open patient ${tok}">${tok}</button>${msg.slice(at + tok.length)}`;
}

function summarySentence(stats, depts) {
  if (!stats) return html``;
  const busyDepts = stats.by_department.filter((d) => d.waiting > 0).length;
  if (!stats.waiting) {
    const inRoom = stats.in_consultation + stats.called;
    return html`No one is waiting right now${inRoom ? html`, and ${plural(inRoom, 'patient')} ${inRoom === 1 ? 'is' : 'are'} with a doctor` : ''}. New arrivals will be seen quickly.`;
  }
  const busiest = (depts || []).reduce((best, d) => (d.waiting > 0 && (!best || d.estimated_wait_new_min > best.estimated_wait_new_min) ? d : best), null);
  return html`<strong>${plural(stats.waiting, 'patient')}</strong> waiting across ${plural(busyDepts, 'department')}.${
    busiest ? html` ${busiest.name} is busiest, at <strong>${formatMinutes(busiest.estimated_wait_new_min)}</strong> for a new arrival.` : ''
  }`;
}

/* -------------------------------------------------------------- render */

const firstName = () => greetingName(getUser());

function shell(now) {
  const name = firstName();
  return html`<div class="view-stack dash">
    <section class="dash-hero" aria-labelledby="dash-greeting">
      <svg class="dash-hero-trace" viewBox="0 0 600 120" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 70 H210 L226 70 L238 40 L252 104 L266 18 L280 86 L292 70 H600"></path>
      </svg>
      <div class="dash-hero-text">
        <p class="dash-hero-date">${DATE_FMT.format(now)}</p>
        <h2 class="dash-hero-title" id="dash-greeting">${greeting(now)}${name ? `, ${name}` : ''}</h2>
        <p class="dash-hero-summary" data-slot="summary" aria-live="polite"><span class="skeleton skeleton-line dash-summary-skel"></span></p>
        <p class="dash-hero-status" data-slot="status"></p>
      </div>
      <div class="dash-hero-actions">
        ${can('patients.register') ? html`<a class="btn btn-primary" href="#/register">${icon('user-plus', { size: 16 })}<span>Register patient</span></a>` : ''}
        ${can('appointments.create') ? html`<a class="btn btn-secondary" href="#/appointments">${icon('calendar-plus', { size: 16 })}<span>Book appointment</span></a>` : ''}
        ${!can('patients.register') && getUser()?.department ? html`<a class="btn btn-primary" href="#/queue?department=${encodeURIComponent(getUser().department)}">${icon('list-ordered', { size: 16 })}<span>Open my queue</span></a>` : ''}
        <a class="btn btn-ghost" href="#/display">${icon('monitor', { size: 16 })}<span>Open display board</span></a>
      </div>
    </section>
    <div data-slot="body">${bodySkeleton()}</div>
  </div>`;
}

function bodySkeleton() {
  const stat = html`<div class="stat-card"><span class="skeleton skeleton-block dash-skel-icon"></span><div class="stat-body w-full">${skeleton(2, { height: 14 })}</div></div>`;
  return html`<div class="dash-body">
    <div class="grid-4 dash-stats">${[stat, stat, stat, stat]}</div>
    <div class="card dash-metrics">${skeleton(1, { height: 18 })}</div>
    <div class="dash-main">
      <div class="dash-col-main">
        <section class="card">${sectionHeader('Department load', '', { icon: 'activity' })}${skeleton(7, { avatar: true, height: 14 })}</section>
        <section class="card">${sectionHeader('Registrations today', '', { icon: 'bar-chart' })}<div class="skeleton skeleton-block dash-skel-chart"></div></section>
      </div>
      <aside class="dash-col-side"><section class="card dash-activity">${sectionHeader('Live activity', '', { icon: 'zap' })}${skeleton(8, { avatar: true })}</section></aside>
    </div>
  </div>`;
}

function bodyLayout() {
  return html`<div class="dash-body">
    <div class="grid-4 dash-stats" data-slot="stats"></div>
    <div class="card dash-metrics" data-slot="metrics"></div>
    <div class="dash-main">
      <div class="dash-col-main">
        <section class="card dash-load" aria-labelledby="dash-load-title">
          <div class="section-header">
            <div class="section-heading">
              <h2 class="section-title" id="dash-load-title">${icon('activity', { size: 18 })}Department load</h2>
              <p class="section-sub">Patients per department right now. Select a row to open its queue.</p>
            </div>
            <ul class="dash-legend" aria-label="Legend">
              <li><span class="dash-swatch is-waiting" aria-hidden="true"></span>Waiting</li>
              <li><span class="dash-swatch is-consult" aria-hidden="true"></span>In consultation</li>
            </ul>
          </div>
          <div data-slot="depts"></div>
        </section>
        <section class="card dash-hourly" aria-labelledby="dash-hourly-title">
          <div class="section-header">
            <div class="section-heading">
              <h2 class="section-title" id="dash-hourly-title">${icon('bar-chart', { size: 18 })}Registrations today</h2>
              <p class="section-sub" data-slot="hourly-sub">Walk-in registrations per hour, 8 AM to 8 PM</p>
            </div>
          </div>
          <div class="dash-chart" data-slot="chart"></div>
        </section>
      </div>
      <aside class="dash-col-side">
        <section class="card dash-activity" aria-labelledby="dash-activity-title">
          <div class="section-header">
            <div class="section-heading">
              <h2 class="section-title" id="dash-activity-title">${icon('zap', { size: 18 })}Live activity</h2>
              <p class="section-sub">Latest front-desk events</p>
            </div>
            <span class="dash-live"><span class="live-dot" aria-hidden="true"></span>Live</span>
          </div>
          <div class="dash-activity-scroll" data-slot="activity"></div>
        </section>
      </aside>
    </div>
  </div>`;
}

const int = (n) => String(Math.round(n));

/** Tween a live number; flash it when a poll (not the first render) changed it. */
function setNumber(el, value, { format = int, intro = false } = {}) {
  if (!el) return;
  const changed = animateNumber(el, value, { format });
  if (changed && !intro) flashChange(el);
}

/** Stat-card content that can change between polls, keyed by data-stat. */
function statFields(s) {
  const busy = s.by_department.filter((d) => d.waiting > 0).length;
  return {
    waiting: {
      value: s.waiting,
      aria: `${s.waiting} waiting, open queue`,
      hint: s.waiting ? `across ${plural(busy, 'department')}` : 'Queue is clear',
    },
    consult: {
      value: s.in_consultation,
      aria: `${s.in_consultation} in consultation, open queue`,
      hint: s.called ? `${s.called} more called, on the way` : 'No one called and waiting',
    },
    done: {
      value: s.completed_today,
      aria: `${s.completed_today} completed today`,
      hint: `of ${plural(s.registered_today, 'patient')} registered today`,
    },
    appts: {
      value: s.appointments_today,
      aria: `${s.appointments_today} appointments today, open appointments`,
      hint: 'Booked for today',
    },
  };
}

function statsHtml(s) {
  const f = statFields(s);
  const card = (key, href, o) => html`<a class="dash-stat-link" href="${href}" data-stat="${key}" aria-label="${f[key].aria}">${statCard({ ...o, value: f[key].value, hint: f[key].hint })}</a>`;
  return html`
    ${card('waiting', '#/queue', { label: 'Waiting', icon: 'users', tone: 'waiting' })}
    ${card('consult', '#/queue', { label: 'In consultation', icon: 'stethoscope', tone: 'consult' })}
    ${card('done', '#/queue', { label: 'Completed today', icon: 'check-circle', tone: 'done' })}
    ${card('appts', '#/appointments', { label: 'Appointments today', icon: 'calendar', tone: 'called' })}`;
}

/** Update the four stat cards in place: numbers tween, hints and labels swap. */
function updateStats(root, s, { intro }) {
  Object.entries(statFields(s)).forEach(([key, f]) => {
    const link = $(`[data-stat="${key}"]`, root);
    if (!link) return;
    link.setAttribute('aria-label', f.aria);
    const hint = $('.stat-hint', link);
    if (hint && hint.textContent !== f.hint) hint.textContent = f.hint;
    setNumber($('.stat-value', link), f.value, { intro });
  });
}

/** Static frame of the metrics strip; values are filled (and later tweened) by updateMetrics. */
function metricsHtml() {
  return html`
    <div class="dash-metric">
      <span class="dash-metric-icon tone-primary" aria-hidden="true">${icon('hourglass', { size: 17 })}</span>
      <div>
        <p class="dash-metric-label">Avg wait today</p>
        <p class="dash-metric-value num" data-metric="wait">—</p>
      </div>
      <p class="dash-metric-hint" data-metric="wait-hint"></p>
    </div>
    <div class="dash-metric">
      <span class="dash-metric-icon tone-success" aria-hidden="true">${icon('indian-rupee', { size: 17 })}</span>
      <div>
        <p class="dash-metric-label">Revenue today</p>
        <p class="dash-metric-value num" data-metric="revenue">—</p>
      </div>
      <p class="dash-metric-hint">consultations + appointments</p>
    </div>
    ${doctorsMetric()}`;
}

/** "Doctors on duty" links to the Doctors screen only for roles that can open it. */
function doctorsMetric() {
  const inner = html`<span class="dash-metric-icon tone-neutral" aria-hidden="true">${icon('user', { size: 17 })}</span>
      <div>
        <p class="dash-metric-label">Doctors on duty</p>
        <p class="dash-metric-value num"><span data-metric="doctors">0</span><span class="dash-metric-of">/<span data-metric="doctors-total">0</span></span></p>
      </div>
      <div class="dash-metric-meter" role="img" data-metric="meter">
        <span></span>
      </div>`;
  return canView('doctors')
    ? html`<a class="dash-metric is-link" href="#/doctors">${inner}</a>`
    : html`<div class="dash-metric">${inner}</div>`;
}

function updateMetrics(root, s, { intro }) {
  const m = (name) => $(`[data-metric="${name}"]`, root);

  const wait = m('wait');
  if (s.avg_wait_today_min == null) {
    wait.textContent = '—';
    delete wait.dataset.motionValue;
  } else {
    const target = Number(s.avg_wait_today_min);
    // Keep "< 1 min" for genuinely short waits, not for the first frames of the count-up.
    setNumber(wait, target, { intro, format: (n) => formatMinutes(target < 1 ? n : Math.max(1, n)) });
  }
  m('wait-hint').textContent = s.avg_wait_today_min == null ? 'No one called yet today' : 'registration to call';

  setNumber(m('revenue'), s.revenue_today, { intro, format: inr });

  setNumber(m('doctors'), s.doctors_available, { intro });
  m('doctors-total').textContent = String(s.doctors_total);
  const meter = m('meter');
  const pct = s.doctors_total ? Math.round((s.doctors_available / s.doctors_total) * 100) : 0;
  // Staffing is a good/bad meter, so it takes the success / warning / danger roles.
  const tone = !s.doctors_available ? 'danger' : pct < 50 ? 'warning' : 'success';
  meter.className = `dash-metric-meter tone-${tone}`;
  meter.setAttribute('aria-label', `${s.doctors_available} of ${s.doctors_total} doctors available`);
  const bar = meter.firstElementChild;
  if (intro) {
    // Grow from empty on first render; later changes ride the CSS width transition.
    bar.style.width = '0%';
    requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = `${pct}%`; }));
  } else {
    bar.style.width = `${pct}%`;
  }
}

function deptRowData(d, est, max) {
  const info = est.get(d.department);
  return {
    wPct: (d.waiting / max) * 100,
    cPct: (d.in_consultation / max) * 100,
    wait: info ? formatMinutes(info.estimated_wait_new_min) : '—',
    label: `${d.department}: ${d.waiting} waiting, ${d.in_consultation} in consultation${info ? `, new arrival waits ${formatMinutes(info.estimated_wait_new_min)}` : ''}. Open queue.`,
    title: `${d.waiting} waiting, ${d.in_consultation} in consultation`,
  };
}

const loadScale = (byDept) => Math.max(5, ...byDept.map((d) => d.waiting + d.in_consultation));

/**
 * Department rows. Both bar segments are always present so later polls only change
 * their widths (CSS transition) instead of re-creating the row.
 */
function deptsHtml(byDept, depts, { intro }) {
  const est = new Map((depts || []).map((d) => [d.name, d]));
  const max = loadScale(byDept);
  return html`<div class="dash-dept-head" aria-hidden="true"><span>Department</span><span>Load</span><span>New arrival waits</span></div>
    <ul class="dash-dept-list${intro ? ' is-intro' : ''}">
      ${byDept.map((d, i) => {
        const meta = deptMeta(d.department);
        const r = deptRowData(d, est, max);
        return html`<li data-dept="${d.department}" style="--i: ${i}">
          <a class="dash-dept-row" href="#/queue?department=${encodeURIComponent(d.department)}" style="${deptStyle(d.department)}" aria-label="${r.label}">
            <span class="dash-dept-name">
              <span class="dash-dept-icon" aria-hidden="true">${icon(meta.icon, { size: 16 })}</span>
              <span class="truncate">${d.department}</span>
            </span>
            <span class="dash-dept-load">
              <span class="dash-bar${d.in_consultation > 0 ? ' has-consult' : ''}" title="${r.title}">
                <span class="dash-bar-seg is-waiting${d.waiting > 0 ? '' : ' is-empty'}" style="width: ${r.wPct.toFixed(1)}%"></span>
                <span class="dash-bar-seg is-consult${d.in_consultation > 0 ? '' : ' is-empty'}" style="width: ${r.cPct.toFixed(1)}%"></span>
              </span>
              <span class="dash-dept-counts num"><span data-count="waiting" data-motion-value="${d.waiting}">${d.waiting}</span><span class="text-3" data-count="consult"${d.in_consultation > 0 ? '' : ' hidden'}>+${d.in_consultation}</span></span>
            </span>
            <span class="dash-dept-wait">
              <span class="num" data-wait>${r.wait}</span>
              ${icon('chevron-right', { size: 16, cls: 'dash-dept-chev' })}
            </span>
          </a>
        </li>`;
      })}
    </ul>`;
}

/** Patch the rendered rows in place. Returns false when the department set changed. */
function updateDepts(root, byDept, depts) {
  const rows = [...root.querySelectorAll('.dash-dept-list > li')];
  if (rows.length !== byDept.length || rows.some((li, i) => li.dataset.dept !== byDept[i].department)) return false;
  const est = new Map((depts || []).map((d) => [d.name, d]));
  const max = loadScale(byDept);
  byDept.forEach((d, i) => {
    const li = rows[i];
    const r = deptRowData(d, est, max);
    $('.dash-dept-row', li).setAttribute('aria-label', r.label);
    const bar = $('.dash-bar', li);
    bar.title = r.title;
    bar.classList.toggle('has-consult', d.in_consultation > 0);
    const [w, c] = bar.children;
    w.style.width = `${r.wPct.toFixed(1)}%`;
    w.classList.toggle('is-empty', d.waiting === 0);
    c.style.width = `${r.cPct.toFixed(1)}%`;
    c.classList.toggle('is-empty', d.in_consultation === 0);
    setNumber($('[data-count="waiting"]', li), d.waiting);
    const plus = $('[data-count="consult"]', li);
    plus.hidden = d.in_consultation === 0;
    plus.textContent = `+${d.in_consultation}`;
    const wait = $('[data-wait]', li);
    if (wait.textContent !== r.wait) wait.textContent = r.wait;
  });
  return true;
}

function feedItemHtml(a) {
  const meta = ACTIVITY[a.type] || { icon: 'circle-dot', tone: 'neutral', label: 'Event' };
  return html`<li class="dash-feed-item" data-flip-key="${a.id}">
    <span class="dash-feed-icon tone-${meta.tone}" title="${meta.label}">${icon(meta.icon, { size: 15 })}<span class="sr-only">${meta.label}</span></span>
    <p class="dash-feed-msg">${activityMessage(a)}${a.actor ? html`<span class="dash-feed-actor"> · ${a.actor}</span>` : ''}</p>
    <time class="dash-feed-time" datetime="${a.created_at}" title="${formatTime(a.created_at)}">${relativeTime(a.created_at)}</time>
  </li>`;
}

function activityHtml(items) {
  if (!items.length) {
    return emptyState({ icon: 'zap', title: 'No activity yet today', text: 'Registrations, calls and payments will appear here as they happen.', compact: true });
  }
  return html`<ol class="dash-feed">${items.map(feedItemHtml)}</ol>`;
}

/**
 * Keep the feed in step with the latest events, keyed by event id: new events fade in at
 * the top while FLIP slides the rest down, events past the limit drop off the end, and
 * relative times refresh. Nothing is re-rendered when nothing new arrived.
 */
function updateActivity(container, items) {
  const list = $('.dash-feed', container);
  if (!items.length || !list) {
    container.innerHTML = activityHtml(items);
    return;
  }
  const byId = new Map(items.map((a) => [String(a.id), a]));
  const have = new Set([...list.children].map((li) => li.dataset.flipKey));
  const fresh = items.filter((a) => !have.has(String(a.id)));
  const refresh = () => {
    [...list.children].forEach((li) => {
      const a = byId.get(li.dataset.flipKey);
      if (!a) {
        li.remove();
        return;
      }
      const t = $('time', li);
      const rel = relativeTime(a.created_at);
      if (t.textContent !== rel) t.textContent = rel;
    });
  };
  if (!fresh.length) {
    refresh();
    return;
  }
  flip(list, () => {
    const tpl = document.createElement('template');
    tpl.innerHTML = html`${fresh.map(feedItemHtml)}`;
    list.prepend(tpl.content);
    refresh();
  });
}

/* --------------------------------------------------------------- view */

export default {
  id: 'dashboard',
  title: 'Dashboard',
  subtitle: 'Today at a glance',
  async mount(el, ctx) {
    el.innerHTML = shell(new Date());
    const slot = (name) => $(`[data-slot="${name}"]`, el);
    // The decorative ECG trace draws itself once per visit, never on refresh.
    drawPath($('.dash-hero-trace path', el), { duration: 1200, delay: 150 });
    let introTimer = 0;
    let stopReveal = () => {};
    let chartSeen = null; // IntersectionObserver waiting to play the chart intro

    let rendered = false; // body layout in place with real data
    let lastStats = null;
    let lastOkAt = null;

    let chartWidth = 0;
    /** mode: 'intro' (bars grow from the baseline), 'update' (bars ease to new heights) or 'static' (resize). */
    let chartIntroPending = false;
    const drawChart = (mode = 'static') => {
      const c = slot('chart');
      if (!c || !lastStats) return;
      if (chartIntroPending && mode !== 'intro') mode = 'static'; // keep the grow for when it's seen
      chartWidth = c.clientWidth;
      renderHourlyChart(c, lastStats.hourly_registrations, { currentHour: new Date().getHours(), mode });
    };

    const showFatal = (err) => {
      rendered = false;
      slot('summary').textContent = 'Live numbers are unavailable until the server is reachable.';
      slot('status').innerHTML = '';
      slot('body').innerHTML = errorState({ title: 'Couldn’t load today’s numbers', message: err.message });
      $('[data-action="retry"]', slot('body'))?.addEventListener('click', async (e) => {
        e.currentTarget.setAttribute('aria-busy', 'true');
        await poller.refresh();
      });
    };

    /**
     * Lower panels that start below the fold fade up as they scroll in (revealOnScroll).
     * Panels already visible keep their normal entrance only, so nothing animates twice.
     */
    function revealBelowFold() {
      stopReveal();
      chartSeen?.disconnect();
      chartIntroPending = false;
      if (reducedMotion()) return;
      const fold = window.innerHeight * 0.92;
      const lower = ['.dash-load', '.dash-hourly', '.dash-activity']
        .map((sel) => $(sel, el))
        .filter((node) => node && node.getBoundingClientRect().top > fold);
      if (!lower.length) return;
      lower.forEach((node) => node.classList.add('dash-reveal'));
      stopReveal = revealOnScroll(el, '.dash-reveal');
      const hourly = $('.dash-hourly', el);
      if (lower.includes(hourly) && 'IntersectionObserver' in window) {
        chartIntroPending = true;
        chartSeen = new IntersectionObserver((entries) => {
          if (!entries.some((e) => e.isIntersecting)) return;
          chartSeen.disconnect();
          chartSeen = null;
          chartIntroPending = false;
          drawChart('intro');
        }, { rootMargin: '0px 0px -12% 0px', threshold: 0.2 });
        chartSeen.observe(hourly);
      }
    }

    async function load() {
      const [statsR, deptsR, actR] = await Promise.allSettled([api.stats(), getDepartments(true), api.activity(15)]);
      if (!ctx.isActive()) return;

      if (statsR.status === 'rejected') {
        if (!rendered) showFatal(statsR.reason);
        else {
          slot('status').innerHTML = html`<span class="dash-stale">${icon('wifi-off', { size: 14 })}Couldn’t refresh. Showing figures from ${formatTime(lastOkAt)}.</span>`;
        }
        return;
      }

      const stats = statsR.value;
      const depts = deptsR.status === 'fulfilled' ? deptsR.value : null;
      const intro = !rendered;
      if (!rendered) {
        slot('body').innerHTML = bodyLayout();
        rendered = true;
      }
      lastStats = stats;
      lastOkAt = new Date();

      $('.dash-hero-title', el).textContent = `${greeting()}${firstName() ? `, ${firstName()}` : ''}`;
      slot('summary').innerHTML = summarySentence(stats, depts);
      slot('status').innerHTML = html`<span class="dash-updated">${icon('refresh', { size: 13 })}Updated ${formatTime(lastOkAt)}</span>`;
      if (intro) {
        slot('stats').innerHTML = statsHtml(stats);
        slot('metrics').innerHTML = metricsHtml();
        slot('depts').innerHTML = deptsHtml(stats.by_department, depts, { intro: true });
        // Entrances run on first render only, never on the 10 s poll.
        stagger(slot('stats'), ':scope > *', { step: 40 });
        stagger(slot('metrics'), ':scope > .dash-metric', { step: 40 });
        stagger($('.dash-dept-list', slot('depts')), ':scope > li', { step: 35 });
        clearTimeout(introTimer);
        introTimer = setTimeout(() => $('.dash-dept-list', el)?.classList.remove('is-intro'), 1400);
        revealBelowFold();
      } else if (!updateDepts(slot('depts'), stats.by_department, depts)) {
        slot('depts').innerHTML = deptsHtml(stats.by_department, depts, { intro: false });
      }
      updateStats(slot('stats'), stats, { intro });
      updateMetrics(slot('metrics'), stats, { intro });

      const total = stats.hourly_registrations.reduce((n, r) => n + r.count, 0);
      slot('hourly-sub').textContent = `${plural(total, 'walk-in registration')} between 8 AM and 8 PM`;
      drawChart(intro && !chartIntroPending ? 'intro' : 'update');

      const act = slot('activity');
      if (actR.status === 'fulfilled') updateActivity(act, actR.value);
      else if (!$('.dash-feed', act)) {
        act.innerHTML = errorState({ title: 'Activity unavailable', message: actR.reason.message, compact: true });
        $('[data-action="retry"]', act)?.addEventListener('click', () => poller.refresh());
      }
    }

    // Token buttons in the activity feed open the patient drawer.
    const onClick = (e) => {
      const btn = e.target.closest('.dash-token-btn');
      if (btn) openPatientDrawer(btn.dataset.token);
    };
    el.addEventListener('click', onClick);

    // Redraw the SVG chart at its real width when the layout changes.
    let raf = 0;
    const ro = new ResizeObserver(() => {
      const c = slot('chart');
      if (!c || c.clientWidth === chartWidth) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => drawChart('static'));
    });
    ro.observe(el);

    const poller = createPoller(load, POLL.dashboard);
    poller.start();
    const off = on('data:changed', () => poller.refresh());

    return () => {
      poller.stop();
      off();
      ro.disconnect();
      cancelAnimationFrame(raf);
      clearTimeout(introTimer);
      stopReveal();
      chartSeen?.disconnect();
      el.removeEventListener('click', onClick);
    };
  },
};
