/**
 * MediFlow runtime configuration.
 *
 * API base resolution (first match wins):
 *   1. window.MEDIFLOW_API             (set in a <script> before main.js, e.g. for demos)
 *   2. localStorage.mediflow_api       (localStorage.setItem('mediflow_api', 'http://host:8000/api'))
 *   3. Page served by FastAPI itself   (port 8000, or default port 80/443 behind the API) → same origin
 *   4. Anything else (static server on another port, file://) → http://127.0.0.1:8000/api
 */

const DEFAULT_REMOTE_API = 'http://127.0.0.1:8000/api';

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
  if (protocol === 'file:') return DEFAULT_REMOTE_API;
  // FastAPI serves the frontend on :8000 (or on the default port when deployed behind it).
  if (port === '8000' || port === '') return `${origin}/api`;
  return DEFAULT_REMOTE_API;
}

export const API_BASE = resolveApiBase();

/** Razorpay public key. A placeholder key switches payments to the demo modal. */
export const RAZORPAY_KEY = 'rzp_test_REPLACE_ME';

/** Polling intervals in milliseconds. */
export const POLL = Object.freeze({
  health: 15000,
  dashboard: 10000,
  queue: 5000,
  display: 5000,
});

/** Network timeout for every API request. */
export const REQUEST_TIMEOUT_MS = 12000;

/** Name shown on the display board, payment sheet and printed slip. */
export const HOSPITAL_NAME = 'MediFlow Hospital';

export const config = Object.freeze({
  API_BASE,
  RAZORPAY_KEY,
  POLL,
  REQUEST_TIMEOUT_MS,
  HOSPITAL_NAME,
});

export default config;
