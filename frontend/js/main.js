/**
 * MediFlow boot: session (config + current user), route guard, theme, router, shell behaviour
 * (sidebar drawer, account menu, role-aware nav, clock, health badge, quick token lookup) and
 * the global error boundary.
 */
import { POLL, API_BASE } from './config.js';
import { api, setUnauthorizedHandler } from './core/api.js';
import { defineRoutes, startRouter, navigate, reload } from './core/router.js';
import { createPoller } from './core/poller.js';
import { emit, on, setHealth, getHealth } from './core/store.js';
import {
  AUTH_ROUTES, PUBLIC_ROUTES, can, canView, clearSession, getConfig, getUser, homePath,
  hospitalName, onSession, refreshSession, ROLE_LABEL,
} from './core/session.js';
import { mountAccountMenu } from './components/account.js';
import { html, $, $$ } from './core/utils.js';
import { icon } from './components/icons.js';
import { toast } from './components/toast.js';
import { openPatientDrawer, closeDrawer } from './components/drawer.js';
import { closeAllModals } from './components/modal.js';
import {
  EASE_OUT, hideSplash, initSpotlight, progress, reducedMotion, slidingMarker, swapText,
} from './core/motion.js';

/* ------------------------------------------------------------- routes */

const ROUTES = [
  { id: 'dashboard', title: 'Dashboard', subtitle: 'Today at a glance' },
  { id: 'register', title: 'Register Patient', subtitle: 'New walk-in registration and token' },
  { id: 'queue', title: 'Queue', subtitle: 'Live department queues' },
  { id: 'appointments', title: 'Appointments', subtitle: 'Book and manage appointments' },
  { id: 'predict', title: 'AI Prediction', subtitle: 'Waiting-time model' },
  { id: 'doctors', title: 'Doctors', subtitle: 'Availability and roster' },
  { id: 'departments', title: 'Departments', subtitle: 'Fees, doctors and live load' },
  { id: 'display', title: 'Queue Display Board', subtitle: 'Waiting-room screen' },
  { id: 'staff', title: 'Staff & settings', subtitle: 'Accounts, sign-up requests and hospital settings' },
  { id: 'login', title: 'Sign in', subtitle: '' },
  { id: 'signup', title: 'Create staff account', subtitle: '' },
  { id: 'setup', title: 'Set up MediFlow', subtitle: '' },
  { id: 'change-password', title: 'Choose a new password', subtitle: '' },
].map((r) => ({
  ...r,
  load: () => {
    // A role that cannot use a screen gets a polite explanation instead of API errors.
    if (!canView(r.id)) {
      hideSplash();
      return Promise.resolve({ default: noAccessView(r) });
    }
    progress.start();
    return import(`./views/${r.id}.js`).finally(() => {
      progress.done();
      hideSplash();
    });
  },
}));

function noAccessView(route) {
  return {
    id: route.id,
    title: route.title,
    subtitle: 'Not available for your role',
    mount(el) {
      const user = getUser();
      const role = ROLE_LABEL[user?.role] || 'your';
      el.innerHTML = html`<div class="boundary-card card access-card" role="status">
          <span class="boundary-icon tone-primary">${icon('lock', { size: 24 })}</span>
          <h2 class="boundary-title">You don’t have access to ${route.title}</h2>
          <p class="boundary-text">This screen isn’t part of the ${role} role. If you need it for your work, ask an administrator to change your role.</p>
          <div class="row row-center">
            <a class="btn btn-primary" href="#${homePath()}">${icon('arrow-left', { size: 16 })}<span>Back to my home screen</span></a>
          </div>
        </div>`;
    },
  };
}

const notFoundView = {
  id: '404',
  title: 'Page not found',
  subtitle: '',
  mount(el) {
    el.innerHTML = html`<div class="boundary-card card">
        <span class="boundary-icon tone-neutral">${icon('search', { size: 24 })}</span>
        <h2 class="boundary-title">This page doesn’t exist</h2>
        <p class="boundary-text">The address <code class="mono">${location.hash}</code> doesn’t match any screen.</p>
        <div class="row row-center">
          <a class="btn btn-primary" href="#${homePath()}">${icon('layout-dashboard', { size: 16 })}<span>Go to my home screen</span></a>
        </div>
      </div>`;
  },
};

/** Error boundary: a view module failed to load, or its mount() threw. */
function renderViewError(el, err, { title, phase }) {
  const loadFailed = phase === 'load';
  el.innerHTML = html`<div class="boundary-card card" role="alert">
      <span class="boundary-icon tone-danger">${icon('alert-triangle', { size: 24 })}</span>
      <h2 class="boundary-title">${loadFailed ? `The ${title} screen couldn’t load` : `Something went wrong on ${title}`}</h2>
      <p class="boundary-text">${loadFailed
        ? 'The screen’s code could not be loaded. Check that the server is running, then try again.'
        : 'An unexpected error stopped this screen from rendering. Your data is safe; try again or go back to the dashboard.'}</p>
      <details class="boundary-details">
        <summary>Technical details</summary>
        <pre class="mono">${err?.stack || err?.message || String(err)}</pre>
      </details>
      <div class="row row-center">
        <button type="button" class="btn btn-primary" data-action="retry">${icon('refresh', { size: 16 })}<span>Try again</span></button>
        <a class="btn btn-secondary" href="#/dashboard">Go to dashboard</a>
      </div>
    </div>`;
  el.querySelector('[data-action="retry"]').addEventListener('click', () => reload());
}

/* -------------------------------------------------------------- theme */

const THEME_KEY = 'mediflow_theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

function storedTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0B1220' : '#F4F7FB');
  const btn = $('#theme-toggle');
  if (btn) {
    const next = theme === 'dark' ? 'light' : 'dark';
    btn.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon', { size: 18 });
    btn.setAttribute('aria-label', `Switch to ${next} theme`);
    btn.title = `Switch to ${next} theme`;
  }
  emit('theme:changed', theme);
}

/** Swap themes with a circular reveal from `origin` (falls back to a colour fade). */
function switchTheme(next, origin) {
  if (!document.startViewTransition || reducedMotion()) {
    document.documentElement.classList.add('theme-transition');
    applyTheme(next);
    setTimeout(() => document.documentElement.classList.remove('theme-transition'), 300);
    return;
  }
  const rect = origin?.getBoundingClientRect();
  const x = rect ? rect.left + rect.width / 2 : window.innerWidth;
  const y = rect ? rect.top + rect.height / 2 : 0;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const root = document.documentElement;
  root.classList.add('theme-reveal');
  const transition = document.startViewTransition(() => applyTheme(next));
  transition.finished.finally(() => root.classList.remove('theme-reveal'));
  transition.ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: 480, easing: EASE_OUT, pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
}

function toggleTheme(origin) {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* ignore */
  }
  switchTheme(next, origin);
}

function initTheme() {
  applyTheme(storedTheme() || (media.matches ? 'dark' : 'light'));
  media.addEventListener?.('change', (e) => {
    if (!storedTheme()) applyTheme(e.matches ? 'dark' : 'light');
  });
  $('#theme-toggle')?.addEventListener('click', () => toggleTheme($('#theme-toggle')));
  // Screens without the topbar (auth) ask for a toggle through the bus.
  on('theme:toggle', (payload) => toggleTheme(payload?.origin || null));
}

/* ------------------------------------------------------- sidebar/nav */

function setNavOpen(open) {
  document.body.classList.toggle('nav-open', open);
  $('#nav-toggle')?.setAttribute('aria-expanded', String(open));
  if (open) $('#sidebar .nav-link.is-active, #sidebar .nav-link')?.focus({ preventScroll: true });
}

let updateNavMarker = () => {};

function initNavMarker() {
  const nav = $('#sidebar .nav');
  if (!nav) return;
  nav.classList.add('has-marker');
  updateNavMarker = slidingMarker(nav, '.nav-link.is-active');
  window.addEventListener('resize', () => updateNavMarker());
}

function initSidebar() {
  initNavMarker();
  $('#nav-toggle')?.addEventListener('click', () => setNavOpen(!document.body.classList.contains('nav-open')));
  $('#sidebar-scrim')?.addEventListener('click', () => setNavOpen(false));
  $$('#sidebar .nav-link').forEach((a) => a.addEventListener('click', () => setNavOpen(false)));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('nav-open')) setNavOpen(false);
  });
  window.matchMedia('(min-width: 1024px)').addEventListener?.('change', (e) => {
    if (e.matches) setNavOpen(false);
  });
}

function onRouteChange({ id, query }) {
  // Overlays belong to the screen that opened them.
  closeAllModals();
  closeDrawer();
  $$('#sidebar .nav-link').forEach((a) => {
    const active = a.dataset.route === id;
    a.classList.toggle('is-active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  updateNavMarker();
  document.body.classList.toggle('is-display', id === 'display');
  document.body.classList.toggle('is-auth', AUTH_ROUTES.has(id));
  document.documentElement.classList.remove('boot-display', 'boot-display-light', 'boot-auth');
  document.body.dataset.route = id;
  emit('route:changed', { id, query });
}

function setHeader({ title, subtitle }) {
  const t = $('#page-title');
  const s = $('#page-subtitle');
  swapText(t, title || '');
  if (s) {
    swapText(s, subtitle || '');
    s.hidden = !subtitle;
  }
}

/* ------------------------------------------------------------ session */

/** "#/queue?department=ENT" → kept for ?next=, or '' when it is just the home screen. */
function nextFrom(hash) {
  const h = String(hash || '');
  if (!h.startsWith('#/') || h === '#/' || h === '#/dashboard') return '';
  if (/^#\/(login|signup|setup|change-password)(\?|\/|$)/.test(h)) return '';
  return h;
}

const withNext = (path, hash) => {
  const n = nextFrom(hash);
  return n ? `${path}?next=${encodeURIComponent(n)}` : path;
};

/**
 * Route guard (runs before every render): first-run setup, sign-in, forced password change.
 * Returns a redirect path or null.
 */
function guard({ id, query, hash }) {
  if (id === 'display') return null; // the waiting-room board is public
  const cfg = getConfig();
  const user = getUser();
  if (cfg?.needs_setup) return id === 'setup' ? null : '/setup';
  if (id === 'setup') return user ? homePath() : '/login';
  if (!user) {
    if (PUBLIC_ROUTES.has(id)) return null;
    return withNext('/login', hash);
  }
  const fromAuth = id === 'login' || id === 'signup' || id === 'change-password';
  const target = fromAuth ? query.get('next') : hash;
  if (user.must_change_password) return id === 'change-password' ? null : withNext('/change-password', target);
  if (fromAuth) return nextFrom(target).slice(1) || homePath();
  return null;
}

let expiryNotified = false;

/** Any API call answered 401: the session ended (expired, revoked or signed out elsewhere). */
function onSessionExpired() {
  if (!getUser()) return; // already handled (several polls can fail at once)
  const hash = window.location.hash;
  clearSession('expired');
  closeAllModals();
  closeDrawer();
  if (!expiryNotified) {
    expiryNotified = true;
    toast.warning('Sign in again to carry on where you left off.', { title: 'Session expired', duration: 8000 });
  }
  navigate(withNext('/login', hash), { replace: true });
}

/** Nav items a role can't use are hidden (the route itself still explains, if typed in). */
function applyNavPermissions() {
  $$('#sidebar .nav-link[data-route]').forEach((a) => {
    const li = a.closest('li');
    if (li) li.hidden = !canView(a.dataset.route);
  });
  // A group whose links are all hidden (e.g. "Hospital" for doctors) loses its heading too.
  $$('#sidebar .nav-group').forEach((group) => {
    group.hidden = !group.querySelector('.nav-list > li:not([hidden])');
  });
  updateNavMarker();
}

function applyBranding() {
  const name = hospitalName();
  const caption = $('#brand-caption');
  if (caption) {
    caption.textContent = name;
    caption.title = name;
  }
  const version = getConfig()?.version;
  const v = $('#app-version');
  if (v) v.textContent = version ? `MediFlow v${version}` : 'MediFlow';
}

/** Pending sign-up requests: a count on the Staff nav item for admins. */
function initStaffBadge() {
  const badge = $('#nav-staff-badge');
  const setCount = (n) => {
    if (!badge) return;
    badge.hidden = !n;
    badge.textContent = n > 99 ? '99+' : String(n || '');
    const link = badge.closest('.nav-link');
    if (n) link?.setAttribute('aria-label', `Staff & settings, ${n} sign-up ${n === 1 ? 'request' : 'requests'} waiting`);
    else link?.removeAttribute('aria-label');
  };
  const poller = createPoller(async () => {
    if (!can('users.manage')) {
      setCount(0);
      return;
    }
    try {
      const pending = await api.users.list({ status: 'pending' });
      setCount(Array.isArray(pending) ? pending.length : 0);
    } catch (err) {
      if (err?.status !== 401) console.warn('[staff badge]', err?.message || err);
    }
  }, 30000);
  let running = false;
  const sync = () => {
    if (can('users.manage')) {
      if (!running) poller.start();
      running = true;
    } else {
      poller.stop();
      running = false;
      setCount(0);
    }
  };
  on('users:changed', (payload) => {
    if (typeof payload?.pending === 'number') setCount(payload.pending);
    else if (can('users.manage')) poller.refresh();
  });
  onSession(sync);
  sync();
}

function initSession() {
  setUnauthorizedHandler(onSessionExpired);
  mountAccountMenu($('#account-slot'));
  onSession(({ user }) => {
    if (user) expiryNotified = false;
    applyNavPermissions();
    applyBranding();
    document.documentElement.classList.add('has-session');
  });
  initStaffBadge();
}

/* -------------------------------------------------------------- clock */

function initClock() {
  const timeEl = $('#clock-time');
  const dateEl = $('#clock-date');
  const fmtTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  const fmtDate = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  let lastMinute = -1;
  const tick = () => {
    const now = new Date();
    if (now.getMinutes() !== lastMinute) {
      lastMinute = now.getMinutes();
      if (timeEl) {
        timeEl.textContent = fmtTime.format(now);
        timeEl.setAttribute('datetime', now.toISOString());
      }
      if (dateEl) dateEl.textContent = fmtDate.format(now);
    }
  };
  tick();
  setInterval(tick, 1000);
}

/* ------------------------------------------------------------- health */

/**
 * One status pill for staff: is live data flowing? Model details only surface
 * when they change behaviour (no model → wait times fall back to estimates).
 */
function renderHealth({ online, modelLoaded }) {
  const badge = $('#health-badge');
  if (!badge) return;
  const state = online === null ? 'checking' : !online ? 'offline' : modelLoaded ? 'online' : 'degraded';
  badge.dataset.state = state;
  badge.querySelector('.health-label').textContent = {
    checking: 'Connecting…',
    offline: 'Offline',
    online: 'Live',
    degraded: 'Live · estimates only',
  }[state];
  badge.title = {
    checking: 'Checking server status',
    offline: `Cannot reach the MediFlow server at ${API_BASE}. Click to retry.`,
    online: 'Connected to the MediFlow server. Wait times use the AI model.',
    degraded: 'Connected, but the AI model is not loaded. Wait times use a simple queue estimate.',
  }[state];
}

function initHealth() {
  renderHealth({ online: null, modelLoaded: false });
  const check = async () => {
    const prev = getHealth().online;
    let next;
    try {
      const data = await api.health();
      next = { online: true, modelLoaded: !!data?.model_loaded, data, error: null };
    } catch (err) {
      next = { online: false, modelLoaded: false, data: null, error: err };
    }
    setHealth(next);
    renderHealth(next);
    if (prev === true && next.online === false) {
      toast.error('Live data will resume when the connection returns.', { title: 'Server unreachable' });
    } else if (prev === false && next.online === true) {
      toast.success('Connection to the MediFlow server restored.', { title: 'Back online' });
      emit('data:changed', { source: 'reconnect' });
    }
  };
  const poller = createPoller(check, POLL.health);
  poller.start();
  $('#health-badge')?.addEventListener('click', () => poller.refresh());
}

/* -------------------------------------------------- quick token lookup */

/** "9" → "T009", "t12" → "T012", "T0123" stays. Returns '' if it isn't a token. */
export function normalizeToken(input) {
  const s = String(input || '').trim().toUpperCase().replace(/\s+/g, '');
  const m = /^T?(\d{1,6})$/.exec(s);
  if (!m) return '';
  return `T${m[1].padStart(3, '0')}`;
}

function initTokenLookup() {
  const form = $('#token-lookup-form');
  const input = $('#token-lookup');
  if (!form || !input) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const token = normalizeToken(input.value);
    if (!token) {
      toast.warning('Enter a token number such as T009 or just 9.', { title: 'Not a token' });
      input.focus();
      return;
    }
    input.value = '';
    input.blur();
    openPatientDrawer(token);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      input.value = '';
      input.blur();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (document.body.classList.contains('is-display') || document.body.classList.contains('is-auth')) return;
    const t = e.target;
    const typing = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      input.focus();
      input.select();
    } else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (document.querySelector('.modal-overlay, .drawer-root')) return;
      e.preventDefault();
      input.focus();
    }
  });
}

/* ------------------------------------------------- global safety net */

function initGlobalErrors() {
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason;
    if (reason?.name === 'AbortError') return;
    console.error('[unhandled]', reason);
    if (reason?.name === 'ApiError') toast.error(reason.message);
  });
  window.addEventListener('error', (e) => {
    console.error('[error]', e.error || e.message);
  });
}

/* --------------------------------------------------------------- boot */

async function boot() {
  initGlobalErrors();
  initTheme();
  initSidebar();
  initClock();
  initTokenLookup();
  initSession();

  defineRoutes(ROUTES);
  // Who is signed in, and is this a fresh install? (GET /config + /auth/me in parallel)
  await refreshSession('boot');
  startRouter({
    outlet: $('#view'),
    defaultRoute: () => homePath(),
    onChange: onRouteChange,
    setHeader,
    renderError: renderViewError,
    notFound: notFoundView,
    guard,
  });

  initHealth();
  initSpotlight();
  // Safety net: never leave the splash up (e.g. a 404 route loads no module).
  setTimeout(hideSplash, 2500);
  document.documentElement.classList.add('is-ready');
}

// Exposed for debugging in the browser console.
window.mediflow = { api, navigate, openPatientDrawer, apiBase: API_BASE };

boot();
