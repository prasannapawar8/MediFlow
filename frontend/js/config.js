/**
 * MediFlow runtime configuration.
 *
 * API base resolution (first match wins):
 *   1. window.MEDIFLOW_API             (set by a same-origin classic script before main.js; no inline scripts: CSP)
 *   2. localStorage.mediflow_api       (localStorage.setItem('mediflow_api', 'http://host:8000/api'))
 *   3. Page opened from a static dev server (ports 5500, 5501, 5173, 4173, 3000) or file://
 *                                      → http://127.0.0.1:8000/api
 *   4. Anything else: the page is served by the MediFlow backend itself (any host/port, e.g. a
 *      hospital server on :8080 or behind a reverse proxy) → same origin `/api`
 */

const DEFAULT_REMOTE_API = 'http://127.0.0.1:8000/api';
/** Ports used by frontend-only static servers during development. */
const STATIC_DEV_PORTS = new Set(['5500', '5501', '5173', '4173', '3000']);

function readOverride() {
  try {
    if (typeof window !== 'undefined' && window.MEDIFLOW_API) return String(window.MEDIFLOW_API);
    const stored = window.localStorage?.getItem('mediflow_api');
    if (stored) return stored;
  } catch {
    /* localStorage can throw in private mode / sandboxed iframes */
  }
  return null;
}

export function resolveApiBase() {
  const override = readOverride();
  if (override) return override.trim().replace(/\/+$/, '');

  const { protocol, port, origin } = window.location;
  if (protocol === 'file:' || STATIC_DEV_PORTS.has(port)) return DEFAULT_REMOTE_API;
  // The backend serves the frontend (any port): same origin keeps the session cookie first-party.
  return `${origin}/api`;
}

export const API_BASE = resolveApiBase();

/** Polling intervals in milliseconds. */
export const POLL = Object.freeze({
  health: 15000,
  dashboard: 10000,
  queue: 5000,
  display: 5000,
});

/** Network timeout for every API request. */
export const REQUEST_TIMEOUT_MS = 12000;

/**
 * Fallback hospital name only. The real name comes from GET /api/config (set during first-run
 * setup or in Staff & settings): use `hospitalName()` from core/session.js.
 */
export const HOSPITAL_NAME = 'MediFlow Hospital';

export const config = Object.freeze({
  API_BASE,
  POLL,
  REQUEST_TIMEOUT_MS,
  HOSPITAL_NAME,
});

export default config;
