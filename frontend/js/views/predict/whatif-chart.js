/**
 * "What-if" line chart: predicted wait (y, minutes) against queue size (x, 0–40).
 *
 *   renderWhatIf(container, {
 *     points: [{ q: 0, wait: 3.1, inRange: true }, …],   // one per step, ascending q
 *     current: { q: 8, wait: 38.3 } | null,               // highlighted point (the main prediction)
 *     xMax: 40,
 *   });
 *
 * Drawn at the container's real width (call again on resize). Single series: 2 px line,
 * 10 % area wash, 8 px markers with a surface ring. Points the model flags as outside its
 * training range are drawn hollow over a shaded band, explained by a small legend.
 * A crosshair snaps to the nearest step and shows a tooltip.
 *
 * Motion (`mode`, all skipped under prefers-reduced-motion):
 *   'intro'  — first render: the line draws on, area and markers fade in behind it.
 *   'update' — the curve changed (consultation time / hour / doctors): the line, area and
 *              markers ease from their old shape to the new one.
 *   'move'   — only the queue size changed: just the highlighted point glides along.
 *   'static' — resize: no motion.
 */
import { html, formatMinutes } from '../../core/utils.js';
import { drawPath, reducedMotion, EASE_OUT } from '../../core/motion.js';

const MOVE_MS = 420;
/** Geometry of the last drawing per container, so the next one can animate from it. */
const lastGeom = new WeakMap();
const canMorphPath = typeof CSS !== 'undefined' && CSS.supports?.('d', 'path("M0 0")');

const PAD = { top: 26, right: 18, bottom: 40, left: 44 };

/** Clean y scale: a 1/2/2.5/5 × 10^k step with at most ~5 ticks. */
function niceScale(maxValue) {
  const top = Math.max(10, maxValue * 1.05);
  const rough = top / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((st) => st >= rough);
  const yMax = Math.ceil(top / step) * step;
  const ticks = [];
  for (let v = 0; v <= yMax + step / 1000; v += step) ticks.push(v);
  return { yMax, ticks };
}

export function renderWhatIf(container, { points = [], current = null, xMax = 40, mode = 'static' } = {}) {
  const showCurrent = current && current.q <= xMax;
  const anyOutside = points.some((p) => !p.inRange);
  // Phase 1: legend + empty plot box, so the plot's flex height can be measured.
  container.innerHTML = html`<div class="predict-chart-legend">
      <span><i class="predict-key-line" aria-hidden="true"></i>Predicted wait</span>
      ${showCurrent && html`<span><i class="predict-key-dot" aria-hidden="true"></i>Your scenario</span>`}
      ${anyOutside && html`<span><i class="predict-key-out" aria-hidden="true"></i>Outside training range</span>`}
    </div>
    <div class="predict-chart-plot"></div>`;
  const plot = container.querySelector('.predict-chart-plot');
  const HEIGHT = Math.max(220, Math.round(plot.clientHeight || 270));
  const width = Math.max(260, Math.round(plot.clientWidth || 600));
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const maxWait = Math.max(...points.map((p) => p.wait), current ? current.wait : 0, 10);
  const { yMax, ticks: yTicks } = niceScale(maxWait);
  const x = (q) => PAD.left + (Math.min(q, xMax) / xMax) * plotW;
  const y = (w) => PAD.top + plotH - (w / yMax) * plotH;

  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.q).toFixed(1)},${y(p.wait).toFixed(1)}`).join('');
  const area = points.length
    ? `${line}L${x(points[points.length - 1].q).toFixed(1)},${y(0).toFixed(1)}L${x(points[0].q).toFixed(1)},${y(0).toFixed(1)}Z`
    : '';

  // Shaded bands where the model reports "outside training range" (between step midpoints).
  const outBands = [];
  points.forEach((p, i) => {
    if (p.inRange) return;
    const step = points[1] ? points[1].q - points[0].q : 5;
    const x0 = x(Math.max(0, p.q - step / 2));
    const x1 = x(Math.min(xMax, p.q + step / 2));
    const last = outBands[outBands.length - 1];
    if (last && Math.abs(last.x1 - x0) < 0.5) last.x1 = x1;
    else outBands.push({ x0, x1 });
  });

  const xTicks = points.map((p) => p.q);

  plot.innerHTML = html`<svg class="predict-chart-svg" width="${width}" height="${HEIGHT}" viewBox="0 0 ${width} ${HEIGHT}" role="img"
      aria-label="Predicted wait for queue sizes 0 to ${xMax}: ${points.map((p) => `${p.q} patients ${Math.round(p.wait)} minutes`).join(', ')}">
      <defs>
        <pattern id="predict-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" class="predict-hatch-bg"></rect>
          <line x1="0" y1="0" x2="0" y2="6" class="predict-hatch-line"></line>
        </pattern>
      </defs>
      ${outBands.map((b) => html`<rect class="predict-out-band" x="${b.x0.toFixed(1)}" y="${PAD.top}" width="${(b.x1 - b.x0).toFixed(1)}" height="${plotH}"></rect>`)}
      ${yTicks.map(
        (t) => html`<line class="predict-gridline${t === 0 ? ' is-base' : ''}" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"></line>
          <text class="predict-axis" x="${PAD.left - 10}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${Number.isInteger(t) ? t : t.toFixed(1)}</text>`,
      )}
      <text class="predict-axis-title" x="${PAD.left - 10}" y="${PAD.top - 12}" text-anchor="end">min</text>
      ${xTicks.map((q) => html`<text class="predict-axis" x="${x(q).toFixed(1)}" y="${PAD.top + plotH + 18}" text-anchor="middle">${q}</text>`)}
      <text class="predict-axis-title" x="${PAD.left + plotW / 2}" y="${HEIGHT - 4}" text-anchor="middle">Patients ahead in queue</text>
      <path class="predict-area" d="${area}"></path>
      <path class="predict-line" d="${line}"></path>
      ${points.map((p) => html`<circle class="predict-dot${p.inRange ? '' : ' is-out'}" cx="${x(p.q).toFixed(1)}" cy="${y(p.wait).toFixed(1)}" r="4"></circle>`)}
      ${showCurrent && html`<g class="predict-current">
          <line class="predict-current-stem" x1="${x(current.q).toFixed(1)}" x2="${x(current.q).toFixed(1)}" y1="${(y(current.wait) + 8).toFixed(1)}" y2="${y(0).toFixed(1)}"></line>
          <g class="predict-current-mark">
            <circle class="predict-current-halo" cx="${x(current.q).toFixed(1)}" cy="${y(current.wait).toFixed(1)}" r="11"></circle>
            <circle class="predict-current-dot" cx="${x(current.q).toFixed(1)}" cy="${y(current.wait).toFixed(1)}" r="6"></circle>
            <text class="predict-current-label" x="${Math.min(Math.max(x(current.q), PAD.left + 30), width - PAD.right - 30).toFixed(1)}" y="${Math.max(14, y(current.wait) - 18).toFixed(1)}" text-anchor="middle">${formatMinutes(current.wait)}</text>
          </g>
        </g>`}
      <g class="predict-cross" hidden>
        <line class="predict-cross-line" y1="${PAD.top}" y2="${PAD.top + plotH}"></line>
        <circle class="predict-cross-dot" r="5"></circle>
      </g>
      <rect class="predict-hit" x="${PAD.left - 10}" y="${PAD.top}" width="${plotW + 20}" height="${plotH}"></rect>
    </svg>
    <div class="predict-chart-tip" hidden></div>`;

  const svg = container.querySelector('svg');
  const prev = lastGeom.get(container);
  const next = {
    width,
    height: HEIGHT,
    yMax,
    line,
    area,
    dots: points.map((p) => [x(p.q), y(p.wait)]),
    cur: showCurrent ? [x(current.q), y(current.wait)] : null,
  };
  lastGeom.set(container, next);
  if (points.length && !reducedMotion()) animateChange(svg, mode, prev, next);

  if (!points.length) return;
  const cross = svg.querySelector('.predict-cross');
  const crossLine = cross.querySelector('line');
  const crossDot = cross.querySelector('circle');
  const tip = container.querySelector('.predict-chart-tip');

  const nearest = (px) => points.reduce((best, p) => (Math.abs(x(p.q) - px) < Math.abs(x(best.q) - px) ? p : best), points[0]);

  svg.addEventListener('pointermove', (e) => {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const p = nearest(px);
    const cx = x(p.q);
    const cy = y(p.wait);
    cross.removeAttribute('hidden');
    crossLine.setAttribute('x1', cx);
    crossLine.setAttribute('x2', cx);
    crossDot.setAttribute('cx', cx);
    crossDot.setAttribute('cy', cy);
    tip.replaceChildren();
    const v = document.createElement('strong');
    v.textContent = formatMinutes(p.wait);
    const l = document.createElement('span');
    l.textContent = `${p.q} ${p.q === 1 ? 'patient' : 'patients'} ahead`;
    tip.append(v, l);
    if (!p.inRange) {
      const w = document.createElement('span');
      w.className = 'predict-tip-warn';
      w.textContent = 'Outside training range';
      tip.append(w);
    }
    tip.hidden = false;
    const tw = tip.offsetWidth;
    const left = cx + 14 + tw > width ? cx - 14 - tw : cx + 14;
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(0, Math.min(cy - 24, HEIGHT - tip.offsetHeight - PAD.bottom))}px`;
  });
  svg.addEventListener('pointerleave', () => {
    cross.setAttribute('hidden', '');
    tip.hidden = true;
  });
}

/* ---------------------------------------------------------------- motion */

const fadeIn = (el, delay = 0, duration = 360) =>
  el?.animate([{ opacity: 0 }], { duration, delay, easing: EASE_OUT, fill: 'backwards' });

function animateChange(svg, mode, prev, next) {
  const lineEl = svg.querySelector('.predict-line');
  const areaEl = svg.querySelector('.predict-area');
  const dots = [...svg.querySelectorAll('.predict-dot')];
  const stem = svg.querySelector('.predict-current-stem');
  const mark = svg.querySelector('.predict-current-mark');

  const sameFrame = prev && prev.width === next.width && prev.height === next.height;
  let m = mode;
  if (m === 'move' && (!sameFrame || prev.line !== next.line)) m = 'update';
  if (m === 'update' && (!sameFrame || prev.dots.length !== next.dots.length)) m = 'redraw';

  const moveCurrent = () => {
    if (!mark) return;
    if (!prev?.cur || !next.cur) {
      fadeIn(stem, 0, 300);
      fadeIn(mark, 0, 300);
      return;
    }
    const dx = prev.cur[0] - next.cur[0];
    const dy = prev.cur[1] - next.cur[1];
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    mark.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE_OUT });
    fadeIn(stem, 120, MOVE_MS);
  };

  if (m === 'intro' || m === 'redraw') {
    const dur = m === 'intro' ? 900 : 520;
    drawPath(lineEl, { duration: dur });
    fadeIn(areaEl, dur * 0.3, dur * 0.8);
    dots.forEach((d, i) => fadeIn(d, (i / Math.max(1, dots.length - 1)) * dur * 0.75, 240));
    fadeIn(stem, dur * 0.7, 300);
    fadeIn(mark, dur * 0.7, 300);
    return;
  }

  if (m === 'update') {
    if (canMorphPath) {
      lineEl.animate([{ d: `path("${prev.line}")` }, { d: `path("${next.line}")` }], { duration: MOVE_MS, easing: EASE_OUT });
      areaEl.animate([{ d: `path("${prev.area}")` }, { d: `path("${next.area}")` }], { duration: MOVE_MS, easing: EASE_OUT });
    } else {
      drawPath(lineEl, { duration: MOVE_MS });
    }
    dots.forEach((d, i) => {
      const [px, py] = prev.dots[i];
      const [nx, ny] = next.dots[i];
      if (Math.abs(px - nx) < 0.5 && Math.abs(py - ny) < 0.5) return;
      d.animate([{ transform: `translate(${px - nx}px, ${py - ny}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASE_OUT });
    });
    moveCurrent();
    return;
  }

  if (m === 'move') moveCurrent();
}
