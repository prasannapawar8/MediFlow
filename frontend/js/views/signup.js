/**
 * Create staff account — #/signup (public; only when the admin allows sign-up).
 * Full name, username, password (strength meter + rules), role (reception / doctor) and the
 * department for doctors. The account is created `pending`: the success state explains that
 * an administrator approves it in Staff & settings.
 */
import { html } from '../core/utils.js';
import { api } from '../core/api.js';
import { getConfig, ROLE_LABEL } from '../core/session.js';
import { DEPARTMENTS } from '../core/departments.js';
import { stagger, withViewTransition } from '../core/motion.js';
import { icon } from '../components/icons.js';
import { segmented } from '../components/ui.js';
import {
  bindPasswordFields, clearOnInput, fullNameProblem, passwordField, passwordProblem, setBusy,
  setFieldErrors, usernameProblem,
} from '../components/auth-fields.js';
import { authLayout, mountAuthChrome, noticeHtml } from './auth/shell.js';

function formHtml() {
  return html`<form class="auth-form" novalidate data-form>
      <div data-notice aria-live="assertive"></div>
      <div class="field" data-field="full_name">
        <label class="label" for="su-name">Full name</label>
        <input class="input" id="su-name" name="full_name" type="text" autocomplete="name" maxlength="100"
               placeholder="e.g. Asha Patil" aria-required="true" aria-describedby="su-name-err" autofocus>
        <p class="error-text" id="su-name-err" data-error></p>
      </div>
      <div class="field" data-field="username">
        <label class="label" for="su-username">Username</label>
        <div class="input-group">
          <span class="input-icon">${icon('user', { size: 16 })}</span>
          <input class="input mono" id="su-username" name="username" type="text" autocomplete="username"
                 autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="32" placeholder="asha"
                 aria-required="true" aria-describedby="su-username-hint su-username-err">
        </div>
        <p class="hint" id="su-username-hint">Lowercase letters and numbers (dots, dashes and underscores allowed). You’ll sign in with this.</p>
        <p class="error-text" id="su-username-err" data-error></p>
      </div>
      ${passwordField({ id: 'su-password', name: 'password', label: 'Password', autocomplete: 'new-password', meter: true, rules: true })}
      <fieldset class="auth-fieldset field" data-field="role">
        <legend class="label">I work at</legend>
        ${segmented('role', [
          { value: 'reception', label: 'Reception', icon: 'users' },
          { value: 'doctor', label: 'Doctor', icon: 'stethoscope' },
        ], 'reception', { label: 'Role' })}
        <p class="error-text" data-error></p>
      </fieldset>
      <div class="field auth-dept" data-field="department" data-dept-field hidden>
        <label class="label" for="su-dept">Department</label>
        <select class="select" id="su-dept" name="department" aria-describedby="su-dept-hint su-dept-err">
          <option value="" selected disabled>Choose your department</option>
          ${DEPARTMENTS.map((d) => html`<option value="${d.name}">${d.name}</option>`)}
        </select>
        <p class="hint" id="su-dept-hint">Your department’s queue opens when you sign in.</p>
        <p class="error-text" id="su-dept-err" data-error></p>
      </div>
      <button type="submit" class="btn btn-primary btn-lg btn-block auth-submit" data-submit>
        <span>Request account</span>${icon('arrow-right', { size: 18 })}
      </button>
    </form>
    <p class="auth-alt">Already have an account? <a href="#/login">Sign in</a></p>`;
}

function successHtml(user) {
  return html`<div class="auth-success" role="status">
      <span class="auth-success-icon is-wait" aria-hidden="true">${icon('hourglass', { size: 28 })}</span>
      <h2 class="auth-title" tabindex="-1" data-focus>Request sent</h2>
      <p class="auth-success-text">Thanks, ${user.full_name.split(' ')[0]}. Your account is <strong>waiting for admin approval</strong>. You can sign in as soon as an administrator approves it.</p>
      <dl class="kv">
        <div class="kv-row"><dt>Username</dt><dd class="mono">${user.username}</dd></div>
        <div class="kv-row"><dt>Role</dt><dd>${ROLE_LABEL[user.role] || user.role}${user.department ? html` · ${user.department}` : ''}</dd></div>
        <div class="kv-row"><dt>Status</dt><dd><span class="badge badge-called"><span class="badge-dot" aria-hidden="true"></span>Pending approval</span></dd></div>
      </dl>
      <ul class="auth-steps-list">
        <li>${icon('check', { size: 14 })}<span>Let your administrator know you’ve signed up: they approve requests in <strong>Staff &amp; settings</strong>.</span></li>
        <li>${icon('check', { size: 14 })}<span>Then sign in with the username and password you just chose.</span></li>
      </ul>
      <a class="btn btn-primary btn-lg btn-block" href="#/login">${icon('arrow-left', { size: 18 })}<span>Back to sign in</span></a>
    </div>`;
}

function closedHtml() {
  return html`${noticeHtml({ tone: 'info', iconName: 'lock', title: 'Sign-up is turned off', message: 'Ask your hospital administrator to create an account for you. They’ll give you a temporary password to change when you first sign in.' })}
    <a class="btn btn-primary btn-lg btn-block auth-submit" href="#/login" style="margin-top: 20px">${icon('arrow-left', { size: 18 })}<span>Back to sign in</span></a>`;
}

export default {
  id: 'signup',
  title: 'Create staff account',
  subtitle: '',

  async mount(el, ctx) {
    const cfg = getConfig();
    const open = cfg ? cfg.allow_signup !== false : true;
    el.innerHTML = authLayout({
      screen: 'signup',
      title: 'Create staff account',
      subtitle: open ? 'Request access for reception or a doctor. An administrator approves new accounts.' : '',
      body: open ? formHtml() : closedHtml(),
      wide: true,
    });
    const cleanups = [mountAuthChrome(el)];
    stagger(el.querySelector('.auth-values'), ':scope > li', { step: 60 });
    if (!open) return () => cleanups.forEach((fn) => fn());

    const form = el.querySelector('[data-form]');
    const btn = form.querySelector('[data-submit]');
    const deptField = form.querySelector('[data-dept-field]');
    const notice = form.querySelector('[data-notice]');
    cleanups.push(bindPasswordFields(form), clearOnInput(form));

    const role = () => form.querySelector('[name="role"]:checked')?.value || 'reception';
    const syncRole = () => {
      const doctor = role() === 'doctor';
      deptField.hidden = !doctor;
      form.querySelector('[name="department"]').setAttribute('aria-required', String(doctor));
    };
    form.addEventListener('change', (e) => {
      if (e.target.name === 'role') syncRole();
    });
    // Usernames are lowercase: fold as you type so the hint never has to complain.
    form.querySelector('[name="username"]').addEventListener('input', (e) => {
      const v = e.target.value;
      const lower = v.toLowerCase().replace(/\s+/g, '');
      if (v !== lower) {
        const pos = e.target.selectionStart - (v.length - lower.length);
        e.target.value = lower;
        e.target.setSelectionRange(pos, pos);
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      const data = Object.fromEntries(new FormData(form));
      const body = {
        full_name: String(data.full_name || '').trim().replace(/\s+/g, ' '),
        username: String(data.username || '').trim(),
        password: String(data.password || ''),
        role: role(),
        department: role() === 'doctor' ? data.department || null : null,
      };
      const bad = setFieldErrors(form, {
        full_name: fullNameProblem(body.full_name),
        username: usernameProblem(body.username),
        password: passwordProblem(body.password),
        department: body.role === 'doctor' && !body.department ? 'Choose your department.' : '',
      });
      if (bad) return;

      notice.innerHTML = '';
      setBusy(btn, true);
      try {
        const res = await api.auth.signup(body);
        if (!ctx.isActive()) return;
        const card = el.querySelector('[data-auth-card]');
        withViewTransition(() => {
          card.querySelector('.auth-card-head').hidden = true;
          card.querySelector('[data-auth-body]').innerHTML = successHtml(res.user || body);
        });
        card.querySelector('[data-focus]')?.focus();
      } catch (err) {
        if (!ctx.isActive()) return;
        setBusy(btn, false);
        if (err.status === 409) {
          setFieldErrors(form, { username: err.message });
        } else if (err.status === 400 && /department/i.test(err.message)) {
          setFieldErrors(form, { department: err.message });
        } else {
          notice.innerHTML = noticeHtml({
            tone: err.status === 403 ? 'info' : 'danger',
            iconName: err.status === 403 ? 'lock' : '',
            message: err.message,
          });
          notice.querySelector('.auth-notice')?.scrollIntoView({ block: 'nearest' });
        }
      }
    });

    syncRole();
    return () => cleanups.forEach((fn) => fn());
  },
};
