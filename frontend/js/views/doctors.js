/**
 * Doctors — roster with department filter, search, availability switches and "Add doctor".
 * Route: #/doctors   (optional ?department=)
 *
 * Motion: the card grid fades up in a stagger on first load and (quicker) when the filter or
 * search changes; refreshes triggered by other screens re-render silently. A newly added
 * doctor gets one highlight; an availability change crossfades the status line.
 */
import { html, debounce } from '../core/utils.js';
import { api } from '../core/api.js';
import { on, emit } from '../core/store.js';
import { DEPARTMENTS, deptMeta, deptStyle } from '../core/departments.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import { openModal } from '../components/modal.js';
import { avatar, deptChip, emptyState, errorState } from '../components/ui.js';
import { stagger } from '../core/motion.js';
import { can } from '../core/session.js';

const SOURCE = 'doctors';
const DEPT_ORDER = new Map(DEPARTMENTS.map((d, i) => [d.name, i]));

function sortDoctors(list) {
  return [...list].sort(
    (a, b) =>
      (DEPT_ORDER.get(a.department) ?? 99) - (DEPT_ORDER.get(b.department) ?? 99) ||
      a.name.localeCompare(b.name),
  );
}

/** "Dr. Meera Kulkarni" → "Meera Kulkarni" (the form shows "Dr." as a fixed prefix). */
function stripTitle(name) {
  return String(name || '').replace(/^\s*dr\.?\s+/i, '').trim();
}

function doctorCard(d, { isNew = false } = {}) {
  const color = deptMeta(d.department).color;
  const canToggle = can('doctors.availability');
  return html`<article class="card doc-card${d.available ? '' : ' is-off'}${isNew ? ' is-new' : ''}" data-id="${d.id}" style="${deptStyle(d.department)}">
      <div class="doc-card-main">
        <span class="doc-avatar">${avatar(d.name, { color, size: 48 })}</span>
        <div class="doc-card-text">
          <h3 class="doc-name">${d.name}</h3>
          <p class="doc-qual" title="${d.qualification}">${d.qualification}</p>
          <div class="doc-chip">${deptChip(d.department, { size: 'sm' })}</div>
        </div>
      </div>
      <div class="doc-card-foot">
        <span class="doc-status" data-status>
          <span class="doc-status-dot" aria-hidden="true"></span>
          <span data-status-text>${d.available ? 'Available' : 'Off duty'}</span>
        </span>
        <label class="switch switch-success doc-switch">
          <input type="checkbox" role="switch" data-toggle="${d.id}" ${d.available ? 'checked' : ''}
                 aria-label="${d.name} available" ${canToggle ? '' : html`disabled title="Reception or an admin changes availability"`}>
          <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
        </label>
      </div>
    </article>`;
}

function gridSkeleton() {
  return html`<div class="doc-grid" aria-busy="true" aria-label="Loading doctors">
      ${Array.from({ length: 6 }, () => html`<div class="card doc-card">
          <div class="doc-card-main">
            <span class="skeleton skeleton-circle" style="width:48px;height:48px"></span>
            <div class="stack-xs" style="flex:1">
              <span class="skeleton skeleton-line" style="width:70%"></span>
              <span class="skeleton skeleton-line" style="width:50%"></span>
              <span class="skeleton skeleton-line" style="width:40%;height:18px"></span>
            </div>
          </div>
          <div class="doc-card-foot"><span class="skeleton skeleton-line" style="width:30%"></span></div>
        </div>`)}
    </div>`;
}

export default {
  id: 'doctors',
  title: 'Doctors',
  subtitle: 'Availability and roster',

  async mount(el, ctx) {
    const initialDept = ctx.query.get('department');
    const state = {
      doctors: null,
      dept: DEPT_ORDER.has(initialDept) ? initialDept : '',
      search: '',
      newId: null,
      busy: new Set(),
    };

    el.innerHTML = html`<div class="view-stack doc-view">
        <div class="card doc-toolbar">
          <div class="doc-toolbar-top">
            <div class="input-group doc-search">
              <span class="input-icon">${icon('search', { size: 16 })}</span>
              <input class="input" type="search" placeholder="Search by name or qualification" aria-label="Search doctors" data-search autocomplete="off">
            </div>
            <p class="doc-summary" data-summary aria-live="polite"></p>
            ${can('doctors.create') ? html`<button type="button" class="btn btn-primary doc-add" data-add>${icon('plus', { size: 16 })}<span>Add doctor</span></button>` : ''}
          </div>
          <div class="doc-filters" role="group" aria-label="Filter by department" data-filters></div>
        </div>
        <div data-grid>${gridSkeleton()}</div>
      </div>`;

    const $grid = el.querySelector('[data-grid]');
    const $filters = el.querySelector('[data-filters]');
    const $summary = el.querySelector('[data-summary]');
    const $search = el.querySelector('[data-search]');

    const matches = (d) => {
      if (state.dept && d.department !== state.dept) return false;
      const q = state.search.trim().toLowerCase();
      if (!q) return true;
      return d.name.toLowerCase().includes(q) || d.qualification.toLowerCase().includes(q);
    };

    function renderFilters() {
      const counts = new Map();
      (state.doctors || []).forEach((d) => counts.set(d.department, (counts.get(d.department) || 0) + 1));
      const total = state.doctors?.length ?? 0;
      $filters.innerHTML = html`
        <button type="button" class="chip chip-filter" data-dept="" aria-pressed="${String(state.dept === '')}">All<span class="chip-count">${total}</span></button>
        ${DEPARTMENTS.map(
          (d) => html`<button type="button" class="chip chip-filter chip-dept" data-dept="${d.name}" style="${deptStyle(d.name)}" aria-pressed="${String(state.dept === d.name)}">${icon(d.icon, { size: 14 })}<span>${d.name}</span><span class="chip-count">${counts.get(d.name) || 0}</span></button>`,
        )}`;
    }

    function renderSummary() {
      if (!state.doctors) {
        $summary.textContent = '';
        return;
      }
      const shown = state.doctors.filter(matches);
      const avail = shown.filter((d) => d.available).length;
      const scope = state.dept ? html` in ${state.dept}` : '';
      $summary.innerHTML = html`<span class="doc-summary-dot${avail ? '' : ' is-none'}" aria-hidden="true"></span><span><strong><span class="num">${avail}</span> of <span class="num">${shown.length}</span></strong> ${shown.length === 1 ? 'doctor' : 'doctors'} available${scope}</span>`;
    }

    /** animate: 'intro' (first load), 'filter' (filter / search changed) or false (refresh). */
    function renderGrid({ animate = false } = {}) {
      if (!state.doctors) return;
      const shown = sortDoctors(state.doctors.filter(matches));
      if (!shown.length) {
        const searching = state.search.trim();
        $grid.innerHTML = html`<div class="card">${emptyState({
          icon: searching ? 'search' : 'stethoscope',
          title: searching ? 'No doctors match your search' : `No doctors in ${state.dept} yet`,
          text: searching
            ? `Nothing matches “${searching}”${state.dept ? ` in ${state.dept}` : ''}. Try a different name or qualification.`
            : 'Add a doctor to this department to start taking patients.',
          action: searching
            ? { label: 'Clear filters', icon: 'x', variant: 'secondary', action: 'clear' }
            : can('doctors.create') ? { label: 'Add doctor', icon: 'plus', action: 'add' } : null,
        })}</div>`;
        return;
      }
      $grid.innerHTML = html`<div class="doc-grid">${shown.map((d) => doctorCard(d, { isNew: d.id === state.newId }))}</div>`;
      state.newId = null;
      if (animate) stagger($grid.firstElementChild, ':scope > .doc-card', { step: animate === 'intro' ? 35 : 25 });
    }

    function renderAll(opts) {
      renderFilters();
      renderSummary();
      renderGrid(opts);
    }

    async function load() {
      try {
        const list = await api.doctors.list();
        if (!ctx.isActive()) return;
        const pending = new Map((state.doctors || []).filter((d) => state.busy.has(d.id)).map((d) => [d.id, d.available]));
        const first = !state.doctors;
        state.doctors = (Array.isArray(list) ? list : []).map((d) => (pending.has(d.id) ? { ...d, available: pending.get(d.id) } : d));
        // ^ keep in-flight optimistic values so a refresh can't flip a switch back mid-request
        renderAll({ animate: first ? 'intro' : false });
      } catch (err) {
        if (!ctx.isActive()) return;
        if (state.doctors) {
          toast.error(err.message, { title: 'Couldn’t refresh doctors' });
          return;
        }
        $grid.innerHTML = errorState({ title: 'Couldn’t load doctors', message: err.message });
        $grid.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
          $grid.innerHTML = gridSkeleton();
          load();
        });
      }
    }

    function updateCard(doc) {
      const card = $grid.querySelector(`.doc-card[data-id="${doc.id}"]`);
      if (!card) return;
      card.classList.toggle('is-off', !doc.available);
      const input = card.querySelector('[data-toggle]');
      if (input) input.checked = doc.available;
      const text = card.querySelector('[data-status-text]');
      const label = doc.available ? 'Available' : 'Off duty';
      if (text && text.textContent !== label) {
        text.textContent = label;
        // Crossfade the new status word (CSS keyframe; colours transition on their own).
        text.classList.remove('is-swapped');
        void text.offsetWidth;
        text.classList.add('is-swapped');
      }
    }

    async function toggle(input) {
      const id = Number(input.dataset.toggle);
      const doc = state.doctors?.find((d) => d.id === id);
      if (!doc || state.busy.has(id)) {
        input.checked = !!doc?.available;
        return;
      }
      const next = input.checked;
      const prev = doc.available;
      doc.available = next; // optimistic
      state.busy.add(id);
      updateCard(doc);
      renderSummary();
      input.closest('.doc-card')?.setAttribute('aria-busy', 'true');
      // a refresh may replace state.doctors while the request is in flight: always write to the live object
      const live = () => state.doctors?.find((d) => d.id === id) || doc;
      try {
        const saved = await api.doctors.setAvailability(id, next);
        Object.assign(live(), saved || {});
        toast.success(next ? `${doc.name} is now available for patients.` : `${doc.name} is marked off duty.`, {
          title: next ? 'Doctor available' : 'Doctor off duty',
        });
        emit('data:changed', { source: SOURCE });
      } catch (err) {
        live().available = prev; // rollback
        toast.error(err.message, { title: 'Availability not changed' });
      } finally {
        state.busy.delete(id);
        if (ctx.isActive()) {
          updateCard(live());
          renderSummary();
          $grid.querySelector(`.doc-card[data-id="${id}"]`)?.removeAttribute('aria-busy');
        }
      }
    }

    function openAddDoctor() {
      const preset = state.dept || '';
      const m = openModal({
        title: 'Add doctor',
        description: 'New doctors start as available and can take patients straight away.',
        size: 'md',
        body: html`<form class="stack doc-form" novalidate>
            <div class="field" data-field="name">
              <label class="label" for="doc-name">Full name <span class="req" aria-hidden="true">*</span></label>
              <div class="input-group">
                <span class="input-addon">Dr.</span>
                <input class="input" id="doc-name" name="name" maxlength="100" autocomplete="off" placeholder="Meera Kulkarni" aria-required="true">
              </div>
              <p class="error-text" data-error></p>
            </div>
            <div class="field" data-field="department">
              <label class="label" for="doc-dept">Department <span class="req" aria-hidden="true">*</span></label>
              <select class="select" id="doc-dept" name="department" aria-required="true">
                <option value="" ${preset ? '' : 'selected'} disabled>Choose a department</option>
                ${DEPARTMENTS.map((d) => html`<option value="${d.name}" ${preset === d.name ? 'selected' : ''}>${d.name}</option>`)}
              </select>
              <p class="error-text" data-error></p>
            </div>
            <div class="field" data-field="qualification">
              <label class="label" for="doc-qual">Qualification <span class="req" aria-hidden="true">*</span></label>
              <input class="input" id="doc-qual" name="qualification" maxlength="100" autocomplete="off" placeholder="MBBS, MD (Medicine)" aria-required="true">
              <p class="hint">Degrees and specialisation, as printed on the prescription pad.</p>
              <p class="error-text" data-error></p>
            </div>
          </form>`,
        actions: [
          { label: 'Cancel', variant: 'ghost' },
          {
            label: 'Add doctor',
            variant: 'primary',
            icon: 'plus',
            type: 'submit',
            onClick: async ({ body }) => {
              const form = body.querySelector('form');
              const data = Object.fromEntries(new FormData(form));
              const bare = stripTitle(data.name);
              const errors = {};
              if (bare.length < 2) errors.name = 'Enter the doctor’s name (at least 2 letters).';
              else if (bare.length > 96) errors.name = 'Keep the name under 96 characters.';
              if (!data.department) errors.department = 'Choose a department.';
              const qual = String(data.qualification || '').trim();
              if (qual.length < 2) errors.qualification = 'Enter a qualification, for example MBBS, MD.';
              else if (qual.length > 100) errors.qualification = 'Keep the qualification under 100 characters.';

              body.querySelectorAll('[data-field]').forEach((f) => {
                const msg = errors[f.dataset.field] || '';
                f.classList.toggle('has-error', !!msg);
                f.querySelector('[data-error]').textContent = msg;
                f.querySelector('input, select')?.setAttribute('aria-invalid', msg ? 'true' : 'false');
              });
              const firstBad = Object.keys(errors)[0];
              if (firstBad) {
                body.querySelector(`[name="${firstBad}"]`)?.focus();
                return false;
              }

              const doc = await api.doctors.create({ name: `Dr. ${bare}`, department: data.department, qualification: qual });
              toast.success(`${doc.name} joins ${doc.department}.`, { title: 'Doctor added' });
              if (state.dept && state.dept !== doc.department) state.dept = '';
              if (state.search && !`${doc.name} ${doc.qualification}`.toLowerCase().includes(state.search.trim().toLowerCase())) {
                state.search = '';
                $search.value = '';
              }
              state.newId = doc.id;
              emit('data:changed', { source: SOURCE });
              await load();
              return true;
            },
          },
        ],
      });
      // re-validate a field as soon as the user fixes it
      m.body.addEventListener('input', (e) => {
        const f = e.target.closest('[data-field]');
        if (f?.classList.contains('has-error')) {
          f.classList.remove('has-error');
          f.querySelector('[data-error]').textContent = '';
          e.target.setAttribute('aria-invalid', 'false');
        }
      });
    }

    function setDept(dept) {
      if (dept === state.dept) return;
      state.dept = dept;
      ctx.setQuery({ department: dept || null });
      renderAll({ animate: 'filter' });
    }

    /* ----------------------------------------------------------- events */
    $filters.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-dept]');
      if (btn) setDept(btn.dataset.dept);
    });

    const onSearch = debounce(() => {
      if (state.search === $search.value) return;
      state.search = $search.value;
      renderSummary();
      renderGrid({ animate: 'filter' });
    }, 150);
    $search.addEventListener('input', onSearch);

    el.querySelector('[data-add]')?.addEventListener('click', openAddDoctor);

    $grid.addEventListener('change', (e) => {
      const input = e.target.closest('[data-toggle]');
      if (input) toggle(input);
    });
    $grid.addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'add' && can('doctors.create')) openAddDoctor();
      if (action === 'clear') {
        state.search = '';
        $search.value = '';
        setDept('');
        $search.focus();
      }
    });

    const off = on('data:changed', (payload) => {
      if (payload?.source === SOURCE) return; // our own writes are already reflected
      load();
    });

    renderFilters();
    await load();

    return () => {
      off();
      onSearch.cancel();
    };
  },
};
