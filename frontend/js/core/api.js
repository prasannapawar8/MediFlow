/**
 * Thin fetch wrapper for the MediFlow API (see docs/API_CONTRACT.md). Sends the session cookie
 * (credentials: include) and the X-Requested-With CSRF header on every call; a 401 outside the
 * auth endpoints calls the handler registered with setUnauthorizedHandler() (main.js).
 * Every method returns parsed JSON or throws an ApiError whose `message` is safe to show
 * to the user as-is (e.g. in a toast).
 */
import { API_BASE, REQUEST_TIMEOUT_MS } from '../config.js';
import { progress } from './motion.js';

export class ApiError extends Error {
  /**
   * @param {string} message  human-readable message
   * @param {{status?: number, details?: any}} [info]
   *   status 0 = network failure / timeout; details = raw `detail` from the server
   */
  constructor(message, { status = 0, details = null, retryAfter = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    /** Seconds from the `Retry-After` header (429 login lockout), else null. */
    this.retryAfter = retryAfter;
  }

  get isNetwork() {
    return this.status === 0;
  }
}

const LOCATION_NOISE = new Set(['body', 'query', 'path', 'header']);

/** Flatten FastAPI's 422 `detail` array into "field: message; field: message". */
function flattenDetail(detail) {
  if (detail == null) return '';
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d) => {
        if (typeof d === 'string') return d;
        const field = (d.loc || []).filter((p) => !LOCATION_NOISE.has(p)).join('.');
        const msg = String(d.msg || 'Invalid value').replace(/^Value error,\s*/i, '');
        return field ? `${field}: ${msg}` : msg;
      })
      .join('; ');
  }
  if (typeof detail === 'object') return detail.message || detail.msg || JSON.stringify(detail);
  return String(detail);
}

function buildUrl(path, params) {
  const url = `${API_BASE}${path}`;
  if (!params) return url;
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') qs.append(k, v);
  });
  const s = qs.toString();
  return s ? `${url}?${s}` : url;
}

/**
 * Low-level request. Exported for the rare endpoint not covered by `api`.
 * @param {string} method
 * @param {string} path      path below /api, starting with "/"
 * @param {{body?: any, params?: object, timeout?: number}} [opts]
 */
/**
 * User actions (writes) show the top progress bar; reads, polling and
 * `{ silent: true }` calls (e.g. live what-if predictions) stay quiet.
 */
export async function request(method, path, options = {}) {
  const tracked = method !== 'GET' && !options.silent;
  if (tracked) progress.start();
  try {
    return await send(method, path, options);
  } finally {
    if (tracked) progress.done();
  }
}

/* ------------------------------------------------------------ session */

/**
 * Calls whose 401 means "wrong credentials / not signed in yet", not "your session expired".
 * Every other 401 triggers the global session-expired handler (main.js).
 */
const AUTH_EXEMPT = /^\/(auth\/(me|login|logout|signup)|setup)(\/|$)/;
let unauthorizedHandler = null;

/** main.js registers the "session expired" handler here (avoids an import cycle). */
export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = typeof fn === 'function' ? fn : null;
}

function parseRetryAfter(res) {
  const v = res.headers.get('Retry-After');
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, Math.round(secs));
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, Math.round((at - Date.now()) / 1000)) : null;
}

async function send(method, path, { body, params, timeout = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const init = {
    method,
    // The session is an HttpOnly cookie; X-Requested-With is the server's CSRF guard (contract §Auth).
    credentials: 'include',
    headers: { Accept: 'application/json', 'X-Requested-With': 'MediFlow' },
    signal: controller.signal,
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(buildUrl(path, params), init);
  } catch (err) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') {
      throw new ApiError('The MediFlow server took too long to respond. Please try again.', { status: 0 });
    }
    throw new ApiError('Cannot reach the MediFlow server', { status: 0, details: err?.message });
  }
  clearTimeout(timer);

  if (res.status === 204) return null;

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const detail = data && typeof data === 'object' ? data.detail : data;
    const message = flattenDetail(detail) || `Request failed (${res.status} ${res.statusText || 'error'})`;
    const error = new ApiError(message, {
      status: res.status,
      details: detail ?? null,
      retryAfter: res.status === 429 ? parseRetryAfter(res) : null,
    });
    if (res.status === 401 && !AUTH_EXEMPT.test(path) && unauthorizedHandler) {
      try {
        unauthorizedHandler(error, path);
      } catch (err) {
        console.error('[api] unauthorized handler failed', err);
      }
    }
    throw error;
  }
  return data;
}

const enc = encodeURIComponent;
const get = (path, params) => request('GET', path, { params });
const post = (path, body) => request('POST', path, { body: body ?? {} });
const put = (path, body) => request('PUT', path, { body: body ?? {} });
const patch = (path, body) => request('PATCH', path, { body: body ?? {} });

/* Session, staff and settings endpoints (contract §Setup, §Auth, §Users, §Admin, §System). */
const sessionApi = {
  /** GET /config (public): hospital_name, version, demo_mode, demo_accounts, allow_signup, needs_setup, payments */
  config: () => get('/config'),

  setup: {
    status: () => get('/setup/status'),
    /** body: { hospital_name, full_name, username, password } → { user } + session cookie */
    run: (body) => post('/setup', body),
  },

  auth: {
    /** → { user } + session cookie. 401 wrong credentials, 403 pending/disabled, 429 lockout */
    login: (username, password) => post('/auth/login', { username, password }),
    /** body: { full_name, username, password, role, department } → { user } (pending, no cookie) */
    signup: (body) => post('/auth/signup', body),
    logout: () => post('/auth/logout'),
    /** → { user } or 401 (never triggers the session-expired handler) */
    me: () => get('/auth/me'),
    changePassword: (current_password, new_password) =>
      post('/auth/change-password', { current_password, new_password }),
  },

  /** Admin only. */
  users: {
    /** params: { status } → [User] pending first */
    list: (params = {}) => get('/users', params),
    /** body: { full_name, username, password, role, department } → User (must_change_password) */
    create: (body) => post('/users', body),
    /** body: any of { full_name, role, department, status, password } → User */
    update: (id, body) => patch(`/users/${enc(id)}`, body),
  },

  /** Admin only. */
  admin: {
    /** Plain URL for an <a download> link: the browser sends the session cookie itself. */
    backupUrl: () => `${API_BASE}/admin/backup`,
    /** body: { hospital_name?, allow_signup? } → Config */
    saveSettings: (body) => put('/admin/settings', body),
  },
};

export const api = {
  base: API_BASE,
  ...sessionApi,

  health: () => get('/health'),
  departments: () => get('/departments'),
  stats: () => get('/stats'),
  activity: (limit = 20) => get('/activity', { limit }),

  patients: {
    /** body: patient fields + `payment` (a Payment object from collectPayment, or null = pay later) */
    register: (body) => post('/patients/register', body),
    /** params: { department, status, limit } */
    list: (params = {}) => get('/patients', params),
    get: (token) => get(`/patients/${enc(String(token).trim())}`),
    /** payment: a Payment object ({ method, reference? } or the Razorpay trio). 409 = already paid. */
    confirmPayment: (token, payment) => post(`/patients/${enc(token)}/confirm-payment`, payment),
    start: (token) => post(`/patients/${enc(token)}/start`),
    complete: (token) => post(`/patients/${enc(token)}/complete`),
  },

  queue: {
    get: (dept) => get(`/queue/${enc(dept)}`),
    callNext: (dept) => post(`/queue/${enc(dept)}/call-next`),
  },

  display: () => get('/display'),

  doctors: {
    list: (dept) => get('/doctors', { department: dept }),
    /** body: { name, department, qualification } */
    create: (body) => post('/doctors', body),
    setAvailability: (id, available) => put(`/doctors/${enc(id)}/availability`, { available: !!available }),
  },

  appointments: {
    /** body: appointment fields + `payment` (Payment object → Confirmed, null → Scheduled) */
    create: (body) => post('/appointments', body),
    /** params: { department, date, status } */
    list: (params = {}) => get('/appointments', params),
    setStatus: (id, status) => put(`/appointments/${enc(id)}/status`, { status }),
    /** payment: a Payment object. 409 = already paid. */
    confirmPayment: (id, payment) => post(`/appointments/${enc(id)}/confirm-payment`, payment),
  },

  payments: {
    /**
     * Razorpay order for online payment (server computes the amount; 503 when not configured).
     * body: { purpose: 'registration', department } | { purpose: 'appointment', appointment_id }
     * → { order_id, amount, currency, key_id }
     */
    order: (body) => post('/payments/order', body),
  },

  /** body: { queue_size, avg_service_time, hour_of_day, doctors_available } */
  // A computation, not a save — called on every slider move, so no progress bar.
  predict: (body) => request('POST', '/predict-waiting-time', { body, silent: true }),
  modelInfo: () => get('/model/info'),
};

export default api;
