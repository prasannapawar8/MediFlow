/**
 * AI Prediction — try the waiting-time model with your own inputs.
 * Inputs (range + number pairs, kept in sync) · fill from a live queue · debounced auto-predict ·
 * result panel · "what-if" line chart (queue size 0–40) · real-world accuracy card (GET /model/info
 * `live`: printed estimate vs actual wait of called patients) · model card from GET /model/info.
 */
import { html, formatMinutes, formatDate, formatTime, debounce, plural, $ } from '../core/utils.js';
import { api } from '../core/api.js';
import { getDepartments } from '../core/store.js';
import { icon } from '../components/icons.js';
import { badge, skeleton, errorState, emptyState } from '../components/ui.js';
import { toast } from '../components/toast.js';
import { animateNumber, reducedMotion } from '../core/motion.js';
import { renderWhatIf } from './predict/whatif-chart.js';

/* ---------------------------------------------------------------- config */

const FIELDS = [
  { key: 'queue_size', label: 'Patients ahead in queue', min: 0, max: 60, step: 1, unit: 'patients', short: 'Queue' },
  { key: 'avg_service_time', label: 'Average consultation time', min: 5, max: 60, step: 1, unit: 'min', short: 'Consultation time' },
  { key: 'hour_of_day', label: 'Hour of day', min: 0, max: 23, step: 1, unit: '', short: 'Hour' },
  { key: 'doctors_available', label: 'Doctors available', min: 1, max: 10, step: 1, unit: 'doctors', short: 'Doctors' },
];
const BY_KEY = Object.fromEntries(FIELDS.map((f) => [f.key, f]));

const FEATURE_LABEL = {
  queue_size: 'Patients in queue',
  avg_service_time: 'Consultation time',
  doctors_available: 'Doctors available',
  hour_of_day: 'Hour of day',
};

const WHATIF_STEPS = [0, 5, 10, 15, 20, 25, 30, 35, 40];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function hourText(h) {
  const suffix = h < 12 ? 'AM' : 'PM';
  return `${h % 12 === 0 ? 12 : h % 12}:00 ${suffix}`;
}

/** Same arithmetic as the backend fallback: queue × consultation time ÷ doctors. */
function heuristic({ queue_size: q, avg_service_time: s, doctors_available: d }) {
  return Math.round(((q * s) / Math.max(1, d)) * 10) / 10;
}

/** "~38 min" → big digits, small words (keeps formatMinutes as the single source of the text). */
function bigMinutes(min) {
  const text = formatMinutes(min);
  const parts = text.match(/\d+|[^\d]+/g) || [text];
  return html`${parts.map((p) => (/^\d+$/.test(p) ? html`<span class="predict-big-num">${p}</span>` : html`<span class="predict-big-unit">${p.trim()}</span>`))}`;
}

/* ---------------------------------------------------------------- markup */

function fieldHtml(f, value) {
  const id = `pf-${f.key}`;
  return html`<div class="predict-field" data-field="${f.key}">
    <div class="predict-field-head">
      <label class="label" for="${id}" id="${id}-label">${f.label}</label>
      <div class="predict-num">
        <input class="input input-sm" type="number" id="${id}" name="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${value}" inputmode="numeric" aria-describedby="${id}-hint">
        <span class="predict-unit"${f.key === 'hour_of_day' ? html` data-hour-text` : ''}>${f.key === 'hour_of_day' ? hourText(value) : f.unit}</span>
      </div>
    </div>
    <div class="predict-range-wrap">
      <span class="predict-train" data-train hidden></span>
      <input class="range predict-range" type="range" min="${f.min}" max="${f.max}" step="${f.step}" value="${value}" aria-labelledby="${id}-label" data-range="${f.key}">
    </div>
    <div class="predict-scale" id="${id}-hint">
      <span class="num">${f.key === 'hour_of_day' ? '12 AM' : f.min}</span>
      <span class="predict-scale-mid" data-train-label></span>
      <span class="num">${f.key === 'hour_of_day' ? '11 PM' : f.max}</span>
    </div>
  </div>`;
}

function layout(values) {
  return html`<div class="view-stack predict">
    <div class="predict-grid">
      <section class="card predict-inputs" aria-labelledby="predict-inputs-title">
        <div class="section-header">
          <div class="section-heading">
            <h2 class="section-title" id="predict-inputs-title">${icon('timer', { size: 18 })}Scenario</h2>
            <p class="section-sub">Describe the queue a new patient would join.</p>
          </div>
        </div>
        <div class="predict-fill">
          <label class="label" for="predict-dept">Fill from live queue</label>
          <div class="predict-fill-row">
            <select class="select" id="predict-dept" data-dept disabled>
              <option value="">Loading departments…</option>
            </select>
          </div>
          <p class="hint" data-fill-status>Copies the current queue size, consultation time and doctors on duty.</p>
        </div>
        <form class="predict-fields" data-form novalidate>
          ${FIELDS.map((f) => fieldHtml(f, values[f.key]))}
          <div class="predict-actions">
            <button type="submit" class="btn btn-primary" data-predict>${icon('sparkles', { size: 16 })}<span>Predict wait</span></button>
            <p class="predict-auto">${icon('zap', { size: 14 })}Updates as you adjust</p>
          </div>
          <p class="predict-train-key"><span class="predict-train-swatch" aria-hidden="true"></span>Shaded track = values the model was trained on</p>
        </form>
      </section>

      <div class="predict-side">
        <section class="card predict-result" data-spotlight aria-labelledby="predict-result-title">
          <h2 class="sr-only" id="predict-result-title">Prediction</h2>
          <div data-result aria-live="polite">${skeleton(3, { height: 16 })}</div>
        </section>
        <section class="card predict-whatif" aria-labelledby="predict-whatif-title">
          <div class="section-header">
            <div class="section-heading">
              <h2 class="section-title" id="predict-whatif-title">${icon('trending-up', { size: 18 })}What if the queue were longer?</h2>
              <p class="section-sub" data-whatif-sub>Predicted wait for 0 to 40 patients, other inputs unchanged</p>
            </div>
          </div>
          <div class="predict-chart" data-chart><div class="skeleton skeleton-block predict-chart-skel"></div></div>
        </section>
      </div>
    </div>

    <section class="card predict-live" aria-labelledby="predict-live-title" data-live-card>
      <div data-live>${skeleton(3, { height: 14 })}</div>
    </section>

    <section class="card predict-model" aria-labelledby="predict-model-title">
      <div data-model>${skeleton(4, { height: 14 })}</div>
    </section>
  </div>`;
}

/** Short key for the range verdict, so a change can crossfade the badge instead of jumping. */
function rangeVerdict(res, heuristicMode) {
  if (heuristicMode) return 'heuristic';
  return res.in_training_range ? 'in' : 'out';
}

function resultHtml({ res, values, ranges, perDoctor, heuristicMode, swap = false }) {
  const outside = ranges
    ? FIELDS.filter((f) => {
        const r = ranges[f.key];
        return r && (values[f.key] < r.min || values[f.key] > r.max);
      })
    : [];
  const inRange = heuristicMode ? null : res.in_training_range;
  let rangeReason = '';
  if (inRange === false) {
    rangeReason = outside.length
      ? `${outside.map((f) => f.short).join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside the values the model was trained on.`
      : perDoctor
        ? `The model was trained on at most ${perDoctor} patients per doctor; ${values.queue_size} for ${values.doctors_available} ${values.doctors_available === 1 ? 'doctor is' : 'doctors are'} beyond that.`
        : 'The model never saw this many patients for this few doctors during training.';
  }

  return html`<div class="predict-result-inner">
    <div class="predict-result-main">
      <p class="predict-result-label">Estimated wait for a new patient</p>
      <p class="predict-big">${bigMinutes(res.predicted_wait_min)}</p>
      <p class="predict-context">
        Joining ${plural(values.queue_size, 'patient')} ahead, ${plural(values.doctors_available, 'doctor')} seeing patients,
        ${values.avg_service_time} min per consultation, at ${hourText(values.hour_of_day)}.
      </p>
    </div>
    <div class="predict-result-meta${swap ? ' is-swapped' : ''}">
      ${heuristicMode
        ? badge('Heuristic estimate', 'called', 'alert-triangle')
        : inRange
          ? badge('Within training range', 'done', 'check-circle')
          : badge('Outside training range — estimate less reliable', 'called', 'alert-triangle')}
      ${rangeReason && html`<p class="predict-reason">${rangeReason}</p>`}
      <dl class="predict-source">
        <div><dt>Source</dt><dd>${heuristicMode ? 'Queue × consultation time ÷ doctors' : html`${res.model || 'Model'} <span class="text-3">(${res.source})</span>`}</dd></div>
      </dl>
    </div>
    ${heuristicMode
      ? html`<div class="notice notice-warning predict-notice">${icon('alert-triangle', { size: 16 })}<div><strong>The AI model isn’t loaded on the server.</strong> This figure uses the same fallback formula the live queues use. Train the model and restart the server to get model estimates.</div></div>`
      : res.note && html`<p class="predict-note">${icon('info', { size: 14 })}${res.note}</p>`}
  </div>`;
}

/** Real visits the model was retrained with (0 = synthetic data only). Optional field. */
const realSamples = (info) => Number(info?.real_samples) || 0;

/**
 * Real-world accuracy from GET /model/info → live: the estimate printed on each token compared
 * with the patient's actual wait (called_at − registered_at), last `window_days` days.
 */
function liveHtml(info) {
  const live = info?.live;
  const head = (extra = '') => html`<div class="section-header">
      <div class="section-heading">
        <h2 class="section-title" id="predict-live-title">${icon('activity', { size: 18 })}Real-world accuracy</h2>
        <p class="section-sub">Printed estimates compared with real waits at this hospital</p>
      </div>
      ${extra}
    </div>`;
  const days = live?.window_days || 30;
  const samples = Number(live?.samples) || 0;

  if (!live || !samples || live.mae_min == null) {
    return html`${head()}
      ${emptyState({
        icon: 'hourglass',
        title: 'No real visits measured yet',
        text: `This appears after patients are called. Each wait printed on a token is compared with how long the patient actually waited, over the last ${days} days.`,
        compact: true,
      })}`;
  }

  const mae = Number(live.mae_min);
  const testMae = info?.metrics?.mae;
  const few = samples < 30;
  return html`${head(badge(`${plural(samples, 'real visit')}`, 'primary', 'users'))}
    <div class="predict-live-body">
      <div class="predict-live-figure">
        <p class="predict-live-value num"><span data-count="${mae}" data-decimals="1">${mae.toFixed(1)}</span><small>min</small></p>
        <p class="predict-live-caption">Mean absolute error</p>
      </div>
      <div class="predict-live-text">
        <p class="predict-live-headline">MAE ${mae.toFixed(1)} min across ${plural(samples, 'real visit')} (last ${days} days)</p>
        <p class="predict-live-explain">
          On average, the wait printed on a patient’s token was off by about ${mae.toFixed(1)} minutes from when they were actually called.
          This is measured on this hospital’s own patients, so it is the number to judge the estimates by.
        </p>
        <ul class="predict-live-facts">
          ${testMae != null ? html`<li>${icon('cpu', { size: 13 })}Test-set MAE on ${realSamples(info) ? 'the training data' : 'synthetic data'}: <span class="num">${Number(testMae).toFixed(1)} min</span></li>` : ''}
          <li>${icon('clock', { size: 13 })}Only patients who have been called count. Emergencies and walk-outs can make waits differ from the estimate.</li>
          ${few ? html`<li class="is-warn">${icon('alert-triangle', { size: 13 })}Still a small sample: the figure will settle as more patients are seen.</li>` : ''}
        </ul>
      </div>
    </div>`;
}

function modelHtml(info) {
  if (!info || !info.loaded) {
    return html`<div class="section-header"><div class="section-heading"><h2 class="section-title" id="predict-model-title">${icon('cpu', { size: 18 })}About the model</h2></div></div>
      ${emptyState({
        icon: 'cpu',
        title: 'No trained model on the server',
        text: 'Predictions here need the trained model file. Until it is added, live queues estimate waits with queue × consultation time ÷ doctors.',
      })}`;
  }
  const m = info.metrics || {};
  const fmt = (v, d = 1) => (v == null ? '—' : Number(v).toFixed(d));
  // Metric that counts up once when the card first appears (see countUpModel).
  const count = (v, d = 1) => (v == null ? '—' : html`<span data-count="${v}" data-decimals="${d}">${fmt(v, d)}</span>`);
  const imp = [...(info.feature_importance || [])].sort((a, b) => b.importance - a.importance);
  const maxImp = Math.max(0.0001, ...imp.map((f) => f.importance));
  const r = info.feature_ranges || {};
  const rangeText = (k, unit = '') => (r[k] ? `${Math.round(r[k].min)}–${Math.round(r[k].max)}${unit}` : '—');
  const tiles = [
    { label: 'Mean absolute error', value: html`${count(m.mae)}<small>min</small>`, hint: 'Typical miss on the test set' },
    { label: 'RMSE', value: html`${count(m.rmse)}<small>min</small>`, hint: 'Weighs large misses more' },
    { label: 'R²', value: count(m.r2, 3), hint: 'Share of variation explained' },
    {
      label: 'Cross-validated MAE',
      value: m.cv_mae_mean == null ? '—' : html`${count(m.cv_mae_mean)}<small>± ${fmt(m.cv_mae_std)} min</small>`,
      hint: 'Average error across folds',
    },
    {
      label: 'Samples',
      value: info.n_samples == null ? '—' : count(info.n_samples, 0),
      hint: info.train_size != null ? `${info.train_size} train / ${info.test_size} test` : '',
    },
    { label: 'Trained', value: html`<span class="predict-tile-date">${formatDate(info.trained_at)}</span>`, hint: formatTime(info.trained_at) },
  ];

  return html`<div class="section-header">
      <div class="section-heading">
        <h2 class="section-title" id="predict-model-title">${icon('cpu', { size: 18 })}About the model</h2>
        <p class="section-sub">${info.model}${info.n_estimators ? `, ${info.n_estimators} trees` : ''}, trained on the <span class="mono">${info.dataset || 'unknown'}</span> dataset${realSamples(info) ? html`, including ${plural(realSamples(info), 'real visit')} from this hospital` : ''}</p>
      </div>
      ${realSamples(info)
        ? badge(`Retrained with ${plural(realSamples(info), 'real visit')}`, 'done', 'check')
        : badge('Synthetic training data', 'neutral', 'info')}
    </div>
    <div class="predict-model-grid">
      <dl class="predict-tiles">
        ${tiles.map((t) => html`<div class="predict-tile">
          <dt>${t.label}</dt>
          <dd class="predict-tile-value num">${t.value}</dd>
          ${t.hint && html`<dd class="predict-tile-hint">${t.hint}</dd>`}
        </div>`)}
      </dl>
      <div class="predict-importance">
        <h3 class="predict-subtitle">What drives the estimate</h3>
        <p class="predict-subtext">Feature importance: how much each input moves the prediction</p>
        <ul class="predict-imp-list">
          ${imp.map((f, i) => html`<li class="predict-imp-row" style="--i: ${i}">
            <span class="predict-imp-label">${FEATURE_LABEL[f.feature] || f.feature}</span>
            <span class="predict-imp-track" role="img" aria-label="${FEATURE_LABEL[f.feature] || f.feature}: ${(f.importance * 100).toFixed(0)}%">
              <span class="predict-imp-bar" style="width: ${((f.importance / maxImp) * 100).toFixed(1)}%"></span>
            </span>
            <span class="predict-imp-value num">${f.importance < 0.01 ? '<1' : Math.round(f.importance * 100)}%</span>
          </li>`)}
        </ul>
        <p class="predict-ranges">Trained on queues of ${rangeText('queue_size')} patients, ${rangeText('avg_service_time', ' min')} consultations,
          ${rangeText('doctors_available')} doctors, between ${r.hour_of_day ? hourText(Math.round(r.hour_of_day.min)) : '—'} and ${r.hour_of_day ? hourText(Math.round(r.hour_of_day.max)) : '—'}.</p>
      </div>
    </div>
    <div class="notice notice-info predict-honest">
      ${icon('alert-circle', { size: 18 })}
      <div>
        <strong>Read these numbers with care.</strong>
        ${realSamples(info)
          ? html`The model learned from simulated queue scenarios plus ${plural(realSamples(info), 'real visit')} recorded here.
            The test-set metrics mix both, so the real-world accuracy card above is the better guide to how it performs at this hospital.`
          : html`The model learned from ${info.n_samples ?? 'a few hundred'} simulated queue scenarios, not real hospital records.
            The metrics show that the training pipeline works; they don’t measure how accurate it would be at a real hospital.
            The real-world accuracy card above tracks that once patients are seen.`}
        ${info.note && html`<span class="predict-honest-src">${info.note}</span>`}
      </div>
    </div>`;
}

/* ------------------------------------------------------------------ view */

export default {
  id: 'predict',
  title: 'AI Prediction',
  subtitle: 'Explore the waiting-time model',
  async mount(el, ctx) {
    const now = new Date();
    const values = { queue_size: 8, avg_service_time: 12, hour_of_day: now.getHours(), doctors_available: 2 };
    el.innerHTML = layout(values);

    const form = $('[data-form]', el);
    const resultEl = $('[data-result]', el);
    const chartEl = $('[data-chart]', el);
    const modelEl = $('[data-model]', el);
    const liveEl = $('[data-live]', el);
    const predictBtn = $('[data-predict]', el);
    const deptSel = $('[data-dept]', el);
    const fillStatus = $('[data-fill-status]', el);

    let ranges = null; // feature_ranges from /model/info
    let perDoctor = null; // max_queue_per_doctor from /model/info (load rule)
    let seq = 0;
    let lastResult = null; // { res, values, heuristicMode }
    let whatif = { key: '', points: null };
    let filledFrom = '';
    let drawnCurve = ''; // what-if key of the curve on screen: decides intro / update / move
    let lastVerdict = '';
    let modelShown = false;
    let modelIO = null;
    // Drives the big-number tween. Never attached: format() paints the styled digits.
    const bigTween = document.createElement('span');

    /* ---------- inputs */

    const numberInput = (key) => $(`#pf-${key}`, el);
    const rangeInput = (key) => $(`[data-range="${key}"]`, el);

    function setValue(key, v, { from } = {}) {
      const f = BY_KEY[key];
      const val = clamp(Math.round(Number(v)), f.min, f.max);
      values[key] = val;
      if (from !== 'number') numberInput(key).value = val;
      if (from !== 'range') rangeInput(key).value = val;
      numberInput(key).removeAttribute('aria-invalid');
      paintTrack(key);
      if (key === 'hour_of_day') $('[data-hour-text]', el).textContent = hourText(val);
    }

    /** Fill the slider track up to the thumb and show the training band. */
    function paintTrack(key) {
      const f = BY_KEY[key];
      const pct = ((values[key] - f.min) / (f.max - f.min)) * 100;
      rangeInput(key).style.setProperty('--fill', `${pct}%`);
    }

    function paintTrainBands() {
      FIELDS.forEach((f) => {
        const r = ranges?.[f.key];
        const band = $(`[data-field="${f.key}"] [data-train]`, el);
        if (!r) {
          band.hidden = true;
          return;
        }
        const lo = clamp(r.min, f.min, f.max);
        const hi = clamp(r.max, f.min, f.max);
        band.style.left = `${((lo - f.min) / (f.max - f.min)) * 100}%`;
        band.style.width = `${((hi - lo) / (f.max - f.min)) * 100}%`;
        band.title = `Trained on ${Math.round(r.min)}–${Math.round(r.max)}`;
        band.hidden = false;
        $(`[data-field="${f.key}"] [data-train-label]`, el).textContent =
          f.key === 'hour_of_day'
            ? `trained on ${hourText(Math.round(r.min))} – ${hourText(Math.round(r.max))}`
            : `trained on ${Math.round(r.min)}–${Math.round(r.max)}`;
      });
    }

    FIELDS.forEach((f) => paintTrack(f.key));

    const autoPredict = debounce(() => runPredict(), 350);

    const markEdited = () => {
      if (filledFrom) fillStatus.textContent = `Started from ${filledFrom}’s live queue, then edited.`;
    };

    form.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.range) {
        setValue(t.dataset.range, t.value, { from: 'range' });
        markEdited();
        autoPredict();
      } else if (t.type === 'number') {
        const f = BY_KEY[t.name];
        const n = Number(t.value);
        const valid = t.value !== '' && Number.isFinite(n) && n >= f.min && n <= f.max;
        if (valid) {
          setValue(f.key, n, { from: 'number' });
          markEdited();
          autoPredict();
        } else {
          t.setAttribute('aria-invalid', 'true');
        }
      }
    });
    // Commit (clamp) the number when the user leaves the box.
    form.addEventListener('change', (e) => {
      const t = e.target;
      if (t.type !== 'number') return;
      const f = BY_KEY[t.name];
      const n = Number(t.value);
      setValue(f.key, t.value === '' || !Number.isFinite(n) ? values[f.key] : n);
      autoPredict();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      autoPredict.cancel();
      runPredict({ explicit: true });
    });

    /* ---------- prediction */

    const whatifKey = (v) => `${v.avg_service_time}|${v.hour_of_day}|${v.doctors_available}`;

    async function loadWhatIf(v, heuristicMode) {
      const key = `${whatifKey(v)}|${heuristicMode ? 'h' : 'm'}`;
      if (whatif.key === key && whatif.points) return whatif.points;
      let points;
      if (heuristicMode) {
        points = WHATIF_STEPS.map((q) => ({ q, wait: heuristic({ ...v, queue_size: q }), inRange: true }));
      } else {
        const rows = await Promise.all(WHATIF_STEPS.map((q) => api.predict({ ...v, queue_size: q })));
        points = rows.map((r, i) => ({ q: WHATIF_STEPS[i], wait: r.predicted_wait_min, inRange: r.in_training_range }));
      }
      whatif = { key, points };
      return points;
    }

    /** mode: 'intro' | 'update' | 'move' | 'static' (see whatif-chart.js). */
    function drawChart(mode = 'static') {
      if (!lastResult || !whatif.points) return;
      renderWhatIf(chartEl, {
        points: whatif.points,
        current: { q: lastResult.values.queue_size, wait: lastResult.res.predicted_wait_min },
        xMax: 40,
        mode,
      });
      const q = lastResult.values.queue_size;
      $('[data-whatif-sub]', el).textContent =
        q > 40
          ? `Predicted wait for 0 to 40 patients. Your queue of ${q} is beyond the chart.`
          : 'Predicted wait for 0 to 40 patients, other inputs unchanged';
    }

    /** Tween the big result from the previous prediction (counts up from 0 the first time). */
    function showBig(target) {
      const min = Number(target);
      animateNumber(bigTween, min, {
        decimals: 1,
        duration: 600,
        format: (n) => {
          const big = $('.predict-big', resultEl);
          // Same text as formatMinutes; no "< 1 min" flicker at the start of a count-up.
          if (big) big.innerHTML = bigMinutes(min < 1 ? n : Math.max(1, n));
          return String(n);
        },
      });
    }

    async function runPredict({ explicit = false } = {}) {
      const id = ++seq;
      const v = { ...values };
      predictBtn.setAttribute('aria-busy', 'true');
      resultEl.closest('.predict-result').classList.add('is-updating');
      try {
        let res;
        let heuristicMode = false;
        try {
          res = await api.predict(v);
        } catch (err) {
          if (err.status !== 503) throw err;
          heuristicMode = true;
          res = { predicted_wait_min: heuristic(v), source: 'heuristic', model: null, in_training_range: null };
        }
        const points = await loadWhatIf(v, heuristicMode);
        if (id !== seq || !ctx.isActive()) return;
        lastResult = { res, values: v, heuristicMode };
        const verdict = rangeVerdict(res, heuristicMode);
        resultEl.innerHTML = resultHtml({ res, values: v, ranges, perDoctor, heuristicMode, swap: !!lastVerdict && verdict !== lastVerdict });
        lastVerdict = verdict;
        showBig(res.predicted_wait_min);
        whatif.points = points;
        const curve = whatif.key;
        drawChart(!drawnCurve ? 'intro' : curve !== drawnCurve ? 'update' : 'move');
        drawnCurve = curve;
        if (explicit && heuristicMode) toast.warning('The AI model isn’t loaded, so this uses the fallback formula.');
      } catch (err) {
        if (id !== seq || !ctx.isActive()) return;
        resultEl.innerHTML = errorState({ title: 'Couldn’t get a prediction', message: err.message });
        $('[data-action="retry"]', resultEl)?.addEventListener('click', () => runPredict({ explicit: true }));
        if (!lastResult) chartEl.innerHTML = emptyState({ icon: 'trending-up', title: 'No chart yet', text: 'The chart appears once a prediction succeeds.', compact: true });
        if (explicit) toast.error(err.message);
      } finally {
        if (id === seq && ctx.isActive()) {
          predictBtn.removeAttribute('aria-busy');
          resultEl.closest('.predict-result').classList.remove('is-updating');
        }
      }
    }

    /* ---------- fill from live queue */

    async function loadDepartments() {
      try {
        const depts = await getDepartments();
        if (!ctx.isActive()) return;
        deptSel.innerHTML = html`<option value="">Choose a department…</option>${depts.map((d) => html`<option value="${d.name}">${d.name}</option>`)}`;
        deptSel.disabled = false;
        const pre = ctx.query.get('department');
        if (pre && depts.some((d) => d.name === pre)) {
          deptSel.value = pre;
          await fillFrom(pre);
        }
      } catch (err) {
        if (!ctx.isActive()) return;
        deptSel.innerHTML = html`<option value="">Departments unavailable</option>`;
        fillStatus.textContent = err.message;
      }
    }

    async function fillFrom(name) {
      if (!name) return;
      deptSel.disabled = true;
      fillStatus.textContent = `Reading ${name}’s live queue…`;
      try {
        const q = await api.queue.get(name);
        if (!ctx.isActive()) return;
        const waiting = Array.isArray(q.waiting) ? q.waiting.length : 0;
        setValue('queue_size', waiting);
        setValue('avg_service_time', q.avg_service_time);
        setValue('doctors_available', Math.max(1, q.doctors_available || 0));
        setValue('hour_of_day', new Date().getHours());
        filledFrom = name;
        const notes = [];
        if (waiting > BY_KEY.queue_size.max) notes.push(`queue capped at ${BY_KEY.queue_size.max}`);
        if (!q.doctors_available) notes.push('no doctor on duty, so 1 is assumed');
        fillStatus.textContent = `Filled from ${name} at ${formatTime(new Date())}: ${plural(waiting, 'patient')} waiting, ${plural(q.doctors_available, 'doctor')} on duty${notes.length ? ` (${notes.join('; ')})` : ''}.`;
        ctx.setQuery({ department: name });
        autoPredict.cancel();
        runPredict();
      } catch (err) {
        if (!ctx.isActive()) return;
        fillStatus.textContent = `Couldn’t read the queue: ${err.message}`;
        toast.error(err.message, { title: 'Live queue unavailable' });
      } finally {
        if (ctx.isActive()) deptSel.disabled = false;
      }
    }

    deptSel.addEventListener('change', () => fillFrom(deptSel.value));

    /* ---------- model info */

    async function loadModel() {
      modelEl.innerHTML = skeleton(4, { height: 14 });
      liveEl.innerHTML = skeleton(3, { height: 14 });
      try {
        const info = await api.modelInfo();
        if (!ctx.isActive()) return;
        ranges = info?.loaded ? info.feature_ranges || null : null;
        perDoctor = info?.loaded ? info.max_queue_per_doctor || null : null;
        modelEl.innerHTML = modelHtml(info);
        liveEl.innerHTML = liveHtml(info);
        if (!modelShown) revealModel();
        modelShown = true;
        paintTrainBands();
        if (lastResult) resultEl.innerHTML = resultHtml({ ...lastResult, ranges, perDoctor });
      } catch (err) {
        if (!ctx.isActive()) return;
        modelEl.innerHTML = errorState({ title: 'Couldn’t load model details', message: err.message });
        liveEl.innerHTML = errorState({ title: 'Couldn’t load real-world accuracy', message: err.message });
        $('[data-action="retry"]', liveEl)?.addEventListener('click', loadModel);
        $('[data-action="retry"]', modelEl)?.addEventListener('click', loadModel);
      }
    }

    /**
     * Model metrics count up and the importance bars grow once, when the card first
     * scrolls into view (it usually starts below the fold).
     */
    function revealModel() {
      if (reducedMotion() || typeof IntersectionObserver === 'undefined') return;
      const list = $('.predict-imp-list', modelEl);
      list?.classList.add('is-waiting');
      modelIO = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        modelIO.disconnect();
        modelIO = null;
        list?.classList.replace('is-waiting', 'is-intro');
        modelEl.querySelectorAll('[data-count]').forEach((n) => {
          const d = Number(n.dataset.decimals) || 0;
          animateNumber(n, Number(n.dataset.count), { decimals: d, duration: 700, format: (v) => v.toFixed(d) });
        });
      }, { threshold: 0.3 });
      modelIO.observe(modelEl);
    }

    /* ---------- resize */

    let chartSize = '';
    const ro = new ResizeObserver(() => {
      const size = `${chartEl.clientWidth}x${chartEl.clientHeight}`;
      if (size === chartSize) return;
      chartSize = size;
      drawChart('static');
    });
    ro.observe(chartEl);

    loadModel();
    loadDepartments();
    runPredict();

    return () => {
      autoPredict.cancel();
      ro.disconnect();
      modelIO?.disconnect();
      seq += 1; // ignore in-flight responses
    };
  },
};
