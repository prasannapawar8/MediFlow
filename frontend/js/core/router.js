/**
 * Hash router.
 *
 * URL shape: #/<id>[/<param>...][?query]     e.g.  #/register?department=Cardiology
 * `#/` and an empty hash redirect to the default route (#/dashboard, or a function's result).
 * An optional guard can redirect before a route renders (auth, setup, forced password change).
 *
 * View contract (js/views/<id>.js):
 *   export default {
 *     id: 'queue', title: 'Queue', subtitle: 'Live department queues',
 *     mount(el, ctx) { ...; return () => cleanup(); }   // may be async; cleanup optional
 *   }
 *
 * ctx = {
 *   navigate(path, { replace }),   // '#/queue?department=ENT' or '/queue' or 'queue'
 *   query: URLSearchParams,        // parsed query string of the current URL
 *   params: string[],              // extra path segments after the id
 *   route: { id, title, subtitle },
 *   setQuery(obj),                 // update the query string WITHOUT remounting (replaceState)
 *   setHeader({ title, subtitle }),// change the topbar text from inside a view
 *   isActive(): boolean,           // false once the user has navigated away
 *   reload(),                      // remount the current view
 * }
 */

const routes = new Map();
let outletEl = null;
let defaultRoute = 'dashboard'; // string, or () => path (e.g. a doctor's own queue)
let hooks = { onChange: null, renderError: null, notFound: null, setHeader: null, guard: null };
let current = null; // { id, cleanup, seq }
let seq = 0;

/**
 * Register routes. Each entry: { id, title, subtitle, load: () => import('./views/x.js') }.
 * title/subtitle here are fallbacks; the view module's own values win.
 */
export function defineRoutes(list) {
  list.forEach((r) => routes.set(r.id, r));
}

/** Parse location.hash (or a given hash) into { id, params, query, path }. */
export function parseHash(hash = window.location.hash) {
  const cleaned = String(hash || '').replace(/^#/, '');
  const [pathPart, queryPart = ''] = cleaned.split('?');
  const segments = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  return {
    id: segments[0] || '',
    params: segments.slice(1),
    query: new URLSearchParams(queryPart),
    path: pathPart,
  };
}

function defaultPath() {
  const d = typeof defaultRoute === 'function' ? defaultRoute() : defaultRoute;
  return normalizePath(d || 'dashboard');
}

function normalizePath(path) {
  let p = String(path || '').trim();
  if (p.startsWith('#')) p = p.slice(1);
  if (!p.startsWith('/')) p = `/${p}`;
  return `#${p}`;
}

/** Navigate to a route. Re-navigating to the current URL remounts the view. */
export function navigate(path, { replace = false } = {}) {
  const target = normalizePath(path);
  if (target === window.location.hash) {
    render();
    return;
  }
  if (replace) {
    window.history.replaceState(null, '', target);
    render();
  } else {
    window.location.hash = target;
  }
}

/** Remount the current view. */
export function reload() {
  render();
}

/** Replace query params of the current URL without remounting (null/'' removes a key). */
export function setQuery(params = {}) {
  const { path, query } = parseHash();
  Object.entries(params).forEach(([k, v]) => {
    if (v === null || v === undefined || v === '') query.delete(k);
    else query.set(k, v);
  });
  const qs = query.toString();
  window.history.replaceState(null, '', `${path ? `#${path}` : defaultPath().split('?')[0]}${qs ? `?${qs}` : ''}`);
}

export function getCurrentRoute() {
  const { id, params, query } = parseHash();
  return { id, params, query };
}

function runCleanup() {
  if (current?.cleanup) {
    try {
      current.cleanup();
    } catch (err) {
      console.error('[router] cleanup failed', err);
    }
  }
  current = null;
}

let redirects = 0;

async function render() {
  const { id, params, query } = parseHash();
  if (!id) {
    window.history.replaceState(null, '', defaultPath());
    return render();
  }

  // Guard (main.js): sign-in, first-run setup, forced password change. Returns a path to
  // redirect to, or nothing to continue. The counter stops a misconfigured guard from looping.
  const redirect = hooks.guard?.({ id, params, query, hash: window.location.hash });
  if (redirect && redirects < 5) {
    redirects += 1;
    window.history.replaceState(null, '', normalizePath(redirect));
    return render();
  }
  redirects = 0;

  const mySeq = ++seq;
  runCleanup();

  const route = routes.get(id);
  const el = document.createElement('div');
  el.className = `view view-${id}`;
  el.dataset.view = id;
  outletEl.replaceChildren(el);
  window.scrollTo({ top: 0 });
  outletEl.scrollTop = 0;

  const isActive = () => mySeq === seq;

  if (!route) {
    const view = hooks.notFound;
    applyHeader(view?.title || 'Page not found', view?.subtitle || '');
    hooks.onChange?.({ id: '404', query, view });
    if (view) view.mount(el, makeCtx({ id: '404', title: view.title, subtitle: view.subtitle }, params, query, isActive));
    current = { id: '404', cleanup: null, seq: mySeq };
    return;
  }

  // Header + nav update immediately (before the module loads) so the shell feels instant.
  applyHeader(route.title, route.subtitle);
  hooks.onChange?.({ id, query, view: route });
  current = { id, cleanup: null, seq: mySeq };

  let view;
  try {
    const mod = await route.load();
    view = mod?.default;
    if (!view || typeof view.mount !== 'function') {
      throw new Error(`View "${id}" does not export a default { mount(el, ctx) } object.`);
    }
  } catch (err) {
    if (!isActive()) return;
    console.error(`[router] failed to load view "${id}"`, err);
    hooks.renderError?.(el, err, { id, title: route.title, phase: 'load' });
    return;
  }
  if (!isActive()) return;

  const meta = { id, title: view.title || route.title, subtitle: view.subtitle ?? route.subtitle };
  applyHeader(meta.title, meta.subtitle);

  try {
    const cleanup = await view.mount(el, makeCtx(meta, params, query, isActive));
    if (typeof cleanup === 'function') {
      if (isActive()) current.cleanup = cleanup;
      else cleanup(); // user navigated away while mount was still running
    }
  } catch (err) {
    if (!isActive()) return;
    console.error(`[router] view "${id}" failed to mount`, err);
    hooks.renderError?.(el, err, { id, title: meta.title, phase: 'mount' });
  }
}

function applyHeader(title, subtitle) {
  document.title = title ? `${title} | MediFlow` : 'MediFlow';
  hooks.setHeader?.({ title, subtitle });
}

function makeCtx(route, params, query, isActive) {
  return {
    navigate,
    query,
    params,
    route,
    setQuery,
    isActive,
    reload,
    setHeader({ title, subtitle } = {}) {
      if (!isActive()) return;
      applyHeader(title ?? route.title, subtitle ?? route.subtitle);
    },
  };
}

/**
 * Start listening to hash changes and render the current URL.
 * @param {{ outlet: HTMLElement, defaultRoute?: string,
 *           onChange?: (info) => void,                  // after each navigation (nav state)
 *           setHeader?: ({ title, subtitle }) => void,  // topbar text
 *           renderError?: (el, err, info) => void,      // error boundary renderer
 *           notFound?: { title, subtitle, mount(el, ctx) },
 *           guard?: ({ id, params, query, hash }) => string | null }} opts   // redirect path or null
 */
export function startRouter(opts) {
  outletEl = opts.outlet;
  defaultRoute = opts.defaultRoute || defaultRoute;
  hooks = {
    onChange: opts.onChange || null,
    renderError: opts.renderError || null,
    notFound: opts.notFound || null,
    setHeader: opts.setHeader || null,
    guard: opts.guard || null,
  };
  window.addEventListener('hashchange', () => render());
  render();
}
