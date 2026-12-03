/**
 * Session store: the signed-in user, the public server config and ONE permission map.
 *
 *   import { getUser, can, canView, hospitalName, onSession } from '../core/session.js';
 *   if (can('doctors.create')) …                 // show "Add doctor"
 *   hospitalName()                               // from GET /api/config, falls back to config.js
 *   const off = onSession(({ user, config }) => …);   // fires on sign-in, sign-out, config change
 *
 * The permission map mirrors the table in docs/API_CONTRACT.md (§Permissions) — the backend's
 * app/core/permissions.py is the authority; this copy only decides what the UI shows.
 */
import { HOSPITAL_NAME } from '../config.js';
import { api } from './api.js';
import { emit, on } from './store.js';

export const ROLES = Object.freeze(['admin', 'reception', 'doctor']);

export const ROLE_LABEL = Object.freeze({ admin: 'Admin', reception: 'Reception', doctor: 'Doctor' });

const ALL = ROLES;
const DESK = ['admin', 'reception'];
const ADMIN = ['admin'];

/**
 * action → roles allowed. Writes follow the contract table; every signed-in role may read
 * everything except `/users` and the admin endpoints.
 */
export const PERMISSIONS = Object.freeze({
  'patients.register': DESK, //          POST /patients/register
  'patients.pay': DESK, //               POST /patients/{t}/confirm-payment
  'queue.advance': ALL, //               POST /patients/{t}/start|complete, /queue/{d}/call-next
  'doctors.create': ADMIN, //            POST /doctors
  'doctors.availability': DESK, //       PUT  /doctors/{id}/availability
  'appointments.create': DESK, //        POST /appointments
  'appointments.pay': DESK, //           POST /appointments/{id}/confirm-payment
  'appointments.status': ALL, //         PUT  /appointments/{id}/status
  'payments.order': DESK, //             POST /payments/order
  predict: ALL, //                       POST /predict-waiting-time
  'users.manage': ADMIN, //              /users (all methods)
  'admin.backup': ADMIN, //              GET  /admin/backup
  'admin.settings': ADMIN, //            PUT  /admin/settings
  // Screens only (the API still lets doctors read these lists: other screens use them).
  'doctors.view': DESK, //               #/doctors     — roster management is a front-desk job
  'departments.view': DESK, //           #/departments — fees & load overview for the desk
});

/** Screens that need a permission beyond being signed in. */
const ROUTE_PERMISSION = Object.freeze({
  register: 'patients.register',
  staff: 'users.manage',
  doctors: 'doctors.view',
  departments: 'departments.view',
});

/** Routes that work without a session. */
export const PUBLIC_ROUTES = new Set(['login', 'signup', 'setup', 'display']);

/** Full-screen auth routes (no sidebar / topbar). */
export const AUTH_ROUTES = new Set(['login', 'signup', 'setup', 'change-password']);

let user = null;
let config = null;
let lastError = null; // ApiError from the last refreshSession() config fetch (server unreachable…)

const EVENT = 'session:changed';

/*
 * "This browser has signed in before" hint. The session cookie is HttpOnly (JS can't see it),
 * so without a hint every signed-out visit would call /auth/me just to get a 401 (noise in the
 * console and the server log). The hint holds no secret: if it is wrong in either direction
 * the worst case is one extra sign-in prompt or one 401.
 */
const HINT_KEY = 'mediflow_session_hint';

function writeHint(signedIn) {
  try {
    if (signedIn) localStorage.setItem(HINT_KEY, '1');
    else localStorage.removeItem(HINT_KEY);
  } catch {
    /* storage disabled: we simply always ask the server */
  }
}

function readHint() {
  try {
    return localStorage.getItem(HINT_KEY) === '1';
  } catch {
    return true;
  }
}

function publish(reason) {
  writeHint(!!user);
  emit(EVENT, { user, config, reason });
}

/* --------------------------------------------------------------- read */

export const getUser = () => user;
export const getConfig = () => config;
export const isSignedIn = () => !!user;
/** Why the config could not be loaded (null when it loaded). */
export const getSessionError = () => lastError;

/** Hospital name: server config → fallback constant. */
export function hospitalName() {
  return (config && config.hospital_name) || HOSPITAL_NAME;
}

/**
 * How to greet someone: "Asha Patil" → "Asha"; "Dr. Meera Kulkarni" → "Dr. Kulkarni";
 * "R. Kulkarni" → "R. Kulkarni" (an initial alone reads oddly).
 */
export function greetingName(who = user) {
  const full = String(who?.full_name || '').trim().replace(/\s+/g, ' ');
  if (!full) return '';
  const dr = /^dr\.?\s+/i.test(full);
  const parts = full.replace(/^dr\.?\s+/i, '').split(' ');
  if (dr) return `Dr. ${parts[parts.length - 1]}`;
  if (/^[A-Za-z]\.?$/.test(parts[0])) return parts.join(' ');
  return parts[0];
}

/** `can('doctors.create')` — false when signed out or the action is unknown. */
export function can(action, who = user) {
  if (!who || who.status !== 'active') return false;
  const roles = PERMISSIONS[action];
  if (!roles) {
    console.warn(`[session] unknown permission "${action}"`);
    return false;
  }
  return roles.includes(who.role);
}

/** May the current user open this route? Public routes are always viewable. */
export function canView(routeId, who = user) {
  if (PUBLIC_ROUTES.has(routeId)) return true;
  if (!who) return false;
  const action = ROUTE_PERMISSION[routeId];
  return action ? can(action, who) : true;
}

/** The screen a user lands on: doctors open their department's queue. */
export function homePath(who = user) {
  if (who?.role === 'doctor' && who.department) {
    return `/queue?department=${encodeURIComponent(who.department)}`;
  }
  return '/dashboard';
}

/* -------------------------------------------------------------- write */

export function setUser(next, reason = 'user') {
  user = next ? { ...next } : null;
  publish(reason);
}

/** Merge fields into the current user (e.g. must_change_password: false). */
export function patchUser(fields) {
  if (!user) return;
  user = { ...user, ...fields };
  publish('user');
}

export function setConfig(next, reason = 'config') {
  config = next ? { ...next } : null;
  publish(reason);
}

export function patchConfig(fields) {
  config = { ...(config || {}), ...fields };
  publish('config');
}

export function clearSession(reason = 'signed-out') {
  user = null;
  publish(reason);
}

/**
 * Load GET /config and GET /auth/me in parallel (boot, and "Try again" on the login screen).
 * A 401 from /auth/me simply means "signed out". Resolves { user, config, error }.
 */
export async function refreshSession(reason = 'refresh') {
  const [cfg, me] = await Promise.allSettled([
    api.config(),
    readHint() ? api.auth.me() : Promise.resolve(null),
  ]);
  if (cfg.status === 'fulfilled') {
    config = cfg.value ? { ...cfg.value } : null;
    lastError = null;
  } else {
    lastError = cfg.reason;
  }
  user = me.status === 'fulfilled' && me.value?.user ? { ...me.value.user } : null;
  publish(reason);
  // Server unreachable is not "signed out": keep the hint so the next boot asks again.
  if (me.status === 'rejected' && me.reason?.status !== 401) writeHint(true);
  return { user, config, error: lastError };
}

/** Re-read the public config only (after setup or a settings change). */
export async function refreshConfig() {
  try {
    setConfig(await api.config());
  } catch (err) {
    console.warn('[session] config refresh failed', err);
  }
  return config;
}

/** Subscribe to session changes. Returns an unsubscribe function. */
export function onSession(cb) {
  return on(EVENT, cb);
}
