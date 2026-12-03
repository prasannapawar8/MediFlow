/**
 * Tiny shared state: a departments cache, the last health result and an event bus.
 *
 * Events in use:
 *   'data:changed'  payload { source?: string }  — emit after ANY successful write action
 *   'health'        payload { online, modelLoaded, data, error }  — every health poll (main.js)
 *   'theme:changed' payload 'light' | 'dark'
 *   'route:changed' payload { id, query }
 */
import { api } from './api.js';

/* ------------------------------------------------------------ event bus */

const listeners = new Map();

/** Subscribe. Returns an unsubscribe function — call it in your view cleanup. */
export function on(event, cb) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(cb);
  return () => off(event, cb);
}

export function off(event, cb) {
  listeners.get(event)?.delete(cb);
}

export function emit(event, payload) {
  listeners.get(event)?.forEach((cb) => {
    try {
      cb(payload);
    } catch (err) {
      console.error(`[store] listener for "${event}" failed`, err);
    }
  });
}

/* ---------------------------------------------------------- departments */

const DEPT_TTL_MS = 30000;
let deptCache = null;
let deptFetchedAt = 0;
let deptInflight = null;

/**
 * Cached GET /api/departments. The cache lives 30 s and is cleared on 'data:changed'.
 * Pass force=true when you need live counts (waiting, doctors_available, estimates).
 * @returns {Promise<Array>}
 */
export function getDepartments(force = false) {
  const fresh = deptCache && Date.now() - deptFetchedAt < DEPT_TTL_MS;
  if (!force && fresh) return Promise.resolve(deptCache);
  if (deptInflight) return deptInflight;
  deptInflight = api
    .departments()
    .then((list) => {
      deptCache = Array.isArray(list) ? list : [];
      deptFetchedAt = Date.now();
      return deptCache;
    })
    .finally(() => {
      deptInflight = null;
    });
  return deptInflight;
}

/** Department names only (cached). */
export async function getDepartmentNames(force = false) {
  return (await getDepartments(force)).map((d) => d.name);
}

on('data:changed', () => {
  deptFetchedAt = 0;
});

/* --------------------------------------------------------------- health */

let lastHealth = { online: null, modelLoaded: false, data: null, error: null };

/** Last health result published by main.js (online is null before the first check). */
export function getHealth() {
  return lastHealth;
}

export function setHealth(value) {
  lastHealth = value;
  emit('health', value);
}
