/**
 * Split-flap character roll, like an airport departures board.
 *
 * splitFlap(el, 'T012', { from: 'T011' }) rebuilds the text of `el` as one cell per
 * character. Only the cells whose character changes flip: the top half of the old
 * character folds down around a faint split line, then the bottom half of the new one
 * lands. Cells start one after another (`step` ms apart). When the last cell lands the
 * element goes back to plain text, so the resting DOM (and print) is untouched.
 *
 * Self-contained (inline styles + WAAPI), so any screen can use it without extra CSS.
 * Under prefers-reduced-motion the text simply swaps.
 *
 * Used by the display board (now-serving tokens) and the register token card.
 */
import { reducedMotion } from './motion.js';

const EASE_FALL = 'cubic-bezier(0.55, 0, 0.9, 0.4)'; // accelerates into the fold
const EASE_LAND = 'cubic-bezier(0.15, 0.6, 0.3, 1)'; // crisp landing, no bounce
const NBSP = ' ';

const runs = new WeakMap();

const css = (node, styles) => Object.assign(node.style, styles);

function layer(char, clip) {
  const s = document.createElement('span');
  s.textContent = char;
  css(s, {
    position: 'absolute',
    inset: '0',
    display: 'block',
    textAlign: 'center',
    clipPath: clip === 'top' ? 'inset(0 0 50% 0)' : 'inset(50% 0 0 0)',
    transformOrigin: '50% 50%',
    backfaceVisibility: 'hidden',
    willChange: 'transform, opacity',
  });
  return s;
}

/**
 * @param {HTMLElement} el
 * @param {string} text            final text
 * @param {object} [o]
 * @param {string} [o.from]        text to roll from (defaults to the current text; '' rolls in from blank)
 * @param {number} [o.step=40]     stagger between changing cells, ms
 * @param {number} [o.duration=450] one cell's flip, ms
 * @param {number} [o.delay=0]     before the first cell, ms
 * @param {string} [o.line]        colour of the split line (default: faint currentColor)
 * @returns {Promise<void>|null}   resolves when the roll is done (null when nothing animates)
 */
export function splitFlap(el, text, { from, step = 40, duration = 450, delay = 0, line } = {}) {
  if (!el) return null;
  const next = String(text);
  const prev = from === undefined ? el.textContent : String(from);
  runs.get(el)?.forEach((a) => a.cancel());
  runs.delete(el);
  if (reducedMotion() || prev === next || typeof el.animate !== 'function') {
    el.textContent = next;
    return null;
  }

  const len = Math.max(prev.length, next.length);
  const a = prev.padEnd(len, ' ');
  const b = next.padEnd(len, ' ');
  const size = parseFloat(getComputedStyle(el).fontSize) || 16;
  const persp = `perspective(${(size * 3).toFixed(0)}px)`;
  const lineColor = line || 'color-mix(in srgb, currentColor 30%, transparent)';
  const timing = (i) => ({ duration, delay: delay + i * step, fill: 'both' });

  const label = document.createElement('span');
  label.className = 'sr-only';
  label.textContent = next;
  const cells = document.createElement('span');
  cells.setAttribute('aria-hidden', 'true');

  const anims = [];
  let changed = 0;
  for (let k = 0; k < len; k += 1) {
    const oldC = a[k] === ' ' ? NBSP : a[k];
    const newC = b[k] === ' ' ? NBSP : b[k];
    const cell = document.createElement('span');
    css(cell, { display: 'inline-block', position: 'relative' });
    if (a[k] === b[k]) {
      cell.textContent = newC;
      cells.append(cell);
      continue;
    }
    const sizer = document.createElement('span');
    sizer.textContent = newC;
    sizer.style.visibility = 'hidden';

    const newTop = layer(newC, 'top');
    const oldBottom = layer(oldC, 'bottom');
    const oldTop = layer(oldC, 'top');
    const newBottom = layer(newC, 'bottom');
    const split = document.createElement('span');
    css(split, {
      position: 'absolute',
      left: '0.06em', // inset, so each cell's line breaks between characters
      right: '0.06em',
      top: '50%',
      height: `${Math.max(1, Math.round(size * 0.035))}px`,
      marginTop: `-${Math.max(1, Math.round(size * 0.035)) / 2}px`,
      background: lineColor,
      pointerEvents: 'none',
    });
    cell.append(sizer, newTop, oldBottom, oldTop, newBottom, split);
    cells.append(cell);

    const t = timing(changed);
    changed += 1;
    anims.push(
      oldTop.animate([
        { transform: `${persp} rotateX(0deg)`, opacity: 1, easing: EASE_FALL },
        { transform: `${persp} rotateX(-90deg)`, opacity: 0.35, offset: 0.5 },
        { transform: `${persp} rotateX(-90deg)`, opacity: 0 },
      ], t),
      newTop.animate([
        { opacity: 0.1, easing: 'ease-out' },
        { opacity: 1, offset: 0.45 },
        { opacity: 1 },
      ], t),
      oldBottom.animate([
        { opacity: 1 },
        { opacity: 1, offset: 0.5 },
        { opacity: 0, offset: 0.62 },
        { opacity: 0 },
      ], t),
      newBottom.animate([
        { transform: `${persp} rotateX(90deg)`, opacity: 0.4 },
        { transform: `${persp} rotateX(90deg)`, opacity: 0.4, offset: 0.5, easing: EASE_LAND },
        { transform: `${persp} rotateX(0deg)`, opacity: 1 },
      ], t),
      split.animate([
        { opacity: 0 },
        { opacity: 1, offset: 0.12 },
        { opacity: 1, offset: 0.78 },
        { opacity: 0 },
      ], t),
    );
  }

  el.replaceChildren(label, cells);
  runs.set(el, anims);
  return Promise.all(anims.map((x) => x.finished)).then(
    () => {
      if (runs.get(el) !== anims) return;
      runs.delete(el);
      el.textContent = next;
    },
    () => {}, // cancelled by a newer roll or a re-render
  );
}
