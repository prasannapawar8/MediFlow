/**
 * Presentational helpers. Every function returns a SafeHtml string for use inside html``.
 *
 *   statusBadge('Waiting')                     → <span class="badge badge-waiting">…Waiting</span>
 *   priorityBadge('Emergency')                 → red badge with siren icon ('' for Normal if { hideNormal: true })
 *   deptChip('Cardiology')                     → chip with department colour + icon
 *   avatar('Riya Sharma', { color, size })     → initials circle
 *   tokenTag('T009', { size: 'lg' })           → monospace token pill
 *   statCard({ label, value, icon, tone, hint })
 *   emptyState({ icon, title, text, action })  → action: SafeHtml or { label, href, icon }
 *   errorState({ title, message, retry: true }) → card with a [data-action="retry"] button
 *   skeleton(rows, { avatar })                 → shimmer placeholder lines
 *   sectionHeader(title, actionsHtml, { subtitle, icon })
 *   segmented(name, options, value)            → radio-based segmented control (works with FormData)
 *   switchControl({ name, checked, label, id })
 *   progressBar(value, max, { tone, label })
 *   kbd('Ctrl', 'K')
 */
import { html, initials } from '../core/utils.js';
import { deptMeta } from '../core/departments.js';
import { icon } from './icons.js';

/* --------------------------------------------------------------- badges */

const STATUS_TONE = {
  // patients
  waiting: 'waiting',
  called: 'called',
  'in consultation': 'consult',
  completed: 'done',
  // appointments
  scheduled: 'called',
  confirmed: 'waiting',
  cancelled: 'danger',
};

/** Badge for patient or appointment status. Text is always shown (colour is never the only signal). */
export function statusBadge(status, { size = '' } = {}) {
  const tone = STATUS_TONE[String(status || '').toLowerCase()] || 'neutral';
  return html`<span class="badge badge-${tone}${size ? ` badge-${size}` : ''}"><span class="badge-dot" aria-hidden="true"></span>${status || 'Unknown'}</span>`;
}

export function priorityBadge(priority, { hideNormal = false, size = '' } = {}) {
  const p = priority || 'Normal';
  if (p === 'Emergency') {
    return html`<span class="badge badge-danger badge-strong${size ? ` badge-${size}` : ''}">${icon('siren', { size: 13 })}Emergency</span>`;
  }
  if (hideNormal) return html``;
  return html`<span class="badge badge-neutral${size ? ` badge-${size}` : ''}">${p}</span>`;
}

/** Generic badge: badge('Model', 'consult', 'cpu'). Tones: waiting called consult done danger neutral. */
export function badge(text, tone = 'neutral', iconName = '') {
  return html`<span class="badge badge-${tone}">${iconName ? icon(iconName, { size: 13 }) : ''}${text}</span>`;
}

/* ---------------------------------------------------------- identities */

export function deptChip(name, { size = '', iconOnly = false } = {}) {
  const meta = deptMeta(name);
  return html`<span class="chip chip-dept${size ? ` chip-${size}` : ''}" style="--dept: ${meta.color}" title="${meta.name}">${icon(meta.icon, { size: size === 'lg' ? 16 : 14 })}${iconOnly ? html`<span class="sr-only">${meta.name}</span>` : html`<span>${meta.name}</span>`}</span>`;
}

/** Department icon in a tinted rounded square. */
export function deptIcon(name, { size = 36 } = {}) {
  const meta = deptMeta(name);
  return html`<span class="dept-icon" style="--dept: ${meta.color}; --size: ${size}px" aria-hidden="true">${icon(meta.icon, { size: Math.round(size * 0.5) })}</span>`;
}

export function avatar(name, { color = '', size = 36 } = {}) {
  return html`<span class="avatar" style="${color ? `--avatar: ${color}; ` : ''}--size: ${size}px" aria-hidden="true">${initials(name)}</span>`;
}

/** Token pill in mono: tokenTag('T009'), tokenTag('T009', { size: 'lg' }). */
export function tokenTag(token, { size = '' } = {}) {
  return html`<span class="token${size ? ` token-${size}` : ''}">${token || '—'}</span>`;
}

/* ---------------------------------------------------------------- cards */

/**
 * @param {{ label: string, value: any, icon?: string, tone?: 'primary'|'waiting'|'called'|'consult'|'done'|'success'|'warning'|'info'|'danger'|'neutral', hint?: any, compact?: boolean }} o
 */
export function statCard({ label, value, icon: iconName = '', tone = 'primary', hint = '', compact = false } = {}) {
  return html`<div class="stat-card tone-${tone}${compact ? ' stat-card-compact' : ''}">
      ${iconName ? html`<span class="stat-icon" aria-hidden="true">${icon(iconName, { size: compact ? 18 : 20 })}</span>` : ''}
      <div class="stat-body">
        <p class="stat-label">${label}</p>
        <p class="stat-value">${value ?? '—'}</p>
        ${hint ? html`<p class="stat-hint">${hint}</p>` : ''}
      </div>
    </div>`;
}

function renderAction(action) {
  if (!action) return '';
  if (typeof action === 'object' && !(action instanceof String) && action.label) {
    const cls = `btn ${action.variant ? `btn-${action.variant}` : 'btn-primary'}`;
    const inner = html`${action.icon ? icon(action.icon, { size: 16 }) : ''}<span>${action.label}</span>`;
    return action.href
      ? html`<a class="${cls}" href="${action.href}">${inner}</a>`
      : html`<button type="button" class="${cls}" data-action="${action.action || 'empty-action'}">${inner}</button>`;
  }
  return action; // SafeHtml
}

export function emptyState({ icon: iconName = 'info', title = 'Nothing here yet', text = '', action = null, compact = false } = {}) {
  return html`<div class="empty${compact ? ' empty-compact' : ''}">
      <span class="empty-icon" aria-hidden="true">${icon(iconName, { size: compact ? 20 : 24 })}</span>
      <p class="empty-title">${title}</p>
      ${text ? html`<p class="empty-text">${text}</p>` : ''}
      ${action ? html`<div class="empty-action">${renderAction(action)}</div>` : ''}
    </div>`;
}

/**
 * Friendly error card. Bind the retry yourself:
 *   el.innerHTML = errorState({ message: err.message });
 *   el.querySelector('[data-action="retry"]').onclick = load;
 */
export function errorState({
  title = 'Couldn’t load this data',
  message = 'Cannot reach the MediFlow server',
  retry = true,
  retryLabel = 'Try again',
  compact = false,
} = {}) {
  return html`<div class="error-card${compact ? ' error-card-compact' : ''}" role="alert">
      <span class="error-card-icon" aria-hidden="true">${icon('wifi-off', { size: 22 })}</span>
      <div class="error-card-body">
        <p class="error-card-title">${title}</p>
        <p class="error-card-text">${message}</p>
      </div>
      ${retry ? html`<button type="button" class="btn btn-secondary btn-sm" data-action="retry">${icon('refresh', { size: 15 })}<span>${retryLabel}</span></button>` : ''}
    </div>`;
}

const SKELETON_WIDTHS = [92, 76, 84, 64, 88, 70, 80, 58];

export function skeleton(rows = 3, { avatar: withAvatar = false, height = 12 } = {}) {
  return html`<div class="skeleton-group" aria-busy="true" aria-label="Loading">
      ${Array.from({ length: rows }, (_, i) =>
        withAvatar
          ? html`<div class="skeleton-row"><span class="skeleton skeleton-circle"></span><span class="skeleton skeleton-line" style="width: ${SKELETON_WIDTHS[i % 8]}%; height: ${height}px"></span></div>`
          : html`<span class="skeleton skeleton-line" style="width: ${SKELETON_WIDTHS[i % 8]}%; height: ${height}px"></span>`,
      )}
    </div>`;
}

export function sectionHeader(title, actionsHtml = '', { subtitle = '', icon: iconName = '' } = {}) {
  return html`<div class="section-header">
      <div class="section-heading">
        <h2 class="section-title">${iconName ? icon(iconName, { size: 18 }) : ''}${title}</h2>
        ${subtitle ? html`<p class="section-sub">${subtitle}</p>` : ''}
      </div>
      ${actionsHtml ? html`<div class="section-actions">${actionsHtml}</div>` : ''}
    </div>`;
}

/* ---------------------------------------------------------------- forms */

/**
 * Segmented control built from radio inputs (native keyboard support, FormData-friendly).
 * options: ['Male', 'Female'] or [{ value, label, icon }]
 */
export function segmented(name, options = [], value = '', { label = '', size = '' } = {}) {
  const opts = options.map((o) => (typeof o === 'object' ? o : { value: o, label: o }));
  return html`<div class="segmented${size ? ` segmented-${size}` : ''}" role="radiogroup" ${label ? html`aria-label="${label}"` : ''}>
      ${opts.map(
        (o) => html`<label class="segmented-item">
          <input type="radio" name="${name}" value="${o.value}" ${String(o.value) === String(value) ? 'checked' : ''}>
          <span>${o.icon ? icon(o.icon, { size: 15 }) : ''}${o.label}</span>
        </label>`,
      )}
    </div>`;
}

/** Toggle switch (checkbox with role=switch). */
export function switchControl({ name = '', checked = false, label = '', id = '', disabled = false, hint = '' } = {}) {
  return html`<label class="switch"${id ? html` for="${id}"` : ''}>
      <input type="checkbox" role="switch" ${name ? html`name="${name}"` : ''} ${id ? html`id="${id}"` : ''} ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
      <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
      ${label ? html`<span class="switch-text"><span class="switch-label">${label}</span>${hint ? html`<span class="switch-hint">${hint}</span>` : ''}</span>` : ''}
    </label>`;
}

export function progressBar(value = 0, max = 100, { tone = 'primary', label = '' } = {}) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return html`<div class="progress tone-${tone}" role="progressbar" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${value}" ${label ? html`aria-label="${label}"` : ''}>
      <span class="progress-bar" style="width: ${pct.toFixed(1)}%"></span>
    </div>`;
}

export function kbd(...keys) {
  return html`<span class="kbd-group">${keys.map((k) => html`<kbd class="kbd">${k}</kbd>`)}</span>`;
}

export function spinner({ size = 18 } = {}) {
  return html`<span class="spinner" style="--size: ${size}px" role="status" aria-label="Loading"></span>`;
}
