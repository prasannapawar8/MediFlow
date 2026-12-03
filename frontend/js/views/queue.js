/**
 * Queue — #/queue[?department=Cardiology]
 *
 * Department tabs (waiting counts) · department header with "Call next" · three live columns
 * (Waiting / Called / In consultation) · token status lookup. Polls every POLL.queue ms and
 * re-renders a column only when its contents change, so nothing jumps on refresh.
 */
import { html, $, $$ } from '../core/utils.js';
import { api } from '../core/api.js';
import { getDepartments, on, emit } from '../core/store.js';
import { createPoller } from '../core/poller.js';
import { deptStyle } from '../core/departments.js';
import { POLL } from '../config.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import { openPatientDrawer } from '../components/drawer.js';
import { errorState, skeleton } from '../components/ui.js';
import { animateNumber, slidingMarker, stagger } from '../core/motion.js';
import { flipBoard } from './queue/motion.js';
import {
  COLUMNS,
  columnShell,
  columnSignature,
  headView,
  lookupResult,
  sinceText,
  slug,
  tabsView,
} from './queue/render.js';

/** "9" → "T009", "t12" → "T012". '' when it isn't a token. */
function normalizeToken(input) {
  const s = String(input || '').trim().toUpperCase().replace(/\s+/g, '');
  const m = /^T?(\d{1,6})$/.exec(s);
  return m ? `T${m[1].padStart(3, '0')}` : '';
}

function headSkeleton() {
  return html`<div class="queue-head-id"><span class="skeleton skeleton-block" style="width: 48px; height: 48px; border-radius: 14px"></span><div style="flex: 1; min-width: 180px">${skeleton(2, { height: 14 })}</div></div>`;
}

export default {
  id: 'queue',
  title: 'Queue',
  subtitle: 'Live department queues',

  async mount(el, ctx) {
    let depts;
    try {
      depts = await getDepartments(true);
    } catch (err) {
      if (!ctx.isActive()) return undefined;
      el.innerHTML = errorState({ title: 'Couldn’t load the queue', message: err.message });
      $('[data-action="retry"]', el)?.addEventListener('click', () => ctx.reload());
      return undefined;
    }
    if (!ctx.isActive()) return undefined;
    if (!depts.length) {
      el.innerHTML = errorState({ title: 'No departments configured', message: 'Add departments in the backend configuration.', retry: false });
      return undefined;
    }

    const wanted = (ctx.query.get('department') || '').toLowerCase();
    let dept = depts.find((d) => d.name.toLowerCase() === wanted)?.name || depts[0].name;
    if (wanted && dept.toLowerCase() !== wanted) toast.warning('That department doesn’t exist. Showing the first one instead.');

    el.innerHTML = html`
      <div class="view-stack queue-view">
        <div class="queue-tabs-bar">
          <div class="tabs queue-tabs" role="tablist" aria-label="Departments">${tabsView(depts, dept)}</div>
        </div>

        <div id="queue-panel" class="queue-panel" role="tabpanel" aria-labelledby="queue-tab-${slug(dept)}">
          <section class="card queue-head" style="${deptStyle(dept)}" aria-live="polite">${headSkeleton()}</section>

          <div class="queue-board">
            ${COLUMNS.map((c) => columnShell(c))}
          </div>
        </div>

        <section class="card queue-lookup" aria-labelledby="queue-lookup-title">
          <div class="queue-lookup-intro">
            <h2 class="card-title" id="queue-lookup-title">${icon('search', { size: 18 })}Check patient status</h2>
            <p class="card-sub">Enter the token from the patient’s slip, such as T009 or just 9.</p>
            <form class="queue-lookup-form" novalidate>
              <label class="sr-only" for="queue-lookup-input">Token number</label>
              <div class="input-group queue-lookup-input">
                <span class="input-icon">${icon('hash', { size: 16 })}</span>
                <input class="input" id="queue-lookup-input" name="token" type="text" inputmode="text" autocomplete="off"
                       spellcheck="false" maxlength="10" placeholder="T009" aria-describedby="queue-lookup-error">
              </div>
              <button type="submit" class="btn btn-primary">${icon('search', { size: 16 })}<span>Check status</span></button>
            </form>
            <p class="error-text" id="queue-lookup-error" aria-live="polite"></p>
          </div>
          <div class="queue-lookup-result" aria-live="polite">
            <p class="queue-lookup-placeholder">${icon('ticket', { size: 18 })}<span>The patient’s status, place in line and estimated wait appear here.</span></p>
          </div>
        </section>
      </div>`;

    const tabsEl = $('.queue-tabs', el);
    const panel = $('#queue-panel', el);
    const headEl = $('.queue-head', el);
    const board = $('.queue-board', el);
    const lookupForm = $('.queue-lookup-form', el);
    const lookupInput = $('#queue-lookup-input', el);
    const lookupError = $('#queue-lookup-error', el);
    const lookupBox = $('.queue-lookup-result', el);

    let data = null; // last queue payload for `dept`
    let lastOk = null; // Date of last successful load
    let failed = false;
    let loadSeq = 0;
    let headSig = '';
    const colSig = {};
    const colTokens = {}; // previous tokens per column, to highlight newcomers
    let lookupToken = null;
    let shownDept = null; // department whose cards are on the board (null → next render is an entrance)
    let entranceStep = 35; // first visit: 35 ms stagger; department switch: a quicker 25 ms
    const headCounts = {}; // last header counts, so a re-rendered header tweens from the old values

    // one sliding underline for the department tabs (re-measured whenever a tab changes size)
    const updateMarker = slidingMarker(tabsEl, '.tab[aria-selected="true"]', { axis: 'x', className: 'queue-tab-marker' });
    const tabsRO = new ResizeObserver(() => updateMarker());
    tabsRO.observe(tabsEl);
    $$('.queue-tab', tabsEl).forEach((t) => tabsRO.observe(t));

    // Columns start as skeletons
    COLUMNS.forEach((c) => {
      $(`[data-col="${c.key}"]`, board).innerHTML = html`<div class="queue-col-skeleton">${skeleton(3, { avatar: true, height: 14 })}</div>`;
    });

    /* ------------------------------------------------------- rendering */

    function renderHead() {
      const sig = JSON.stringify([
        data.department, data.doctors_available, data.doctors_total, data.avg_service_time,
        data.waiting.length, data.called.length, data.in_consultation.length,
        data.waiting[0]?.token, data.waiting[0]?.priority, failed,
      ]);
      if (sig === headSig) return;
      headSig = sig;
      const callBtn = $('[data-action="call-next"]', headEl);
      const busy = callBtn?.getAttribute('aria-busy') === 'true';
      const hadFocus = !!callBtn && callBtn === document.activeElement;
      headEl.setAttribute('style', deptStyle(data.department));
      headEl.innerHTML = headView(data, { stale: failed ? lastOk : null });
      const nextBtn = $('[data-action="call-next"]', headEl);
      if (busy) nextBtn?.setAttribute('aria-busy', 'true');
      if (hadFocus && nextBtn && !nextBtn.disabled) nextBtn.focus({ preventScroll: true });

      // Waiting / Called / In consultation tween from what was shown before
      $$('[data-head-count]', headEl).forEach((n) => {
        const key = n.dataset.headCount;
        const value = data[key].length;
        if (headCounts[key] !== undefined) {
          n.dataset.motionValue = String(headCounts[key]);
          n.textContent = String(headCounts[key]);
        }
        animateNumber(n, value, { duration: 450 });
        headCounts[key] = value;
      });
    }

    function renderColumn(col) {
      const list = data[col.key] || [];
      const sig = columnSignature(list);
      if (sig === colSig[col.key]) return;
      const body = $(`[data-col="${col.key}"]`, board);

      // keep keyboard focus on the same control across a re-render
      const focusKey = body.contains(document.activeElement) ? document.activeElement.dataset.focus : null;

      const prev = colTokens[col.key];
      body.innerHTML = list.length
        ? html`<ol class="queue-list">${list.map((p) => col.item(p, !!prev && !prev.has(p.token)))}</ol>`
        : col.empty(data.department);
      colSig[col.key] = sig;
      colTokens[col.key] = new Set(list.map((p) => p.token));

      if (focusKey) body.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
    }

    function render() {
      panel.classList.remove('is-switching');
      renderHead();
      COLUMNS.forEach((c) => animateNumber($(`[data-col-count="${c.key}"]`, board), (data[c.key] || []).length, { duration: 400 }));

      const changed = COLUMNS.filter((c) => columnSignature(data[c.key] || []) !== colSig[c.key]);
      if (!changed.length) return; // a poll with nothing new: leave the board completely still

      if (shownDept !== data.department) {
        // entrance (first load or another department): cards rise in, the three columns in parallel
        changed.forEach(renderColumn);
        shownDept = data.department;
        changed.forEach((c) => {
          const body = $(`[data-col="${c.key}"]`, board);
          const list = $('.queue-list', body);
          if (list) stagger(list, ':scope > .queue-item', { step: entranceStep });
          else stagger(body, ':scope > .empty', { step: entranceStep });
        });
        return;
      }

      // live change (this desk or another tab): cards travel from their old place to the new one
      const nextKeys = new Set(COLUMNS.flatMap((c) => (data[c.key] || []).map((p) => p.token)));
      const hadList = Object.fromEntries(changed.map((c) => [c.key, !!$(`[data-col="${c.key}"] .queue-list`, board)]));
      flipBoard(board, nextKeys, () => changed.forEach(renderColumn));
      changed.forEach((c) => {
        const body = $(`[data-col="${c.key}"]`, board);
        if (hadList[c.key] && $(':scope > .empty', body)) stagger(body, ':scope > .empty', { step: 0 });
      });
    }

    function renderTabCounts(list) {
      list.forEach((d) => {
        const pill = tabsEl.querySelector(`[data-count-for="${CSS.escape(d.name)}"]`);
        if (!pill) return;
        const n = d.waiting ?? 0;
        if (pill.dataset.motionValue === undefined) pill.dataset.motionValue = pill.textContent.trim();
        if (animateNumber(pill, n, { duration: 400 })) pill.setAttribute('aria-label', `${n} waiting`);
      });
    }

    function renderBoardError(err) {
      board.innerHTML = html`<div class="queue-board-error">${errorState({ message: err.message })}</div>`;
      $('[data-action="retry"]', board)?.addEventListener('click', () => {
        board.innerHTML = COLUMNS.map((c) => columnShell(c)).join('');
        COLUMNS.forEach((c) => {
          colSig[c.key] = undefined;
          $(`[data-col="${c.key}"]`, board).innerHTML = html`<div class="queue-col-skeleton">${skeleton(3, { avatar: true, height: 14 })}</div>`;
        });
        shownDept = null;
        poller.refresh();
      });
    }

    /* --------------------------------------------------------- loading */

    async function load() {
      const mySeq = ++loadSeq;
      const forDept = dept;
      const [qRes, dRes] = await Promise.allSettled([api.queue.get(forDept), getDepartments(true)]);
      if (!ctx.isActive() || mySeq !== loadSeq || forDept !== dept) return;

      if (dRes.status === 'fulfilled') renderTabCounts(dRes.value);

      if (qRes.status === 'rejected') {
        failed = true;
        if (data) {
          renderHead(); // shows the "offline, showing hh:mm" marker; columns keep the last good data
        } else {
          headEl.innerHTML = headSkeleton();
          renderBoardError(qRes.reason);
        }
        return;
      }

      const wasBoardError = !!$('.queue-board-error', board);
      if (wasBoardError) {
        board.innerHTML = COLUMNS.map((c) => columnShell(c)).join('');
        COLUMNS.forEach((c) => { colSig[c.key] = undefined; });
        shownDept = null;
      }
      failed = false;
      data = qRes.value;
      lastOk = new Date();
      render();
      refreshLookup();
    }

    const poller = createPoller(load, POLL.queue);

    /* ---------------------------------------------------------- tabs */

    function selectDept(name, { focus = false } = {}) {
      if (!name || name === dept) return;
      dept = name;
      ctx.setQuery({ department: name });
      $$('.queue-tab', tabsEl).forEach((t) => {
        const on_ = t.dataset.dept === name;
        t.setAttribute('aria-selected', on_ ? 'true' : 'false');
        t.tabIndex = on_ ? 0 : -1;
        if (on_) {
          if (focus) t.focus();
          t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          panel.setAttribute('aria-labelledby', t.id);
        }
      });
      updateMarker();
      // new department: forget signatures so everything renders fresh (and nothing flashes as "new")
      data = null;
      headSig = '';
      shownDept = null;
      entranceStep = 25;
      COLUMNS.forEach((c) => {
        colSig[c.key] = undefined;
        colTokens[c.key] = undefined;
      });
      panel.classList.add('is-switching');
      headEl.setAttribute('style', deptStyle(name));
      poller.refresh();
    }

    tabsEl.addEventListener('click', (e) => {
      const tab = e.target.closest('.queue-tab');
      if (tab) selectDept(tab.dataset.dept);
    });

    tabsEl.addEventListener('keydown', (e) => {
      const tabs = $$('.queue-tab', tabsEl);
      const i = tabs.findIndex((t) => t.dataset.dept === dept);
      let j = null;
      if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j == null) return;
      e.preventDefault();
      selectDept(tabs[j].dataset.dept, { focus: true });
    });

    /* ------------------------------------------------------- actions */

    async function runAction(btn, fn, { onError } = {}) {
      if (btn.getAttribute('aria-busy') === 'true') return;
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
      try {
        await fn();
        emit('data:changed', { source: 'queue' }); // our listener refreshes immediately
      } catch (err) {
        if (onError) onError(err);
        else toast.error(err.message);
        poller.refresh();
      } finally {
        if (btn.isConnected) {
          btn.removeAttribute('aria-busy');
          btn.disabled = false;
        }
      }
    }

    headEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="call-next"]');
      if (!btn || btn.disabled) return;
      const forDept = dept;
      runAction(
        btn,
        async () => {
          const p = await api.queue.callNext(forDept);
          toast.success(`${p.name} can go to ${p.department} now.`, { title: `${p.token} called` });
        },
        {
          onError: (err) => {
            if (err.status === 404) toast.info(err.message || `No patients waiting in ${forDept}.`);
            else toast.error(err.message, { title: 'Couldn’t call the next patient' });
          },
        },
      );
    });

    board.addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]');
      if (action?.dataset.action === 'start' || action?.dataset.action === 'complete') {
        const { token } = action.dataset;
        const starting = action.dataset.action === 'start';
        runAction(action, async () => {
          const p = starting ? await api.patients.start(token) : await api.patients.complete(token);
          toast.success(starting ? `${p.name} is now with the doctor.` : `${p.name}’s visit is complete.`, {
            title: starting ? `${p.token} consultation started` : `${p.token} completed`,
          });
        });
        return;
      }
      if (action) return; // e.g. empty-state links
      const open = e.target.closest('[data-open]');
      const item = open || e.target.closest('.queue-item');
      if (item) openPatientDrawer(open ? open.dataset.open : item.dataset.token);
    });

    /* -------------------------------------------------------- lookup */

    async function lookup(token, { quiet = false } = {}) {
      try {
        const p = await api.patients.get(token);
        if (!ctx.isActive() || token !== lookupToken) return;
        lookupBox.innerHTML = lookupResult(p, { inView: p.department === dept });
      } catch (err) {
        if (!ctx.isActive() || token !== lookupToken) return;
        if (quiet) return; // background refresh: keep what is shown
        lookupBox.innerHTML =
          err.status === 404
            ? html`<p class="notice notice-warning queue-lookup-miss">${icon('alert-triangle', { size: 16 })}<span>No patient with token <b class="mono">${token}</b>. Check the number on the slip.</span></p>`
            : html`<p class="notice notice-danger queue-lookup-miss">${icon('wifi-off', { size: 16 })}<span>${err.message}</span></p>`;
        if (err.status === 404) lookupToken = null;
      }
    }

    function refreshLookup() {
      if (lookupToken) lookup(lookupToken, { quiet: true });
    }

    lookupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const token = normalizeToken(lookupInput.value);
      if (!token) {
        lookupError.innerHTML = html`${icon('alert-circle', { size: 13 })}<span>Enter a token such as T009, or just the number.</span>`;
        lookupInput.setAttribute('aria-invalid', 'true');
        lookupInput.focus();
        return;
      }
      lookupError.innerHTML = '';
      lookupInput.removeAttribute('aria-invalid');
      lookupInput.value = token;
      lookupToken = token;
      const btn = $('button[type="submit"]', lookupForm);
      btn.setAttribute('aria-busy', 'true');
      await lookup(token);
      btn.removeAttribute('aria-busy');
    });

    lookupInput.addEventListener('input', () => {
      if (lookupInput.getAttribute('aria-invalid')) {
        lookupError.innerHTML = '';
        lookupInput.removeAttribute('aria-invalid');
      }
    });

    lookupBox.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      if (btn.dataset.action === 'lookup-open') openPatientDrawer(btn.dataset.token);
      if (btn.dataset.action === 'goto-dept') {
        selectDept(btn.dataset.dept);
        tabsEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        $('.queue-lookup-actions [data-action="goto-dept"]', lookupBox)?.remove();
      }
    });

    /* --------------------------------------------------------- ticker */

    const ticker = setInterval(() => {
      $$('[data-since]', el).forEach((n) => {
        const t = sinceText(n.dataset.since, n.dataset.format);
        if (n.textContent !== t) n.textContent = t;
      });
    }, 1000);

    /* ------------------------------------------------------ lifecycle */

    const activeTab = $('.queue-tab[aria-selected="true"]', tabsEl);
    if (activeTab && tabsEl.scrollWidth > tabsEl.clientWidth) tabsEl.scrollLeft = Math.max(0, activeTab.offsetLeft - 16);
    updateMarker();
    poller.start();
    const offChanged = on('data:changed', () => poller.refresh());

    return () => {
      poller.stop();
      offChanged();
      clearInterval(ticker);
      tabsRO.disconnect();
    };
  },
};
