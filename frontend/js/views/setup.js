/**
 * First-run setup — #/setup (public, only while GET /config says needs_setup).
 * Hospital name + the first administrator. On success the server signs the admin in; we land
 * on the dashboard with a welcome toast.
 */
import { html } from '../core/utils.js';
import { api } from '../core/api.js';
import { getConfig, patchConfig, refreshConfig, refreshSession, setUser } from '../core/session.js';
import { stagger } from '../core/motion.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import {
  bindPasswordFields, clearOnInput, fullNameProblem, passwordField, passwordProblem, setBusy,
  setFieldErrors, usernameProblem,
} from '../components/auth-fields.js';
import { authLayout, mountAuthChrome, noticeHtml } from './auth/shell.js';

const DEFAULT_NAME = 'MediFlow Hospital';

function formHtml(cfg) {
  const preset = cfg?.hospital_name && cfg.hospital_name !== DEFAULT_NAME ? cfg.hospital_name : '';
  return html`<form class="auth-form" novalidate data-form>
      <div data-notice aria-live="assertive"></div>
      <div class="field" data-field="hospital_name">
        <label class="label" for="setup-hospital">Hospital name</label>
        <div class="input-group">
          <span class="input-icon">${icon('building', { size: 16 })}</span>
          <input class="input" id="setup-hospital" name="hospital_name" type="text" autocomplete="organization"
                 maxlength="120" value="${preset}" placeholder="e.g. Sai Multispeciality Hospital"
                 aria-required="true" aria-describedby="setup-hospital-hint setup-hospital-err" autofocus>
        </div>
        <p class="hint" id="setup-hospital-hint">Printed on tokens and receipts and shown on the waiting-room display. You can change it later.</p>
        <p class="error-text" id="setup-hospital-err" data-error></p>
      </div>

      <p class="auth-section">Administrator account</p>

      <div class="field" data-field="full_name">
        <label class="label" for="setup-name">Your full name</label>
        <input class="input" id="setup-name" name="full_name" type="text" autocomplete="name" maxlength="100"
               placeholder="e.g. Dr. R. Kulkarni" aria-required="true" aria-describedby="setup-name-err">
        <p class="error-text" id="setup-name-err" data-error></p>
      </div>
      <div class="field" data-field="username">
        <label class="label" for="setup-username">Username</label>
        <div class="input-group">
          <span class="input-icon">${icon('user', { size: 16 })}</span>
          <input class="input mono" id="setup-username" name="username" type="text" autocomplete="username"
                 autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="32" value="admin"
                 aria-required="true" aria-describedby="setup-username-hint setup-username-err">
        </div>
        <p class="hint" id="setup-username-hint">Lowercase letters and numbers; dots, dashes and underscores are fine.</p>
        <p class="error-text" id="setup-username-err" data-error></p>
      </div>
      ${passwordField({ id: 'setup-password', name: 'password', label: 'Password', autocomplete: 'new-password', meter: true, rules: true })}
      ${passwordField({ id: 'setup-confirm', name: 'confirm', label: 'Confirm password', autocomplete: 'new-password' })}

      <button type="submit" class="btn btn-primary btn-lg btn-block auth-submit" data-submit>
        <span>Create admin account</span>${icon('arrow-right', { size: 18 })}
      </button>
    </form>`;
}

export default {
  id: 'setup',
  title: 'Set up MediFlow',
  subtitle: '',

  async mount(el, ctx) {
    el.innerHTML = authLayout({
      screen: 'setup',
      brand: 'setup',
      title: 'Set up MediFlow',
      subtitle: 'Welcome. Name your hospital and create the administrator account. This only happens once.',
      body: formHtml(getConfig()),
      below: html`${icon('shield-check', { size: 12 })} Everything is stored on this server. Nothing is sent to MediFlow.`,
      wide: true,
    });
    const cleanups = [mountAuthChrome(el)];
    stagger(el.querySelector('.auth-values'), ':scope > li', { step: 60 });

    const form = el.querySelector('[data-form]');
    const btn = form.querySelector('[data-submit]');
    const notice = form.querySelector('[data-notice]');
    cleanups.push(bindPasswordFields(form), clearOnInput(form));

    form.querySelector('[name="username"]').addEventListener('input', (e) => {
      const lower = e.target.value.toLowerCase().replace(/\s+/g, '');
      if (lower !== e.target.value) e.target.value = lower;
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      const data = Object.fromEntries(new FormData(form));
      const body = {
        hospital_name: String(data.hospital_name || '').trim().replace(/\s+/g, ' '),
        full_name: String(data.full_name || '').trim().replace(/\s+/g, ' '),
        username: String(data.username || '').trim(),
        password: String(data.password || ''),
      };
      const errors = {
        hospital_name: body.hospital_name.length < 2 ? 'Enter the hospital’s name.' : body.hospital_name.length > 120 ? 'Keep the name under 120 characters.' : '',
        full_name: fullNameProblem(body.full_name),
        username: usernameProblem(body.username),
        password: passwordProblem(body.password),
        confirm: '',
      };
      if (!errors.password) {
        if (!data.confirm) errors.confirm = 'Type the password again.';
        else if (data.confirm !== body.password) errors.confirm = 'The passwords don’t match.';
      }
      if (setFieldErrors(form, errors)) return;

      notice.innerHTML = '';
      setBusy(btn, true);
      try {
        const res = await api.setup.run(body);
        if (!ctx.isActive()) return;
        patchConfig({ needs_setup: false, hospital_name: body.hospital_name });
        setUser(res.user, 'signed-in');
        refreshConfig(); // pick up anything else the server derived (version, settings)
        toast.success(`${body.hospital_name} is ready. You’re signed in as the administrator. Add your team from Staff & settings.`, {
          title: 'Welcome to MediFlow',
          duration: 7000,
        });
        ctx.navigate('/dashboard', { replace: true });
      } catch (err) {
        if (!ctx.isActive()) return;
        setBusy(btn, false);
        if (err.status === 403) {
          // Someone finished setup first (or an admin was created at startup).
          notice.innerHTML = noticeHtml({
            tone: 'info',
            title: err.message,
            message: html`This hospital already has an administrator. <a href="#/login">Sign in instead</a>.`,
          });
          refreshSession('setup-done');
        } else if (err.status === 409) {
          setFieldErrors(form, { username: err.message });
        } else {
          notice.innerHTML = noticeHtml({ tone: 'danger', message: err.message });
        }
        notice.scrollIntoView({ block: 'nearest' });
      }
    });

    return () => cleanups.forEach((fn) => fn());
  },
};
