/**
 * Markup for the Queue screen. Pure functions: data in, SafeHtml out.
 * Time-varying text (waited-for, elapsed) is rendered once here and then kept current by the
 * view's 1-second ticker through the data-since / data-format attributes.
 */
import { can } from '../../core/session.js';
import { html, formatTime, formatMinutes, parseISO } from '../../core/utils.js';
import { deptStyle } from '../../core/departments.js';
import { icon } from '../../components/icons.js';
import {
  deptChip,
  deptIcon,
  emptyState,
  priorityBadge,
  statusBadge,
  tokenTag,
} from '../../components/ui.js';

/* ------------------------------------------------------------ time text */

const pad = (n) => String(n).padStart(2, '0');

function secondsSince(iso) {
  const d = parseISO(iso);
  if (!d) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
}

/** "just now", "12 min", "1 h 05 min" */
function durationText(sec) {
  if (sec == null) return '—';
  const min = Math.floor(sec / 60);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${pad(min % 60)} min`;
}

/** "04:12", "1:02:09" */
function clockText(sec) {
  if (sec == null) return '—';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Text for an element carrying data-since + data-format. */
export function sinceText(iso, format) {
  const sec = secondsSince(iso);
  if (format === 'clock') return clockText(sec);
  if (format === 'ago') return sec != null && sec < 60 ? 'just now' : `${durationText(sec)} ago`;
  return durationText(sec);
}

function since(iso, format = 'duration') {
  return html`<span class="num" data-since="${iso || ''}" data-format="${format}">${sinceText(iso, format)}</span>`;
}

/* ---------------------------------------------------------------- tabs */

export function tabsView(depts, selected) {
  return html`${depts.map(
    (d) => html`<button type="button" class="tab queue-tab" role="tab" style="${deptStyle(d.name)}"
        id="queue-tab-${slug(d.name)}" data-dept="${d.name}"
        aria-selected="${d.name === selected ? 'true' : 'false'}" tabindex="${d.name === selected ? '0' : '-1'}"
        aria-controls="queue-panel">
        <span class="queue-tab-dot" aria-hidden="true"></span>
        <span>${d.name}</span>
        <span class="tab-count" data-count-for="${d.name}" aria-label="${d.waiting ?? 0} waiting">${d.waiting ?? 0}</span>
      </button>`,
  )}`;
}

export function slug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/* ---------------------------------------------------------------- head */

export function headView(q, { stale = null } = {}) {
  const next = q.waiting[0];
  const docsOk = q.doctors_available > 0;
  return html`
    <div class="queue-head-id">
      ${deptIcon(q.department, { size: 48 })}
      <div class="queue-head-text">
        <h2 class="queue-head-title">${q.department}</h2>
        <ul class="queue-head-meta">
          <li class="${docsOk ? '' : 'text-danger'}">${icon('stethoscope', { size: 15 })}<span><b class="num">${q.doctors_available}</b> of <b class="num">${q.doctors_total}</b> doctors available</span></li>
          <li>${icon('clock', { size: 15 })}<span><b class="num">${q.avg_service_time}</b> min average consultation</span></li>
          <li class="queue-head-live">${stale
            ? html`<span class="text-warning">${icon('wifi-off', { size: 15 })}Offline, showing ${formatTime(stale)}</span>`
            : html`<span class="live-dot" aria-hidden="true"></span><span>Live</span>`}</li>
        </ul>
      </div>
    </div>

    <div class="queue-head-counts" aria-label="Queue summary">
      <div class="queue-count tone-waiting"><span class="queue-count-value num" data-head-count="waiting">${q.waiting.length}</span><span class="queue-count-label">Waiting</span></div>
      <div class="queue-count tone-called"><span class="queue-count-value num" data-head-count="called">${q.called.length}</span><span class="queue-count-label">Called</span></div>
      <div class="queue-count tone-consult"><span class="queue-count-value num" data-head-count="in_consultation">${q.in_consultation.length}</span><span class="queue-count-label">In consultation</span></div>
    </div>

    <div class="queue-head-action">
      <button type="button" class="btn btn-primary btn-lg queue-call" data-action="call-next" ${next ? '' : 'disabled'}>
        ${icon('bell', { size: 18 })}<span>Call next</span>
      </button>
      <p class="queue-next">${next
        ? html`Next: <span class="mono fw-semibold">${next.token}</span> ${next.name}${next.priority === 'Emergency' ? html` <span class="text-danger fw-semibold">(Emergency)</span>` : ''}`
        : 'No one is waiting'}</p>
    </div>`;
}

/* ------------------------------------------------------------- columns */

function identity(p, { showPriority = true } = {}) {
  return html`
    <div class="queue-item-id">
      ${tokenTag(p.token)}
      <button type="button" class="queue-open" data-open="${p.token}" data-focus="open:${p.token}"
        aria-label="${p.token}, ${p.name}. Open patient details">${p.name}</button>
      ${showPriority ? priorityBadge(p.priority, { hideNormal: true, size: 'sm' }) : ''}
    </div>`;
}

function demographics(p) {
  return html`<span class="queue-meta-txt">${p.age} yrs</span><span class="queue-meta-txt">${p.gender}</span>`;
}

export function waitingItem(p, isNew) {
  const emergency = p.priority === 'Emergency';
  return html`
    <li class="queue-item queue-item-waiting${emergency ? ' is-emergency' : ''}${isNew ? ' is-new' : ''}" data-token="${p.token}" data-flip-key="${p.token}">
      <span class="queue-pos num" title="Position in line">${p.queue_position ?? '—'}</span>
      <div class="queue-item-main">
        ${identity(p, { showPriority: false })}
        <p class="queue-item-meta">${priorityBadge(p.priority, { hideNormal: true, size: 'sm' })}${demographics(p)}</p>
      </div>
      <dl class="queue-item-times">
        <div title="Registered at ${formatTime(p.registered_at)}"><dt>Waiting</dt><dd>${since(p.registered_at)}</dd></div>
        <div><dt>Est. wait</dt><dd class="num">${formatMinutes(p.estimated_wait_min)}</dd></div>
      </dl>
    </li>`;
}

export function calledItem(p, isNew) {
  const emergency = p.priority === 'Emergency';
  return html`
    <li class="queue-item queue-item-card queue-item-called${emergency ? ' is-emergency' : ''}${isNew ? ' is-new' : ''}" data-token="${p.token}" data-flip-key="${p.token}">
      <div class="queue-item-main">
        ${identity(p)}
        <p class="queue-item-meta">${demographics(p)}</p>
      </div>
      <p class="queue-item-line">${icon('bell', { size: 14 })}<span>Called at <span class="num">${formatTime(p.called_at)}</span></span><span class="queue-item-ago">${since(p.called_at, 'ago')}</span></p>
      <button type="button" class="btn btn-soft btn-sm btn-block queue-action" data-action="start" data-token="${p.token}" data-focus="start:${p.token}">
        ${icon('play', { size: 15 })}<span>Start consultation</span>
      </button>
    </li>`;
}

export function consultItem(p, isNew) {
  const emergency = p.priority === 'Emergency';
  return html`
    <li class="queue-item queue-item-card queue-item-consult${emergency ? ' is-emergency' : ''}${isNew ? ' is-new' : ''}" data-token="${p.token}" data-flip-key="${p.token}">
      <div class="queue-item-main">
        ${identity(p)}
        <p class="queue-item-meta">${demographics(p)}</p>
      </div>
      <div class="queue-elapsed">
        <span class="queue-elapsed-label">${icon('timer', { size: 14 })}Elapsed</span>
        <span class="queue-elapsed-value">${since(p.started_at, 'clock')}</span>
        <span class="queue-elapsed-from">from <span class="num">${formatTime(p.started_at)}</span></span>
      </div>
      <button type="button" class="btn btn-secondary btn-sm btn-block queue-action queue-complete" data-action="complete" data-token="${p.token}" data-focus="complete:${p.token}">
        ${icon('check-circle', { size: 15 })}<span>Mark completed</span>
      </button>
    </li>`;
}

export const COLUMNS = [
  {
    key: 'waiting',
    title: 'Waiting',
    hint: 'Emergencies first, then by arrival',
    tone: 'waiting',
    item: waitingItem,
    empty: (dept) =>
      emptyState({
        icon: 'users',
        title: 'No one waiting',
        text: `New ${dept} registrations appear here.`,
        action: can('patients.register') ? { label: 'Register patient', href: `#/register?department=${encodeURIComponent(dept)}`, icon: 'user-plus', variant: 'secondary' } : null,
        compact: true,
      }),
  },
  {
    key: 'called',
    title: 'Called',
    hint: 'Oldest call first',
    tone: 'called',
    item: calledItem,
    empty: () =>
      emptyState({ icon: 'bell', title: 'No one called', text: 'Call next sends the first patient in line here.', compact: true }),
  },
  {
    key: 'in_consultation',
    title: 'In consultation',
    hint: 'With a doctor now',
    tone: 'consult',
    item: consultItem,
    empty: () =>
      emptyState({ icon: 'stethoscope', title: 'No consultations running', text: 'Start a consultation from the Called column.', compact: true }),
  },
];

export function columnShell(col) {
  return html`
    <section class="card is-flush queue-col tone-${col.tone}" aria-labelledby="queue-col-${col.key}">
      <header class="queue-col-head">
        <span class="queue-col-dot" aria-hidden="true"></span>
        <h3 class="queue-col-title" id="queue-col-${col.key}">${col.title}</h3>
        <span class="queue-col-count num" data-col-count="${col.key}">0</span>
        <span class="queue-col-hint">${col.hint}</span>
      </header>
      <div class="queue-col-body" data-col="${col.key}" aria-live="polite" aria-relevant="additions removals"></div>
    </section>`;
}

/** Signature of the fields a column displays (ticking text excluded) — re-render only on change. */
export function columnSignature(list) {
  return JSON.stringify(
    list.map((p) => [p.token, p.name, p.status, p.priority, p.queue_position, Math.round(p.estimated_wait_min ?? -1), p.called_at, p.started_at]),
  );
}

/* -------------------------------------------------------------- lookup */

export function lookupResult(p, { inView = false } = {}) {
  let facts;
  if (p.status === 'Waiting') {
    facts = html`
      <div class="queue-fact"><span>Position</span><b class="num">#${p.queue_position ?? '—'}</b></div>
      <div class="queue-fact"><span>Estimated wait</span><b class="num">${formatMinutes(p.estimated_wait_min)}</b></div>
      <div class="queue-fact"><span>Waiting for</span><b>${since(p.registered_at)}</b></div>`;
  } else if (p.status === 'Called') {
    facts = html`
      <div class="queue-fact"><span>Called at</span><b class="num">${formatTime(p.called_at)}</b></div>
      <div class="queue-fact"><span>Next step</span><b>Go to ${p.department}</b></div>`;
  } else if (p.status === 'In Consultation') {
    facts = html`
      <div class="queue-fact"><span>Started</span><b class="num">${formatTime(p.started_at)}</b></div>
      <div class="queue-fact"><span>Elapsed</span><b>${since(p.started_at, 'clock')}</b></div>`;
  } else {
    facts = html`
      <div class="queue-fact"><span>Completed</span><b class="num">${formatTime(p.completed_at)}</b></div>
      <div class="queue-fact"><span>Registered</span><b class="num">${formatTime(p.registered_at)}</b></div>`;
  }
  return html`
    <div class="queue-lookup-found${p.priority === 'Emergency' ? ' is-emergency' : ''}">
      <div class="queue-lookup-who">
        ${tokenTag(p.token, { size: 'md' })}
        <div class="queue-lookup-name">
          <p class="fw-bold truncate">${p.name}</p>
          <div class="queue-lookup-badges">${statusBadge(p.status)}${priorityBadge(p.priority, { hideNormal: true })}${deptChip(p.department, { size: 'sm' })}</div>
        </div>
      </div>
      <div class="queue-lookup-actions">
        ${!inView && p.status !== 'Completed'
          ? html`<button type="button" class="btn btn-ghost btn-sm" data-action="goto-dept" data-dept="${p.department}">${icon('list-ordered', { size: 15 })}<span>Show queue</span></button>`
          : ''}
        <button type="button" class="btn btn-secondary btn-sm" data-action="lookup-open" data-token="${p.token}">${icon('external-link', { size: 15 })}<span>Details</span></button>
      </div>
      <div class="queue-lookup-facts">${facts}</div>
    </div>`;
}
