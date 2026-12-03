/**
 * Queue Display Board — full-screen waiting-room TV (#/display).
 * main.js adds body.is-display (no sidebar/topbar). The board has its own theme, independent of
 * the app's: dark navy by default (best on a TV), or a light "daylight" board for bright waiting
 * rooms. The choice is remembered per screen (localStorage) and pinned as data-theme on the root.
 *
 * Polls GET /display every POLL.display ms. Tokens that became "Called" since the previous poll
 * flash for 6 s, are announced in the footer and, if the voice toggle is on, spoken aloud.
 * Tiles are re-rendered only when their markup changes, so running animations are not restarted;
 * waiting counts are left out of that comparison and tween in place instead.
 * Motion is calm on purpose (TV across a waiting room): tiles fade up once on first load, the
 * "Called" pulse is one shared slow rhythm, a new call gets one soft glow for 6 s.
 * A token that newly appears in "Now serving" rolls in like a departures board (split-flap,
 * only the characters that change), on real changes only. The background light drifts very
 * slowly (display.css); both are off under prefers-reduced-motion.
 */
import { html, formatMinutes, $ } from '../core/utils.js';
import { api } from '../core/api.js';
import { createPoller } from '../core/poller.js';
import { deptMeta, deptStyle } from '../core/departments.js';
import { POLL } from '../config.js';
import { hospitalName } from '../core/session.js';
import { icon } from '../components/icons.js';
import { errorState } from '../components/ui.js';
import { animateNumber, flashChange, stagger, withViewTransition } from '../core/motion.js';
import { splitFlap } from '../core/split-flap.js';

const FLASH_MS = 6000;
const PULSE_MS = 2400; // period of the shared "Called" pulse (matches board-called in display.css)
const VOICE_KEY = 'mediflow_display_voice';
const THEME_KEY = 'mediflow_display_theme'; // read before first paint by js/boot-theme.js too

const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
const DATE_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const SEC_FMT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true });

const hasSpeech = typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;

function readVoicePref() {
  try {
    return localStorage.getItem(VOICE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeVoicePref(on) {
  try {
    localStorage.setItem(VOICE_KEY, on ? '1' : '0');
  } catch {
    /* private mode: preference just isn't remembered */
  }
}

function readThemePref() {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function writeThemePref(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* private mode: preference just isn't remembered */
  }
}

const themeIcon = (theme) => icon(theme === 'dark' ? 'sun' : 'moon', { size: 18 });
const themeLabel = (theme) => (theme === 'dark' ? 'Switch to light board' : 'Switch to dark board');

/** "T009" → "T 0 0 9" so the synthesiser reads each character. */
const spellToken = (t) => String(t).split('').join(' ');

/* ---------------------------------------------------------------- markup */

const brandMark = html`<svg class="board-mark" viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="9" fill="currentColor"/>
    <path d="M16 9.5v13M9.5 16h13" stroke="#fff" stroke-width="7" stroke-linecap="round"/>
    <path d="M7.5 16h4l1.8-3.2 2.9 6.4 2.3-4.6 1.3 1.4h4.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

function shell(voiceOn, theme) {
  return html`<div class="board" data-theme="${theme}">
    <header class="board-head">
      <div class="board-brand">
        ${brandMark}
        <div class="board-brand-text">
          <h1 class="board-title" data-hospital>${hospitalName()}</h1>
          <p class="board-caption">Outpatient queue</p>
        </div>
      </div>

      <ul class="board-legend" aria-label="Status legend">
        <li class="board-legend-item is-called"><span class="board-legend-dot" aria-hidden="true"></span>Called: please proceed</li>
        <li class="board-legend-item is-consult"><span class="board-legend-dot" aria-hidden="true"></span>In consultation</li>
      </ul>

      <div class="board-clock">
        <time class="board-time" data-time aria-live="off"></time>
        <p class="board-date" data-date></p>
      </div>

      <div class="board-controls">
        ${hasSpeech && html`<button type="button" class="board-ctl" data-voice aria-pressed="${voiceOn ? 'true' : 'false'}" aria-label="Voice announcements" title="Voice announcements">
          ${icon(voiceOn ? 'volume-2' : 'volume-x', { size: 18 })}<span data-voice-label>${voiceOn ? 'Voice on' : 'Voice off'}</span>
        </button>`}
        <button type="button" class="board-ctl is-icon" data-board-theme aria-label="${themeLabel(theme)}" title="${themeLabel(theme)}">${themeIcon(theme)}</button>
        <button type="button" class="board-ctl is-icon" data-fullscreen aria-label="Full screen" title="Full screen">${icon('maximize', { size: 18 })}</button>
        <a class="board-ctl" href="#/dashboard" title="Exit display (Esc)">${icon('log-out', { size: 18 })}<span>Exit</span></a>
      </div>
    </header>

    <main class="board-grid" data-grid aria-label="Department queues">
      ${Array.from({ length: 8 }, () => html`<div class="board-tile is-skeleton"><span class="skeleton skeleton-line"></span><span class="skeleton skeleton-block"></span><span class="skeleton skeleton-line"></span></div>`)}
    </main>

    <footer class="board-foot">
      <div class="board-ticker" data-ticker aria-live="assertive">
        <p class="board-ticker-idle">${icon('info', { size: 18 })}Please keep your token slip ready. Emergency cases are seen first.</p>
      </div>
      <p class="board-conn" data-conn><span class="board-conn-dot" aria-hidden="true"></span><span data-conn-text>Connecting…</span></p>
    </footer>
  </div>`;
}

/** "Now serving" in board order (Called first), as many as a tile shows. */
const sortServing = (d) => [...(d.now_serving || [])].sort((a, b) => (a.status === 'Called' ? 0 : 1) - (b.status === 'Called' ? 0 : 1));
const servingShown = (d) => sortServing(d).slice(0, 4);

function tileHtml(d, flashUntil, now) {
  const meta = deptMeta(d.department);
  const serving = sortServing(d);
  const flashing = serving.filter((s) => s.status === 'Called' && (flashUntil.get(`${d.department}|${s.token}`) || 0) > now);
  const flashStart = flashing.length ? Math.max(...flashing.map((s) => flashUntil.get(`${d.department}|${s.token}`))) - FLASH_MS : 0;
  const flashDelay = flashing.length ? `; --flash-delay: ${(-(now - flashStart) / 1000).toFixed(2)}s` : '';
  const shown = servingShown(d);
  const density = shown.length >= 3 ? ' is-dense' : shown.length === 2 ? ' is-pair' : '';

  return html`<article class="board-tile${flashing.length ? ' is-flash' : ''}" style="${deptStyle(d.department)}${flashDelay}" aria-label="${d.department}">
    <header class="board-tile-head">
      <span class="board-tile-icon" aria-hidden="true">${icon(meta.icon, { size: 22 })}</span>
      <h2 class="board-tile-name">${d.department}</h2>
      <span class="board-waiting"><b data-waiting>${d.waiting}</b> waiting</span>
    </header>

    <section class="board-now">
      <p class="board-label">Now serving</p>
      ${serving.length
        ? html`<ul class="board-now-list${density}">
            ${shown.map((s) => {
              const called = s.status === 'Called';
              const isNew = called && (flashUntil.get(`${d.department}|${s.token}`) || 0) > now;
              return html`<li class="board-now-item ${called ? 'is-called' : 'is-consult'}${isNew ? ' is-new' : ''}">
                <span class="board-token">${s.token}</span>
                <span class="board-status">${called ? html`<span class="board-status-dot" aria-hidden="true"></span>Please proceed` : 'In consultation'}</span>
              </li>`;
            })}
          </ul>`
        : html`<p class="board-idle">${d.waiting ? 'Next call shortly' : 'No patients being seen'}</p>`}
    </section>

    <section class="board-next">
      <p class="board-label">Up next</p>
      ${d.up_next && d.up_next.length
        ? html`<ol class="board-next-list">${d.up_next.map((t) => html`<li class="board-next-token">${t}</li>`)}</ol>`
        : html`<p class="board-next-empty">No one waiting</p>`}
    </section>

    <footer class="board-tile-foot">
      ${icon('clock', { size: 16 })}<span>New arrivals wait</span><b class="board-est">${formatMinutes(d.estimated_wait_new_min)}</b>
    </footer>
  </article>`;
}

function infoTileHtml(depts) {
  const waiting = depts.reduce((n, d) => n + (d.waiting || 0), 0);
  const serving = depts.reduce((n, d) => n + (d.now_serving || []).length, 0);
  return html`<aside class="board-tile board-info" aria-label="How the queue works">
    <p class="board-info-title">How it works</p>
    <ol class="board-steps">
      <li><span class="board-step-n" aria-hidden="true">1</span><span>Find your department on this screen.</span></li>
      <li><span class="board-step-n is-called" aria-hidden="true">2</span><span>When your token turns <b class="board-amber">amber</b>, go to the consultation room.</span></li>
      <li><span class="board-step-n" aria-hidden="true">3</span><span>Missed it? Ask at the front desk.</span></li>
    </ol>
    <div class="board-info-stats">
      <div><b data-info="waiting">${waiting}</b><span data-info="waiting-label">${waiting === 1 ? 'patient' : 'patients'} waiting</span></div>
      <div><b data-info="serving">${serving}</b><span>being seen now</span></div>
    </div>
  </aside>`;
}

/* ------------------------------------------------------------------ view */

export default {
  id: 'display',
  title: 'Queue Display Board',
  subtitle: 'Waiting-room screen',
  mount(el, ctx) {
    let voiceOn = hasSpeech && readVoicePref();
    let theme = readThemePref();
    el.innerHTML = shell(voiceOn, theme);

    const board = $('.board', el);
    const grid = $('[data-grid]', el);
    const ticker = $('[data-ticker]', el);
    const conn = $('[data-conn]', el);
    const connText = $('[data-conn-text]', el);
    const timeEl = $('[data-time]', el);
    const dateEl = $('[data-date]', el);

    const timers = new Set();
    const later = (fn, ms) => {
      const t = setTimeout(() => {
        timers.delete(t);
        fn();
      }, ms);
      timers.add(t);
      return t;
    };

    /* ---------- clock */
    const tick = () => {
      const now = new Date();
      const parts = TIME_FMT.formatToParts(now);
      const hm = parts.filter((p) => p.type === 'hour' || p.type === 'minute' || p.type === 'literal').map((p) => p.value).join('').trim();
      const ampm = parts.find((p) => p.type === 'dayPeriod')?.value || '';
      const sec = String(now.getSeconds()).padStart(2, '0');
      timeEl.innerHTML = html`<span class="board-hm">${hm}</span><span class="board-sec">:${sec}</span><span class="board-ampm">${ampm}</span>`;
      timeEl.setAttribute('datetime', now.toISOString());
      dateEl.textContent = DATE_FMT.format(now);
    };
    tick();
    const clock = setInterval(tick, 1000);

    /* ---------- voice */
    const voiceBtn = $('[data-voice]', el);
    const speak = (text) => {
      if (!voiceOn || !hasSpeech) return;
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'en-IN';
        u.rate = 0.92;
        window.speechSynthesis.speak(u);
      } catch {
        /* speech is best-effort */
      }
    };
    voiceBtn?.addEventListener('click', () => {
      voiceOn = !voiceOn;
      writeVoicePref(voiceOn);
      voiceBtn.setAttribute('aria-pressed', String(voiceOn));
      voiceBtn.innerHTML = html`${icon(voiceOn ? 'volume-2' : 'volume-x', { size: 18 })}<span data-voice-label>${voiceOn ? 'Voice on' : 'Voice off'}</span>`;
      if (voiceOn) speak('Voice announcements on.');
      else window.speechSynthesis.cancel();
    });

    /* ---------- board theme (cross-fades where View Transitions are supported) */
    const themeBtn = $('[data-board-theme]', el);
    themeBtn.addEventListener('click', () => {
      theme = theme === 'dark' ? 'light' : 'dark';
      writeThemePref(theme);
      withViewTransition(() => {
        board.dataset.theme = theme;
        themeBtn.innerHTML = themeIcon(theme);
        themeBtn.setAttribute('aria-label', themeLabel(theme));
        themeBtn.title = themeLabel(theme);
      });
    });

    /* ---------- full screen */
    const fsBtn = $('[data-fullscreen]', el);
    const syncFs = () => {
      const on = !!document.fullscreenElement;
      fsBtn.innerHTML = icon(on ? 'minimize' : 'maximize', { size: 18 });
      fsBtn.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
      fsBtn.title = on ? 'Exit full screen' : 'Full screen';
    };
    if (!document.fullscreenEnabled) fsBtn.hidden = true;
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      else document.documentElement.requestFullscreen?.().catch(() => {});
    });
    document.addEventListener('fullscreenchange', syncFs);

    /* ---------- announcements (footer ticker) */
    const queue = [];
    let announcing = false;
    const idleTicker = ticker.innerHTML;
    const nextAnnouncement = () => {
      const item = queue.shift();
      if (!item) {
        announcing = false;
        board.classList.remove('is-announcing');
        ticker.innerHTML = idleTicker;
        return;
      }
      announcing = true;
      board.classList.add('is-announcing');
      ticker.innerHTML = html`<p class="board-announce" style="${deptStyle(item.department)}">
        ${icon('bell', { size: 22 })}
        <span>Token</span> <b class="board-announce-token">${item.token}</b> <span>please proceed to</span> <b>${item.department}</b>
      </p>`;
      speak(`Token ${spellToken(item.token)}, please proceed to ${item.department}.`);
      later(nextAnnouncement, FLASH_MS);
    };

    /* ---------- data */
    const flashUntil = new Map(); // "dept|token" → epoch ms
    let prevCalled = null; // Set of "dept|token" from the previous successful poll
    const tileCache = new Map(); // dept → last markup
    let layoutKey = '';
    let hasData = false;

    /** Tween a count from its previous value; flash it only when a poll changed it. */
    const setCount = (node, value, prev) => {
      if (!node) return;
      if (prev !== undefined) node.dataset.motionValue = String(prev);
      else node.dataset.motionValue = String(value); // first paint: show it, don't count up
      if (animateNumber(node, value) && prev !== undefined) flashChange(node);
    };

    const waitingShown = new Map(); // dept → waiting count on screen
    const tokensShown = new Map(); // dept → now-serving tokens on screen, in board order

    /**
     * Roll the tokens that just appeared in a tile. A token that was already on the tile
     * (it only moved or changed status) stays still. A new token rolls from the token it
     * replaced in the same row when that one has left, otherwise in from blank.
     */
    const rollNewTokens = (slot, before, after) => {
      if (!before) return; // first paint of this tile: the stagger entrance covers it
      const els = slot.querySelectorAll('.board-now-item .board-token');
      after.forEach((token, i) => {
        if (before.includes(token) || !els[i]) return;
        const replaced = before[i] && !after.includes(before[i]) ? before[i] : '';
        splitFlap(els[i], token, { from: replaced, delay: 60, line: 'rgba(2, 6, 16, 0.6)' });
      });
    };
    let infoShown = null; // { waiting, serving } on screen

    function render(data) {
      const depts = data.departments || [];
      const now = Date.now();
      for (const [k, until] of flashUntil) if (until <= now) flashUntil.delete(k);

      const key = depts.map((d) => d.department).join('|');
      const firstLayout = !layoutKey;
      if (key !== layoutKey) {
        layoutKey = key;
        tileCache.clear();
        waitingShown.clear();
        infoShown = null;
        const slots = depts.length + 1;
        const cols = slots <= 4 ? 2 : slots <= 6 ? 3 : slots <= 8 ? 4 : 5;
        grid.style.setProperty('--cols', cols);
        grid.style.setProperty('--rows', Math.ceil(slots / cols));
        grid.innerHTML = html`${depts.map((d) => html`<div class="board-slot" data-dept="${d.department}"></div>`)}<div class="board-slot" data-info></div>`;
      }

      depts.forEach((d) => {
        const markup = String(tileHtml(d, flashUntil, now));
        // Ignore the flash-delay value and the waiting count when deciding whether the tile
        // really changed: the count tweens in place below.
        const sig = markup.replace(/--flash-delay: [-\d.]+s/, '').replace(/<b data-waiting>\d+<\/b>/, '');
        const slot = grid.querySelector(`[data-dept="${CSS.escape(d.department)}"]`);
        if (!slot) return;
        const prev = waitingShown.get(d.department);
        const tokens = servingShown(d).map((s) => s.token);
        if (tileCache.get(d.department) !== sig) {
          tileCache.set(d.department, sig);
          slot.innerHTML = markup;
          // One shared phase for every "Called" pulse, so a re-rendered tile stays in step.
          slot.firstElementChild?.style.setProperty('--pulse-delay', `${-(performance.now() % PULSE_MS).toFixed(0)}ms`);
          rollNewTokens(slot, tokensShown.get(d.department), tokens);
        }
        tokensShown.set(d.department, tokens);
        setCount($('[data-waiting]', slot), d.waiting, prev);
        waitingShown.set(d.department, d.waiting);
      });

      const infoSlot = $('[data-info]', grid);
      if (!infoShown) infoSlot.innerHTML = infoTileHtml(depts);
      const waiting = depts.reduce((n, d) => n + (d.waiting || 0), 0);
      const serving = depts.reduce((n, d) => n + (d.now_serving || []).length, 0);
      setCount($('[data-info="waiting"]', infoSlot), waiting, infoShown?.waiting);
      setCount($('[data-info="serving"]', infoSlot), serving, infoShown?.serving);
      $('[data-info="waiting-label"]', infoSlot).textContent = `${waiting === 1 ? 'patient' : 'patients'} waiting`;
      infoShown = { waiting, serving };

      // Tiles fade up once, when the board first fills; never on the 5 s poll.
      if (firstLayout) stagger(grid, ':scope > .board-slot', { step: 45 });
    }

    async function load() {
      try {
        const data = await api.display();
        if (!ctx.isActive()) return;
        const now = Date.now();
        const called = new Set();
        const fresh = [];
        (data.departments || []).forEach((d) =>
          (d.now_serving || []).forEach((s) => {
            if (s.status !== 'Called') return;
            const k = `${d.department}|${s.token}`;
            called.add(k);
            if (prevCalled && !prevCalled.has(k)) fresh.push({ department: d.department, token: s.token, key: k });
          }),
        );
        prevCalled = called;
        // Public board: the hospital name comes with the (signed-out friendly) /api/display payload.
        const titleEl = el.querySelector('[data-hospital]');
        if (data.hospital_name && titleEl && titleEl.textContent !== data.hospital_name) titleEl.textContent = data.hospital_name;
        fresh.forEach((f) => flashUntil.set(f.key, now + FLASH_MS));
        render(data);
        hasData = true;
        if (fresh.length) {
          queue.push(...fresh);
          if (!announcing) nextAnnouncement();
          // Re-render once the flash has run its course so the highlight is removed cleanly.
          later(() => ctx.isActive() && lastData && render(lastData), FLASH_MS + 60);
        }
        lastData = data;
        conn.classList.remove('is-offline');
        connText.textContent = `Live, updated ${SEC_FMT.format(new Date())}`;
      } catch (err) {
        if (!ctx.isActive()) return;
        conn.classList.add('is-offline');
        connText.textContent = 'Connection lost, reconnecting…';
        if (!hasData) {
          layoutKey = '';
          grid.style.setProperty('--cols', 1);
          grid.style.setProperty('--rows', 1);
          grid.innerHTML = html`<div class="board-error">${errorState({ title: 'The queue board can’t reach the server', message: `${err.message}. It will keep retrying every few seconds.` })}</div>`;
          $('[data-action="retry"]', grid)?.addEventListener('click', (e) => {
            e.currentTarget.setAttribute('aria-busy', 'true');
            poller.refresh();
          });
        }
      }
    }
    let lastData = null;

    const poller = createPoller(load, POLL.display);
    poller.start();

    /* ---------- keyboard */
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.fullscreenElement) ctx.navigate('/dashboard');
    };
    document.addEventListener('keydown', onKey);

    return () => {
      poller.stop();
      clearInterval(clock);
      timers.forEach(clearTimeout);
      timers.clear();
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', syncFs);
      if (hasSpeech) window.speechSynthesis.cancel();
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    };
  },
};

