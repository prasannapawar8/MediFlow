/**
 * Registrations-per-hour column chart (hand-made SVG, single series).
 *
 *   renderHourlyChart(container, [{ hour: 8, count: 2 }, …], { currentHour: 11 })
 *
 * Draws at the container's real pixel width (call again on resize), so text never distorts.
 * Columns are capped at 24 px with a 4 px rounded cap, the current hour is full brand blue,
 * other hours a lighter tint. Each column has a hit area bigger than the mark that drives a
 * small hover label; every column also carries a <title> for assistive tech.
 *
 * Motion (`mode`): 'intro' grows the columns from the baseline (first render only),
 * 'update' eases each changed column from its previous height (poll refresh),
 * 'static' just draws (resize). All of it is skipped under prefers-reduced-motion.
 */
import { html } from '../../core/utils.js';
import { reducedMotion, EASE_OUT } from '../../core/motion.js';

const PAD = { top: 22, right: 8, bottom: 26, left: 30 };
const HEIGHT = 220;

function hourLabel(h, { short = false } = {}) {
  const suffix = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return short ? `${h12}${h < 12 ? 'a' : 'p'}` : `${h12} ${suffix}`;
}

function rangeLabel(h) {
  return `${hourLabel(h)} – ${hourLabel((h + 1) % 24)}`;
}

/** Nice round tick step for a max value. */
function niceTicks(max) {
  const top = Math.max(4, max);
  const rough = top / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough && Number.isInteger(s)) || Math.ceil(rough);
  const ticks = [];
  for (let v = 0; v <= top + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < top) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

/** Path for a column with rounded top corners and a square base. */
function columnPath(x, y, w, h, r) {
  if (h <= 0) return '';
  const rr = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

export function renderHourlyChart(container, data, { currentHour = new Date().getHours(), mode = 'static' } = {}) {
  // Previous column heights (px), so a refresh can ease from them.
  const prevHeights = new Map(
    [...container.querySelectorAll('.dash-col-bar')].map((p) => [p.dataset.hour, Number(p.dataset.h) || 0]),
  );
  const width = Math.max(280, Math.round(container.clientWidth || 600));
  const rows = Array.isArray(data) ? data : [];
  const max = rows.reduce((m, r) => Math.max(m, r.count || 0), 0);
  const ticks = niceTicks(max);
  const yMax = ticks[ticks.length - 1];
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const band = plotW / Math.max(1, rows.length);
  const barW = Math.min(24, band * 0.62);
  const y = (v) => PAD.top + plotH - (v / yMax) * plotH;
  const compact = band < 34;
  const peak = rows.reduce((best, r) => ((r.count || 0) > (best?.count || 0) ? r : best), null);

  const columns = rows.map((r, i) => {
    const cx = PAD.left + band * i + band / 2;
    const x = cx - barW / 2;
    const top = y(r.count || 0);
    const h = PAD.top + plotH - top;
    const isNow = r.hour === currentHour;
    const isFuture = r.hour > currentHour;
    const showValue = (r.count > 0 && (isNow || (peak && r.hour === peak.hour)));
    const showTick = !compact || i % 2 === 0 || isNow;
    return html`<g class="dash-col${isNow ? ' is-now' : ''}${isFuture ? ' is-future' : ''}" data-index="${i}">
        <title>${rangeLabel(r.hour)}: ${r.count} ${r.count === 1 ? 'registration' : 'registrations'}${isNow ? ' (current hour)' : ''}</title>
        ${isNow && html`<rect class="dash-col-band" x="${(cx - band / 2 + 1).toFixed(1)}" y="${PAD.top - 14}" width="${(band - 2).toFixed(1)}" height="${plotH + 14}" rx="6"></rect>`}
        <path class="dash-col-bar" d="${columnPath(x, top, barW, h, 4)}" data-hour="${r.hour}" data-h="${h.toFixed(1)}" style="--i: ${i}"></path>
        ${r.count === 0 && !isFuture && html`<rect class="dash-col-zero" x="${x.toFixed(1)}" y="${PAD.top + plotH - 2}" width="${barW.toFixed(1)}" height="2" rx="1"></rect>`}
        ${showValue && html`<text class="dash-col-value" x="${cx.toFixed(1)}" y="${(top - 6).toFixed(1)}" text-anchor="middle">${r.count}</text>`}
        ${showTick && html`<text class="dash-axis-x${isNow ? ' is-now' : ''}" x="${cx.toFixed(1)}" y="${HEIGHT - 8}" text-anchor="middle">${hourLabel(r.hour, { short: compact })}</text>`}
        <rect class="dash-col-hit" x="${(cx - band / 2).toFixed(1)}" y="${PAD.top - 14}" width="${band.toFixed(1)}" height="${plotH + 14}"></rect>
      </g>`;
  });

  const grid = ticks.map(
    (t) => html`<g>
        <line class="dash-grid${t === 0 ? ' is-base' : ''}" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"></line>
        <text class="dash-axis-y" x="${PAD.left - 8}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${t}</text>
      </g>`,
  );

  container.innerHTML = html`<svg class="dash-chart-svg${mode === 'intro' ? ' is-intro' : ''}" width="${width}" height="${HEIGHT}" viewBox="0 0 ${width} ${HEIGHT}" role="img" aria-label="Registrations per hour today, 8 AM to 8 PM">
      ${grid}
      ${columns}
    </svg>
    <div class="dash-chart-tip" hidden></div>`;

  const svg = container.querySelector('svg');
  const tip = container.querySelector('.dash-chart-tip');

  if (mode === 'intro') {
    // CSS grows the bars from the baseline (staggered); drop the class once done so a
    // later redraw of the same element can never replay it.
    setTimeout(() => svg.classList.remove('is-intro'), 1100);
  } else if (mode === 'update' && !reducedMotion()) {
    // Ease each changed column from its old height: scaleY from the baseline.
    svg.querySelectorAll('.dash-col-bar').forEach((bar) => {
      const before = prevHeights.get(bar.dataset.hour);
      const now = Number(bar.dataset.h) || 0;
      if (before === undefined || now <= 0 || Math.abs(before - now) < 0.5) return;
      bar.animate([{ transform: `scaleY(${(before / now).toFixed(4)})` }, { transform: 'scaleY(1)' }], {
        duration: 500,
        easing: EASE_OUT,
      });
    });
  }
  const show = (g) => {
    const r = rows[Number(g.dataset.index)];
    if (!r) return;
    const i = Number(g.dataset.index);
    const cx = PAD.left + band * i + band / 2;
    tip.replaceChildren();
    const v = document.createElement('strong');
    v.textContent = `${r.count} ${r.count === 1 ? 'registration' : 'registrations'}`;
    const l = document.createElement('span');
    l.textContent = rangeLabel(r.hour) + (r.hour === currentHour ? ' (current hour)' : '');
    tip.append(v, l);
    tip.hidden = false;
    const tw = tip.offsetWidth;
    const left = Math.min(Math.max(cx - tw / 2, 0), width - tw);
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(0, y(r.count || 0) - 52)}px`;
    svg.querySelectorAll('.dash-col.is-hover').forEach((n) => n.classList.remove('is-hover'));
    g.classList.add('is-hover');
  };
  const hide = () => {
    tip.hidden = true;
    svg.querySelectorAll('.dash-col.is-hover').forEach((n) => n.classList.remove('is-hover'));
  };
  svg.addEventListener('pointerover', (e) => {
    const g = e.target.closest('.dash-col');
    if (g) show(g);
  });
  svg.addEventListener('pointerleave', hide);
}
