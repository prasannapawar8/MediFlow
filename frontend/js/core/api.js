/**
 * Thin fetch wrapper for the MediFlow API (see docs/API_CONTRACT.md).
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
  constructor(message, { status = 0, details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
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

async function send(method, path, { body, params, timeout = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const init = { method, headers: { Accept: 'application/json' }, signal: controller.signal };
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
    throw new ApiError(message, { status: res.status, details: detail ?? null });
  }
  return data;
}

const enc = encodeURIComponent;
const get = (path, params) => request('GET', path, { params });
const post = (path, body) => request('POST', path, { body: body ?? {} });
const put = (path, body) => request('PUT', path, { body: body ?? {} });

export const api = {
  base: API_BASE,

  health: () => get('/health'),
  departments: () => get('/departments'),
  stats: () => get('/stats'),
  activity: (limit = 20) => get('/activity', { limit }),

  patients: {
    register: (body) => post('/patients/register', body),
    /** params: { department, status, limit } */
    list: (params = {}) => get('/patients', params),
    get: (token) => get(`/patients/${enc(String(token).trim())}`),
    /** body: { payment_id, amount } */
    confirmPayment: (token, body) => post(`/patients/${enc(token)}/confirm-payment`, body),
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
    create: (body) => post('/appointments', body),
    /** params: { department, date, status } */
    list: (params = {}) => get('/appointments', params),
    setStatus: (id, status) => put(`/appointments/${enc(id)}/status`, { status }),
    /** body: { payment_id, amount } */
    confirmPayment: (id, body) => post(`/appointments/${enc(id)}/confirm-payment`, body),
  },

  /** body: { queue_size, avg_service_time, hour_of_day, doctors_available } */
  // A computation, not a save — called on every slider move, so no progress bar.
  predict: (body) => request('POST', '/predict-waiting-time', { body, silent: true }),
  modelInfo: () => get('/model/info'),
};

export default api;
