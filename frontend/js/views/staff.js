/**
 * Staff & settings — #/staff (admin only).
 * Pending sign-up requests (approve / reject) · staff table with filters · add staff member
 * (temporary password, changed at first sign-in) · edit role / department / status · reset
 * password · hospital settings (name, allow sign-up) · database backup download.
 *
 * Motion: lists stagger in on first render only; a 30 s poll (and other admins' changes) update
 * rows in place and pulse what changed.
 */
import { html, relativeTime, formatDate, formatTime, plural, debounce } from '../core/utils.js';
import { api } from '../core/api.js';
import { createPoller } from '../core/poller.js';
import { on, emit } from '../core/store.js';
import { DEPARTMENTS } from '../core/departments.js';
import { getConfig, getUser, setConfig, ROLE_LABEL } from '../core/session.js';
import { stagger, flashChange } from '../core/motion.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import { openModal, confirmDialog } from '../components/modal.js';
import { deptChip, emptyState, errorState, skeleton, switchControl } from '../components/ui.js';
import { openChangePasswordModal, roleBadge, userAvatar } from '../components/account.js';
import {
  fullNameProblem, generatePassword, passwordProblem, setFieldErrors, clearOnInput, usernameProblem, setBusy,
} from '../components/auth-fields.js';

const SOURCE = 'staff';
const ROLE_OPTIONS = ['admin', 'reception', 'doctor'];
const STATUS_LABEL = { active: 'Active', pending: 'Pending', disabled: 'Disabled' };
const STATUS_TONE = { active: 'done', pending: 'called', disabled: 'neutral' };

function statusBadge(status) {
  return html`<span class="badge badge-${STATUS_TONE[status] || 'neutral'}" data-status-badge><span class="badge-dot" aria-hidden="true"></span>${STATUS_LABEL[status] || status}</span>`;
}

function lastLogin(u) {
  if (!u.last_login_at) return html`<span class="text-3">Never</span>`;
  return html`<time datetime="${u.last_login_at}" title="${formatDate(u.last_login_at)}, ${formatTime(u.last_login_at)}">${relativeTime(u.last_login_at)}</time>`;
}

const sig = (u) => [u.full_name, u.role, u.department, u.status, u.must_change_password].join('|');

function noticeBox(tone, message) {
  return html`<div class="notice notice-${tone}" role="${tone === 'danger' ? 'alert' : 'status'}">${icon(tone === 'danger' ? 'alert-circle' : 'info', { size: 16 })}<p>${message}</p></div>`;
}

/* -------------------------------------------------------------- markup */

function requestCard(u) {
  return html`<li class="staff-request" data-id="${u.id}">
      ${userAvatar(u, 40)}
      <div class="staff-request-text">
        <p class="staff-request-name">${u.full_name}</p>
        <p class="staff-request-meta">
          <span class="mono">@${u.username}</span>
          ${roleBadge(u.role)}
          ${u.department ? deptChip(u.department, { size: 'sm' }) : ''}
          <span class="text-3">· requested ${relativeTime(u.created_at)}</span>
        </p>
      </div>
      <div class="staff-request-actions">
        <button type="button" class="btn btn-danger-ghost btn-sm" data-act="reject" data-id="${u.id}">${icon('user-x', { size: 15 })}<span>Reject</span></button>
        <button type="button" class="btn btn-success btn-sm" data-act="approve" data-id="${u.id}">${icon('user-check', { size: 15 })}<span>Approve</span></button>
      </div>
    </li>`;
}

function userRow(u, me) {
  const self = u.id === me?.id;
  return html`<tr class="staff-row${u.status === 'disabled' ? ' is-disabled' : ''}" data-id="${u.id}">
      <td data-label="Name">
        <div class="staff-person">
          ${userAvatar(u, 34)}
          <div class="staff-person-text">
            <p class="staff-person-name">${u.full_name}${self ? html` <span class="badge badge-primary badge-sm">You</span>` : ''}</p>
            <p class="staff-person-user mono">@${u.username}</p>
          </div>
        </div>
      </td>
      <td data-label="Role">${roleBadge(u.role)}</td>
      <td data-label="Department">${u.department ? deptChip(u.department, { size: 'sm' }) : html`<span class="text-3">—</span>`}</td>
      <td data-label="Status">
        <span class="staff-status">${statusBadge(u.status)}${u.must_change_password && u.status === 'active'
          ? html`<span class="staff-temp" title="Will choose a new password at next sign-in">${icon('key', { size: 12 })}Temp password</span>`
          : ''}</span>
      </td>
      <td data-label="Last sign-in" class="staff-last">${lastLogin(u)}</td>
      <td class="cell-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-act="edit" data-id="${u.id}" aria-label="Edit ${u.full_name}">${icon('pencil', { size: 15 })}<span class="staff-act-label">Edit</span></button>
        <button type="button" class="btn btn-ghost btn-sm btn-icon" data-act="reset" data-id="${u.id}" aria-label="${self ? 'Change your password' : `Reset password for ${u.full_name}`}" title="${self ? 'Change your password' : 'Reset password'}">${icon('key', { size: 15 })}</button>
      </td>
    </tr>`;
}

function roleSelect(id, value, { disabled = false } = {}) {
  return html`<select class="select" id="${id}" name="role" ${disabled ? 'disabled' : ''}>
      ${ROLE_OPTIONS.map((r) => html`<option value="${r}" ${r === value ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`)}
    </select>`;
}

function deptSelect(id, value) {
  return html`<select class="select" id="${id}" name="department" aria-describedby="${id}-err">
      <option value="" ${value ? '' : 'selected'} disabled>Choose a department</option>
      ${DEPARTMENTS.map((d) => html`<option value="${d.name}" ${d.name === value ? 'selected' : ''}>${d.name}</option>`)}
    </select>`;
}

function tempPasswordField(id, value) {
  return html`<div class="field" data-field="password">
      <label class="label" for="${id}">Temporary password</label>
      <div class="staff-temp-row">
        <input class="input mono" id="${id}" name="password" type="text" value="${value}" autocomplete="off"
               spellcheck="false" autocapitalize="none" maxlength="128" aria-describedby="${id}-hint ${id}-err">
        <button type="button" class="btn btn-secondary btn-icon" data-generate aria-label="Generate a new password" title="Generate">${icon('refresh', { size: 16 })}</button>
      </div>
      <p class="hint" id="${id}-hint">Hand it over in person. They must choose their own password when they first sign in.</p>
      <p class="error-text" id="${id}-err" data-error></p>
    </div>`;
}

function bindDeptToggle(form) {
  const sync = () => {
    const role = form.querySelector('[name="role"]')?.value;
    const field = form.querySelector('[data-field="department"]');
    if (field) field.hidden = role !== 'doctor';
  };
  form.addEventListener('change', (e) => {
    if (e.target.name === 'role') sync();
  });
  sync();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied to the clipboard.');
  } catch {
    toast.info('Select the password and copy it manually.');
  }
}

/** After create / reset: show the temporary password once, with copy. */
function openHandover(user, password, { created }) {
  openModal({
    title: created ? 'Staff member added' : 'Password reset',
    size: 'sm',
    body: html`<div class="stack staff-handover">
        <p class="text-2">${created ? html`<strong>${user.full_name}</strong> can sign in as <span class="mono">@${user.username}</span> with this temporary password:` : html`Give <strong>${user.full_name}</strong> this temporary password. Their other sessions have been signed out.`}</p>
        <div class="staff-handover-pw">
          <code class="mono" data-pw>${password}</code>
          <button type="button" class="btn btn-secondary btn-sm" data-copy>${icon('copy', { size: 15 })}<span>Copy</span></button>
        </div>
        <p class="hint">${icon('shield-check', { size: 13 })} They’ll be asked to choose their own password as soon as they sign in. This password isn’t shown again.</p>
      </div>`,
    actions: [{ label: 'Done', variant: 'primary', autofocus: true }],
  }).body.querySelector('[data-copy]').addEventListener('click', () => copyText(password));
}

/* ---------------------------------------------------------------- view */

export default {
  id: 'staff',
  title: 'Staff & settings',
  subtitle: 'Accounts, sign-up requests and hospital settings',

  async mount(el, ctx) {
    const state = {
      users: null,
      search: '',
      role: '',
      status: '',
      sigs: new Map(),
      pendingIds: new Set(),
    };
    const cfg = getConfig() || {};

    el.innerHTML = html`<div class="view-stack staff">
        <section class="card staff-requests" data-requests hidden aria-labelledby="staff-req-title"></section>
        <div class="page-grid staff-grid">
          <section class="card is-flush staff-people" aria-labelledby="staff-people-title">
            <header class="staff-people-head">
              <div>
                <h2 class="section-title" id="staff-people-title">${icon('users', { size: 18 })}Staff</h2>
                <p class="section-sub" data-summary>Everyone who can sign in to MediFlow</p>
              </div>
              <button type="button" class="btn btn-primary" data-act="add">${icon('user-plus', { size: 16 })}<span>Add staff member</span></button>
            </header>
            <div class="staff-toolbar">
              <div class="input-group staff-search">
                <span class="input-icon">${icon('search', { size: 16 })}</span>
                <input class="input input-sm" type="search" placeholder="Search name or username" aria-label="Search staff" data-search autocomplete="off">
              </div>
              <div class="staff-filters" role="group" aria-label="Filter by role" data-role-filters></div>
              <label class="sr-only" for="staff-status">Status</label>
              <select class="select select-sm staff-status-filter" id="staff-status" data-status-filter>
                <option value="">Any status</option>
                <option value="active">Active</option>
                <option value="disabled">Disabled</option>
              </select>
            </div>
            <div data-table>${html`<div class="staff-pad">${skeleton(6, { avatar: true })}</div>`}</div>
          </section>

          <aside class="stack staff-side is-sticky">
            <section class="card staff-settings" aria-labelledby="staff-settings-title">
              <h2 class="section-title" id="staff-settings-title">${icon('settings', { size: 18 })}Hospital settings</h2>
              <form class="stack staff-settings-form" novalidate data-settings-form>
                <div class="field" data-field="hospital_name">
                  <label class="label" for="set-hospital">Hospital name</label>
                  <div class="staff-name-row">
                    <input class="input" id="set-hospital" name="hospital_name" maxlength="120" value="${cfg.hospital_name || ''}" autocomplete="organization" aria-describedby="set-hospital-hint set-hospital-err">
                    <button type="submit" class="btn btn-secondary" data-save-name disabled>Save</button>
                  </div>
                  <p class="hint" id="set-hospital-hint">On tokens, receipts, the display board and the sign-in screen.</p>
                  <p class="error-text" id="set-hospital-err" data-error></p>
                </div>
              </form>
              <div class="staff-setting-row">
                ${switchControl({ id: 'set-signup', name: 'allow_signup', checked: cfg.allow_signup !== false, label: 'Allow staff sign-up', hint: 'Shows “Create staff account” on the sign-in screen. Every request still needs your approval.' })}
              </div>
              <div class="staff-backup">
                <span class="staff-backup-icon" aria-hidden="true">${icon('database', { size: 18 })}</span>
                <div class="staff-backup-text">
                  <p class="staff-backup-title">Database backup</p>
                  <p class="hint">A consistent snapshot of everything: patients, payments, appointments and staff. It contains patient data, so store it somewhere safe.</p>
                  <a class="btn btn-secondary btn-sm" href="${api.admin.backupUrl()}" download data-backup>${icon('download', { size: 15 })}<span>Download database backup</span></a>
                </div>
              </div>
            </section>
          </aside>
        </div>
      </div>`;

    const $requests = el.querySelector('[data-requests]');
    const $table = el.querySelector('[data-table]');
    const $summary = el.querySelector('[data-summary]');
    const $roleFilters = el.querySelector('[data-role-filters]');
    const $search = el.querySelector('[data-search]');
    const $statusFilter = el.querySelector('[data-status-filter]');

    const byId = (id) => state.users?.find((u) => u.id === Number(id));
    const staff = () => (state.users || []).filter((u) => u.status !== 'pending');
    const pending = () => (state.users || []).filter((u) => u.status === 'pending');

    function matches(u) {
      if (state.role && u.role !== state.role) return false;
      if (state.status && u.status !== state.status) return false;
      const q = state.search.trim().toLowerCase();
      return !q || u.full_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q);
    }

    /* ----------------------------------------------------- rendering */

    function renderRequests({ animate = false } = {}) {
      const list = pending();
      $requests.hidden = !list.length;
      if (!list.length) {
        $requests.innerHTML = '';
        return;
      }
      $requests.innerHTML = html`<header class="staff-requests-head">
          <span class="staff-requests-icon" aria-hidden="true">${icon('user-plus', { size: 18 })}</span>
          <div>
            <h2 class="section-title" id="staff-req-title">Sign-up requests <span class="staff-req-count num" data-req-count>${list.length}</span></h2>
            <p class="section-sub">${plural(list.length, 'person', 'people')} asked for an account. Approve only people you recognise.</p>
          </div>
        </header>
        <ul class="staff-request-list">${list.map(requestCard)}</ul>`;
      if (animate) stagger($requests.querySelector('.staff-request-list'), ':scope > li', { step: 40 });
    }

    function renderFilters() {
      const all = staff();
      const count = (r) => all.filter((u) => u.role === r).length;
      $roleFilters.innerHTML = html`
        <button type="button" class="chip chip-filter" data-role="" aria-pressed="${String(!state.role)}">All<span class="chip-count">${all.length}</span></button>
        ${ROLE_OPTIONS.map((r) => html`<button type="button" class="chip chip-filter" data-role="${r}" aria-pressed="${String(state.role === r)}">${ROLE_LABEL[r]}<span class="chip-count">${count(r)}</span></button>`)}`;
      const active = all.filter((u) => u.status === 'active').length;
      $summary.textContent = `${plural(active, 'active account')}${all.length > active ? ` · ${all.length - active} disabled` : ''}`;
    }

    function renderTable({ animate = false } = {}) {
      const me = getUser();
      const rows = staff().filter(matches);
      if (!rows.length) {
        const filtered = state.search || state.role || state.status;
        $table.innerHTML = html`<div class="staff-pad">${emptyState({
          icon: filtered ? 'search' : 'users',
          title: filtered ? 'No staff match these filters' : 'No staff yet',
          text: filtered ? 'Try another name, role or status.' : 'Add reception staff and doctors so they can sign in.',
          action: filtered ? { label: 'Clear filters', icon: 'x', variant: 'secondary', action: 'clear' } : { label: 'Add staff member', icon: 'user-plus', action: 'add' },
          compact: true,
        })}</div>`;
        return;
      }
      $table.innerHTML = html`<div class="table-wrap is-flush">
          <table class="table staff-table">
            <caption class="sr-only">Staff accounts</caption>
            <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Department</th><th scope="col">Status</th><th scope="col">Last sign-in</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
            <tbody>${rows.map((u) => userRow(u, me))}</tbody>
          </table>
        </div>`;
      if (animate) stagger($table.querySelector('tbody'), ':scope > tr', { step: 30 });
    }

    /** Pulse rows / the request count that changed since the last load (live updates only). */
    function flashChanges(prevSigs, prevPending) {
      (state.users || []).forEach((u) => {
        const before = prevSigs.get(u.id);
        if (before === undefined || before === sig(u)) return;
        const row = $table.querySelector(`.staff-row[data-id="${u.id}"]`);
        const badge = row?.querySelector('[data-status-badge]');
        if (badge) {
          badge.classList.add('motion-ring');
          flashChange(badge);
        }
      });
      const fresh = pending().some((u) => !prevPending.has(u.id));
      if (fresh) flashChange($requests.querySelector('[data-req-count]'));
    }

    function renderAll({ animate = false } = {}) {
      renderRequests({ animate });
      renderFilters();
      renderTable({ animate });
    }

    function remember() {
      state.sigs = new Map((state.users || []).map((u) => [u.id, sig(u)]));
      state.pendingIds = new Set(pending().map((u) => u.id));
    }

    function publishPending() {
      emit('users:changed', { source: SOURCE, pending: pending().length });
    }

    async function load() {
      try {
        const list = await api.users.list();
        if (!ctx.isActive()) return;
        const first = !state.users;
        const prevSigs = state.sigs;
        const prevPending = state.pendingIds;
        const nextSig = JSON.stringify((list || []).map((u) => [u.id, sig(u), u.last_login_at]));
        const sameAsBefore = !first && nextSig === state.lastSig;
        state.lastSig = nextSig;
        state.users = Array.isArray(list) ? list : [];
        if (!sameAsBefore) {
          renderAll({ animate: first });
          if (!first) flashChanges(prevSigs, prevPending);
        }
        remember();
        publishPending();
      } catch (err) {
        if (!ctx.isActive() || err.status === 401) return;
        if (state.users) {
          toast.error(err.message, { title: 'Couldn’t refresh staff' });
          return;
        }
        $table.innerHTML = html`<div class="staff-pad">${errorState({ title: 'Couldn’t load staff', message: err.message })}</div>`;
        $table.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
          $table.innerHTML = html`<div class="staff-pad">${skeleton(6, { avatar: true })}</div>`;
          load();
        });
      }
    }

    /** Apply a saved user locally and re-render without waiting for the poll. */
    function applyUser(saved) {
      if (!saved || !state.users) return;
      const i = state.users.findIndex((u) => u.id === saved.id);
      if (i >= 0) state.users[i] = saved;
      else state.users.push(saved);
      // same order as the server: pending first, then by name
      state.users.sort((a, b) => (b.status === 'pending') - (a.status === 'pending') || a.full_name.localeCompare(b.full_name));
      state.lastSig = null;
      renderAll();
      remember();
      publishPending();
    }

    /* ------------------------------------------------------- actions */

    async function approve(u, btn) {
      setBusy(btn, true);
      try {
        const saved = await api.users.update(u.id, { status: 'active' });
        toast.success(`${u.full_name} can sign in now${u.role === 'doctor' && u.department ? ` and will see the ${u.department} queue` : ''}.`, { title: 'Request approved' });
        applyUser(saved);
      } catch (err) {
        setBusy(btn, false);
        toast.error(err.message, { title: 'Not approved' });
      }
    }

    async function reject(u, btn) {
      const ok = await confirmDialog({
        title: `Reject ${u.full_name}’s request?`,
        message: 'They won’t be able to sign in. The account is kept as disabled, so you can enable it later from the staff list.',
        confirmLabel: 'Reject request',
        tone: 'danger',
      });
      if (!ok || !ctx.isActive()) return;
      setBusy(btn, true);
      try {
        const saved = await api.users.update(u.id, { status: 'disabled' });
        toast.info(`${u.full_name}’s request was rejected.`, { title: 'Request rejected' });
        applyUser(saved);
      } catch (err) {
        setBusy(btn, false);
        toast.error(err.message, { title: 'Not rejected' });
      }
    }

    function openAdd() {
      const m = openModal({
        title: 'Add staff member',
        description: 'They sign in with a temporary password and choose their own straight away.',
        size: 'md',
        body: html`<form class="form-grid staff-form" novalidate>
            <div data-notice class="span-2"></div>
            <div class="field span-2" data-field="full_name">
              <label class="label" for="add-name">Full name</label>
              <input class="input" id="add-name" name="full_name" maxlength="100" autocomplete="off" placeholder="e.g. Asha Patil" aria-describedby="add-name-err">
              <p class="error-text" id="add-name-err" data-error></p>
            </div>
            <div class="field" data-field="username">
              <label class="label" for="add-username">Username</label>
              <input class="input mono" id="add-username" name="username" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="asha" aria-describedby="add-username-err">
              <p class="error-text" id="add-username-err" data-error></p>
            </div>
            <div class="field" data-field="role">
              <label class="label" for="add-role">Role</label>
              ${roleSelect('add-role', 'reception')}
              <p class="error-text" data-error></p>
            </div>
            <div class="field span-2" data-field="department" hidden>
              <label class="label" for="add-dept">Department</label>
              ${deptSelect('add-dept', '')}
              <p class="error-text" id="add-dept-err" data-error></p>
            </div>
            <div class="span-2">${tempPasswordField('add-password', generatePassword())}</div>
          </form>`,
        actions: [
          { label: 'Cancel', variant: 'ghost' },
          {
            label: 'Add staff member', variant: 'primary', icon: 'user-plus', type: 'submit',
            onClick: async ({ body }) => {
              const form = body.querySelector('form');
              const d = Object.fromEntries(new FormData(form));
              const payload = {
                full_name: String(d.full_name || '').trim().replace(/\s+/g, ' '),
                username: String(d.username || '').trim().toLowerCase(),
                password: String(d.password || '').trim(),
                role: d.role,
                department: d.role === 'doctor' ? d.department || null : null,
              };
              const bad = setFieldErrors(form, {
                full_name: fullNameProblem(payload.full_name),
                username: usernameProblem(payload.username),
                password: passwordProblem(payload.password),
                department: payload.role === 'doctor' && !payload.department ? 'Doctors need a department.' : '',
              });
              if (bad) return false;
              try {
                const saved = await api.users.create(payload);
                applyUser(saved);
                setTimeout(() => openHandover(saved, payload.password, { created: true }), 180);
                return true;
              } catch (err) {
                if (err.status === 409) setFieldErrors(form, { username: err.message });
                else if (err.status === 400 && /department/i.test(err.message)) setFieldErrors(form, { department: err.message });
                else form.querySelector('[data-notice]').innerHTML = noticeBox('danger', err.message);
                return false;
              }
            },
          },
        ],
      });
      const form = m.body.querySelector('form');
      bindDeptToggle(form);
      clearOnInput(form);
      form.querySelector('[data-generate]').addEventListener('click', () => {
        form.querySelector('[name="password"]').value = generatePassword();
      });
    }

    function openEdit(u) {
      const me = getUser();
      const self = u.id === me?.id;
      const statusOpts = u.status === 'pending' ? ['pending', 'active', 'disabled'] : ['active', 'disabled'];
      const m = openModal({
        title: `Edit ${u.full_name}`,
        description: html`<span class="mono">@${u.username}</span> · usernames can’t be changed.`,
        size: 'md',
        body: html`<form class="form-grid staff-form" novalidate>
            <div data-notice class="span-2"></div>
            ${self ? html`<div class="span-2">${noticeBox('info', 'This is your own account. You can’t change your own role or status, so the hospital never ends up without an admin. Ask another admin if needed.')}</div>` : ''}
            <div class="field span-2" data-field="full_name">
              <label class="label" for="edit-name">Full name</label>
              <input class="input" id="edit-name" name="full_name" maxlength="100" value="${u.full_name}" autocomplete="off" aria-describedby="edit-name-err">
              <p class="error-text" id="edit-name-err" data-error></p>
            </div>
            <div class="field" data-field="role">
              <label class="label" for="edit-role">Role</label>
              ${roleSelect('edit-role', u.role, { disabled: self })}
              <p class="error-text" data-error></p>
            </div>
            <div class="field" data-field="status">
              <label class="label" for="edit-status">Status</label>
              <select class="select" id="edit-status" name="status" ${self ? 'disabled' : ''}>
                ${statusOpts.map((s) => html`<option value="${s}" ${s === u.status ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`)}
              </select>
              <p class="hint">Disabling signs them out everywhere at once.</p>
              <p class="error-text" data-error></p>
            </div>
            <div class="field span-2" data-field="department" hidden>
              <label class="label" for="edit-dept">Department</label>
              ${deptSelect('edit-dept', u.department || '')}
              <p class="error-text" id="edit-dept-err" data-error></p>
            </div>
          </form>`,
        actions: [
          { label: 'Cancel', variant: 'ghost' },
          {
            label: 'Save changes', variant: 'primary', icon: 'check', type: 'submit',
            onClick: async ({ body }) => {
              const form = body.querySelector('form');
              const d = Object.fromEntries(new FormData(form));
              const role = self ? u.role : d.role;
              const changes = {};
              const name = String(d.full_name || '').trim().replace(/\s+/g, ' ');
              if (name !== u.full_name) changes.full_name = name;
              if (!self && d.role !== u.role) changes.role = d.role;
              if (!self && d.status && d.status !== u.status) changes.status = d.status;
              const dept = role === 'doctor' ? d.department || null : null;
              if (dept !== (u.department || null)) changes.department = dept;
              const bad = setFieldErrors(form, {
                full_name: fullNameProblem(name),
                department: role === 'doctor' && !dept ? 'Doctors need a department.' : '',
              });
              if (bad) return false;
              if (!Object.keys(changes).length) return true;
              if (changes.status === 'disabled') {
                const ok = await confirmDialog({
                  title: `Disable ${u.full_name}?`,
                  message: 'They are signed out on every device and can’t sign in until an admin enables the account again.',
                  confirmLabel: 'Disable account',
                  tone: 'danger',
                });
                if (!ok) return false;
              }
              try {
                const saved = await api.users.update(u.id, changes);
                toast.success(`${saved.full_name}’s account was updated.`, { title: 'Changes saved' });
                applyUser(saved);
                return true;
              } catch (err) {
                // Contract guards ("You cannot remove your own admin access", last admin) land here.
                form.querySelector('[data-notice]').innerHTML = noticeBox('danger', err.message);
                return false;
              }
            },
          },
        ],
      });
      const form = m.body.querySelector('form');
      bindDeptToggle(form);
      clearOnInput(form);
    }

    function openReset(u) {
      const m = openModal({
        title: `Reset password for ${u.full_name}`,
        description: 'Their current sessions end immediately. They choose a new password at next sign-in.',
        size: 'sm',
        body: html`<form class="stack staff-form" novalidate>
            <div data-notice></div>
            ${tempPasswordField('reset-password', generatePassword())}
          </form>`,
        actions: [
          { label: 'Cancel', variant: 'ghost' },
          {
            label: 'Reset password', variant: 'danger', icon: 'key', type: 'submit',
            onClick: async ({ body }) => {
              const form = body.querySelector('form');
              const password = String(form.querySelector('[name="password"]').value || '').trim();
              if (setFieldErrors(form, { password: passwordProblem(password) })) return false;
              try {
                const saved = await api.users.update(u.id, { password });
                applyUser(saved);
                setTimeout(() => openHandover(saved, password, { created: false }), 180);
                return true;
              } catch (err) {
                form.querySelector('[data-notice]').innerHTML = noticeBox('danger', err.message);
                return false;
              }
            },
          },
        ],
      });
      const form = m.body.querySelector('form');
      clearOnInput(form);
      form.querySelector('[data-generate]').addEventListener('click', () => {
        form.querySelector('[name="password"]').value = generatePassword();
      });
    }

    /* ------------------------------------------------------ settings */

    const $settingsForm = el.querySelector('[data-settings-form]');
    const $name = $settingsForm.querySelector('[name="hospital_name"]');
    const $saveName = $settingsForm.querySelector('[data-save-name]');
    const $signup = el.querySelector('#set-signup');

    $name.addEventListener('input', () => {
      $saveName.disabled = $name.value.trim() === (getConfig()?.hospital_name || '') || !$name.value.trim();
      setFieldErrors($settingsForm, { hospital_name: '' }, { focus: false });
    });

    $settingsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $name.value.trim().replace(/\s+/g, ' ');
      if (name.length < 2) {
        setFieldErrors($settingsForm, { hospital_name: 'Enter the hospital’s name.' });
        return;
      }
      setBusy($saveName, true);
      try {
        const next = await api.admin.saveSettings({ hospital_name: name });
        setConfig(next);
        $name.value = next.hospital_name;
        toast.success(`Tokens, receipts and the display board now say “${next.hospital_name}”.`, { title: 'Hospital name saved' });
        setBusy($saveName, false);
        $saveName.disabled = true;
      } catch (err) {
        setBusy($saveName, false);
        setFieldErrors($settingsForm, { hospital_name: err.message });
      }
    });

    $signup.addEventListener('change', async () => {
      const want = $signup.checked;
      $signup.disabled = true;
      try {
        const next = await api.admin.saveSettings({ allow_signup: want });
        setConfig(next);
        toast.success(want ? 'Staff can request an account from the sign-in screen.' : 'Only admins can create accounts now.', { title: want ? 'Sign-up turned on' : 'Sign-up turned off' });
      } catch (err) {
        $signup.checked = !want;
        toast.error(err.message, { title: 'Setting not changed' });
      } finally {
        $signup.disabled = false;
      }
    });

    // Check the session first: a plain link after expiry would save the 401 body as the "backup".
    el.querySelector('[data-backup]').addEventListener('click', async (e) => {
      const link = e.currentTarget;
      if (link.dataset.checked) {
        delete link.dataset.checked;
        return; // second, programmatic click: let the browser download
      }
      e.preventDefault();
      try {
        await api.users.list({ status: 'pending' }); // admin-only: 401 → session-expired handler, 403 → toast
      } catch (err) {
        if (err.status !== 401) toast.error(err.message, { title: 'Backup not started' });
        return;
      }
      link.dataset.checked = '1';
      link.click();
      toast.info('Your browser is downloading the backup file.', { title: 'Backup started' });
    });

    /* -------------------------------------------------------- events */

    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act], [data-action]');
      if (!btn) return;
      const act = btn.dataset.act || btn.dataset.action;
      const u = byId(btn.dataset.id);
      if (act === 'add') openAdd();
      else if (act === 'approve' && u) approve(u, btn);
      else if (act === 'reject' && u) reject(u, btn);
      else if (act === 'edit' && u) openEdit(u);
      // Your own password: the normal change-password flow (a reset would sign you out).
      else if (act === 'reset' && u) (u.id === getUser()?.id ? openChangePasswordModal() : openReset(u));
      else if (act === 'clear') {
        state.search = '';
        state.role = '';
        state.status = '';
        $search.value = '';
        $statusFilter.value = '';
        renderFilters();
        renderTable();
      }
    });

    $roleFilters.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-role]');
      if (!chip || chip.dataset.role === state.role) return;
      state.role = chip.dataset.role;
      renderFilters();
      renderTable();
    });

    $statusFilter.addEventListener('change', () => {
      state.status = $statusFilter.value;
      renderTable();
    });

    const onSearch = debounce(() => {
      state.search = $search.value;
      renderTable();
    }, 150);
    $search.addEventListener('input', onSearch);

    const poller = createPoller(load, 30000);
    poller.start();
    const off = on('users:changed', (p) => {
      if (p?.source !== SOURCE && typeof p?.pending !== 'number') poller.refresh();
    });

    return () => {
      poller.stop();
      off();
      onSearch.cancel();
    };
  },
};
