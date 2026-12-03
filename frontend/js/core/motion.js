/**
 * Motion helpers — one place for every animation the app uses, so motion stays
 * consistent across screens and always respects `prefers-reduced-motion`.
 *
 * Principles: motion explains a change (something arrived, moved or updated),
 * it never delays work. Entrances ≤ 320 ms, number tweens ≤ 700 ms, no loops
 * except "live" indicators.
 */

const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

/** True when the user asked the OS for less motion. */
export const reducedMotion = () => reducedQuery.matches;

export const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';

/* ------------------------------------------------------------- numbers */

const tweens = new WeakMap();

/**
 * Tween the number shown in `el` to `to`.
 * The first call on an element counts up from 0; later calls animate from the
 * previous value. `format(n)` turns the number into display text.
 * Returns true when the value actually changed.
 */
export function animateNumber(el, to, { duration = 650, format = (n) => String(Math.round(n)), decimals = 0 } = {}) {
  if (!el || to === null || to === undefined || Number.isNaN(Number(to))) return false;
  const target = Number(to);
  const from = el.dataset.motionValue === undefined ? 0 : Number(el.dataset.motionValue);
  el.dataset.motionValue = String(target);
  if (from === target && el.textContent !== '') {
    el.textContent = format(target);
    return false;
  }
  cancelAnimationFrame(tweens.get(el));
  if (reducedMotion() || duration <= 0) {
    el.textContent = format(target);
    return true;
  }
  const factor = 10 ** decimals;
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - (1 - t) ** 3;
    const value = Math.round((from + (target - from) * eased) * factor) / factor;
    el.textContent = format(t === 1 ? target : value);
    if (t < 1) tweens.set(el, requestAnimationFrame(step));
  };
  tweens.set(el, requestAnimationFrame(step));
  return true;
}

/** Brief highlight on an element whose live value just changed. */
export function flashChange(el) {
  if (!el || reducedMotion()) return;
  el.classList.remove('motion-updated');
  void el.offsetWidth; // restart the animation
  el.classList.add('motion-updated');
  el.addEventListener('animationend', () => el.classList.remove('motion-updated'), { once: true });
}

/* ----------------------------------------------------------- entrances */

/**
 * Staggered fade-up for the direct children of `container` matching `selector`.
 * Run it on first render only — not on every poll refresh.
 */
export function stagger(container, selector = ':scope > *', { step = 35, max = 12 } = {}) {
  if (!container || reducedMotion()) return;
  const items = [...container.querySelectorAll(selector)];
  items.forEach((item, i) => {
    item.style.setProperty('--motion-i', String(Math.min(i, max)));
    item.style.setProperty('--motion-step', `${step}ms`);
    item.classList.add('motion-enter');
    item.addEventListener('animationend', () => {
      item.classList.remove('motion-enter');
      item.style.removeProperty('--motion-i');
      item.style.removeProperty('--motion-step');
    }, { once: true });
  });
}

/** Draw an SVG path/polyline from start to end (stroke-dash technique). */
export function drawPath(path, { duration = 900, delay = 0 } = {}) {
  if (!path || reducedMotion() || typeof path.getTotalLength !== 'function') return;
  const length = path.getTotalLength();
  path.animate(
    [{ strokeDasharray: length, strokeDashoffset: length }, { strokeDasharray: length, strokeDashoffset: 0 }],
    { duration, delay, easing: EASE_OUT, fill: 'backwards' },
  );
}

/* ---------------------------------------------------------------- FLIP */

/**
 * Animate elements (identified by `data-flip-key`) from their old position to
 * their new one across a DOM update — e.g. a patient moving from "Waiting" to
 * "Called". `mutate()` performs the update. New keys fade/scale in.
 */
export function flip(root, mutate, { duration = 380 } = {}) {
  if (!root || reducedMotion()) {
    mutate();
    return;
  }
  const before = new Map();
  root.querySelectorAll('[data-flip-key]').forEach((el) => {
    before.set(el.dataset.flipKey, el.getBoundingClientRect());
  });
  mutate();
  root.querySelectorAll('[data-flip-key]').forEach((el) => {
    const old = before.get(el.dataset.flipKey);
    if (!old) {
      el.animate(
        [{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, easing: EASE_OUT },
      );
      return;
    }
    const now = el.getBoundingClientRect();
    const dx = old.left - now.left;
    const dy = old.top - now.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
      { duration, easing: EASE_OUT },
    );
  });
}

/* ----------------------------------------------------- view transitions */

/** Run a DOM update inside a View Transition when the browser supports it. */
export function withViewTransition(update) {
  if (!document.startViewTransition || reducedMotion()) {
    update();
    return null;
  }
  return document.startViewTransition(update);
}

/* ------------------------------------------------------ sliding marker */

/**
 * Keep a single marker element aligned with the active item inside `container`
 * (sidebar nav, tab bars). The marker animates with CSS transitions.
 * Returns `update()` to call after the active item changes.
 */
export function slidingMarker(container, activeSelector, { className = 'motion-marker', axis = 'y' } = {}) {
  if (!container) return () => {};
  let marker = container.querySelector(`:scope > .${className}`);
  if (!marker) {
    marker = document.createElement('span');
    marker.className = className;
    marker.setAttribute('aria-hidden', 'true');
    container.prepend(marker);
  }
  const update = () => {
    // Survive callers that re-render the container's innerHTML.
    if (!marker.isConnected) {
      delete marker.dataset.ready;
      container.prepend(marker);
    }
    const active = container.querySelector(activeSelector);
    if (!active) {
      marker.style.opacity = '0';
      return;
    }
    const box = container.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    const first = !marker.dataset.ready;
    if (first) marker.style.transition = 'none';
    if (axis === 'y') {
      marker.style.transform = `translateY(${rect.top - box.top + container.scrollTop}px)`;
      marker.style.height = `${rect.height}px`;
    } else {
      marker.style.transform = `translateX(${rect.left - box.left + container.scrollLeft}px)`;
      marker.style.width = `${rect.width}px`;
    }
    marker.style.opacity = '1';
    if (first) {
      void marker.offsetWidth;
      marker.style.transition = '';
      marker.dataset.ready = '1';
    }
  };
  return update;
}

/* -------------------------------------------------------- progress bar */

let bar;
let pending = 0;
let hideTimer;

function ensureBar() {
  if (bar) return bar;
  bar = document.createElement('div');
  bar.className = 'motion-progress';
  bar.setAttribute('aria-hidden', 'true');
  document.body.append(bar);
  return bar;
}

/** Thin top progress bar for user-initiated work (saves, screen loads). */
export const progress = {
  start() {
    pending += 1;
    clearTimeout(hideTimer);
    const el = ensureBar();
    el.classList.remove('is-done');
    el.classList.add('is-active');
  },
  done() {
    pending = Math.max(0, pending - 1);
    if (pending > 0 || !bar) return;
    bar.classList.add('is-done');
    hideTimer = setTimeout(() => bar.classList.remove('is-active', 'is-done'), 400);
  },
};

/* ------------------------------------------------------ cursor spotlight */

const SPOTLIGHT = '.stat-card, .doc-card, .depts-card, [data-spotlight]';

/**
 * One delegated listener feeds the pointer position to the hovered card as
 * --mx / --my (css/motion.css paints a soft light there). Mouse/pen only.
 */
export function initSpotlight() {
  if (reducedMotion() || !window.matchMedia('(hover: hover)').matches) return;
  let frame = 0;
  let last = null;
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    last = e;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const card = last.target.closest?.(SPOTLIGHT);
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${last.clientX - rect.left}px`);
      card.style.setProperty('--my', `${last.clientY - rect.top}px`);
    });
  }, { passive: true });
}

/* --------------------------------------------------------- scroll reveal */

/**
 * Fade-up elements as they scroll into view (once). Elements already on
 * screen reveal immediately. Returns a disconnect function for view cleanup.
 */
export function revealOnScroll(root, selector, { stepMs = 60 } = {}) {
  if (!root) return () => {};
  const items = [...root.querySelectorAll(selector)];
  if (reducedMotion() || !('IntersectionObserver' in window)) return () => {};
  const observer = new IntersectionObserver((entries) => {
    let i = 0;
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const el = entry.target;
      el.style.transitionDelay = `${i++ * stepMs}ms`;
      el.classList.add('is-revealed');
      el.addEventListener('transitionend', () => {
        el.style.transitionDelay = '';
        el.classList.remove('motion-reveal', 'is-revealed');
      }, { once: true });
      observer.unobserve(el);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  items.forEach((el) => {
    el.classList.add('motion-reveal');
    observer.observe(el);
  });
  return () => observer.disconnect();
}

/* ----------------------------------------------------------- boot splash */

const bootStart = performance.now();

/** Fade out the boot splash once the first screen is ready (min ~350 ms, no flash). */
export function hideSplash() {
  const splash = document.getElementById('boot-splash');
  if (!splash || splash.dataset.hiding) return;
  splash.dataset.hiding = '1';
  const wait = reducedMotion() ? 0 : Math.max(0, 350 - (performance.now() - bootStart));
  setTimeout(() => {
    splash.classList.add('is-hidden');
    setTimeout(() => splash.remove(), 400);
  }, wait);
}

/** Soft glide when a text node's content changes (page title, subtitle). */
export function swapText(el, text) {
  if (!el || el.textContent === text) return;
  el.textContent = text;
  if (reducedMotion()) return;
  el.animate(
    [{ opacity: 0, transform: 'translateY(4px)', filter: 'blur(2px)' }, { opacity: 1, transform: 'none', filter: 'none' }],
    { duration: 280, easing: EASE_OUT },
  );
}
