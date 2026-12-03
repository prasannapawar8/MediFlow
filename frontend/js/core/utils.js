/**
 * Small, dependency-free helpers shared by every view.
 *
 * The `html` tagged template is the ONLY sanctioned way to build markup from data:
 *   el.innerHTML = html`<p>${patient.name}</p>`;          // name is escaped
 *   html`<ul>${items.map(i => html`<li>${i}</li>`)}</ul>`; // arrays are joined, nested html is NOT re-escaped
 *   html`<div>${raw(trustedSvg)}</div>`;                   // raw() opts out of escaping (trusted strings only)
 *   html`${cond && html`<b>shown</b>`}`;                   // null / undefined / false render as ''
 */

/* ------------------------------------------------------------------ html */

/**
 * A string that is already safe markup. Subclass of String, so it can be used anywhere a
 * string is expected (innerHTML, insertAdjacentHTML, template literals).
 * NOTE: concatenating with `+` produces a plain string, which WILL be escaped if you later
 * interpolate it into html``. Build with html`` all the way down, or wrap with raw().
 */
export class SafeHtml extends String {}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

export function escapeHtml(value) {
  if (value == null) return '';
  return String(value).replace(/[&<>"'`]/g, (ch) => ESCAPES[ch]);
}

/** Mark a trusted string as safe markup (no escaping). Never pass user data to raw(). */
export function raw(value) {
  if (value instanceof SafeHtml) return value;
  return new SafeHtml(value == null ? '' : String(value));
}

function renderValue(value) {
  if (value == null || value === false || value === true) return '';
  if (value instanceof SafeHtml) return value.toString();
  if (Array.isArray(value)) return value.map(renderValue).join('');
  return escapeHtml(value);
}

/** Auto-escaping tagged template. Returns a SafeHtml. */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i += 1) {
    out += renderValue(values[i]) + strings[i + 1];
  }
  return new SafeHtml(out);
}

/* ----------------------------------------------------------------- dates */

/**
 * Parse API timestamps. "2026-12-03T10:15:42" (local, no TZ), "2026-12-03" (local date)
 * and "10:15" (today at that time) are all treated as LOCAL time.
 */
export function parseISO(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const s = String(value);
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m) {
    const d = new Date();
    d.setHours(+m[1], +m[2], +(m[3] || 0), 0);
    return d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "10:15 AM". Accepts ISO datetimes or "HH:MM". Returns "—" for empty values. */
export function formatTime(iso) {
  const d = parseISO(iso);
  if (!d) return '—';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

/** "3 Dec 2026". */
export function formatDate(iso) {
  const d = parseISO(iso);
  if (!d) return '—';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Minutes elapsed since the timestamp (float, never negative). null for empty input. */
export function minutesSince(iso) {
  const d = parseISO(iso);
  if (!d) return null;
  return Math.max(0, (Date.now() - d.getTime()) / 60000);
}

/** "just now", "5 min ago", "2 h ago", "yesterday", then "3 Dec 2026". */
export function relativeTime(iso) {
  const d = parseISO(iso);
  if (!d) return '—';
  const min = (Date.now() - d.getTime()) / 60000;
  if (min < 1) return 'just now';
  if (min < 60) return `${Math.floor(min)} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  if (h < 48) return 'yesterday';
  return formatDate(d);
}

/** "~35 min", "1 h 10 min", "2 h", "< 1 min". Returns "—" for null/NaN. */
export function formatMinutes(min) {
  if (min == null || Number.isNaN(Number(min))) return '—';
  const total = Math.round(Number(min));
  if (total < 1) return '< 1 min';
  if (total < 60) return `~${total} min`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Local date as "YYYY-MM-DD". */
export function todayISO() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* --------------------------------------------------------------- numbers */

const INR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/** "₹1,200" (Indian digit grouping). Returns "—" for null. */
export function inr(n) {
  if (n == null || n === '' || Number.isNaN(Number(n))) return '—';
  return `₹${INR.format(Number(n))}`;
}

/** "1 patient" / "3 patients". */
export function plural(n, singular, pluralForm = `${singular}s`) {
  return `${n} ${Number(n) === 1 ? singular : pluralForm}`;
}

/* ----------------------------------------------------------------- misc */

/** "Riya Sharma" → "RS"; "Dr. Anil Deshmukh" → "AD". */
export function initials(name) {
  if (!name) return '?';
  const parts = String(name)
    .replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

export function debounce(fn, ms = 250) {
  let t;
  const debounced = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  debounced.cancel = () => clearTimeout(t);
  return debounced;
}

/** querySelector shortcut. */
export function $(sel, root = document) {
  return root.querySelector(sel);
}

/** querySelectorAll shortcut returning a real Array. */
export function $$(sel, root = document) {
  return Array.from(root.querySelectorAll(sel));
}
