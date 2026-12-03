/**
 * Sign in — #/login[?next=#/queue?department=ENT]
 * Username + password, show/hide, caps-lock warning, lockout countdown (429 Retry-After),
 * "Create staff account" when sign-up is on, demo-account chips in demo mode.
 * Server messages (wrong password, pending approval, disabled) are shown as-is.
 */
import { html, formatTime } from '../core/utils.js';
import { api } from '../core/api.js';
import {
  getConfig, getSessionError, greetingName, hospitalName, homePath, refreshSession, setUser, ROLE_LABEL,
} from '../core/session.js';
import { stagger } from '../core/motion.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import {
  bindPasswordFields, clearOnInput, passwordField, refreshPasswordField, retryText, setBusy, setFieldErrors,
} from '../components/auth-fields.js';
import { authLayout, mountAuthChrome, noticeHtml, safeNext } from './auth/shell.js';

const ROLE_ICON = { admin: 'shield-check', reception: 'users', doctor: 'stethoscope' };
const ROLE_TONE = { admin: 'tone-info', reception: 'tone-primary', doctor: 'tone-success' };


function formHtml(cfg) {
  const demo = cfg?.demo_mode && Array.isArray(cfg.demo_accounts) ? cfg.demo_accounts : [];
  return html`<form class="auth-form" novalidate data-form>
      <div data-notice aria-live="assertive"></div>
      <div class="field" data-field="username">
        <label class="label" for="login-username">Username</label>
        <div class="input-group">
          <span class="input-icon">${icon('user', { size: 16 })}</span>
          <input class="input" id="login-username" name="username" type="text" autocomplete="username"
                 autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="64"
                 aria-required="true" aria-describedby="login-username-err" autofocus>
        </div>
        <p class="error-text" id="login-username-err" data-error></p>
      </div>
      ${passwordFieldHtml()}
      <button type="submit" class="btn btn-primary btn-lg btn-block auth-submit" data-submit>
        <span>Sign in</span>${icon('arrow-right', { size: 18 })}
      </button>
    </form>
    ${demo.length
      ? html`<div class="auth-demo" role="group" aria-labelledby="auth-demo-label">
          <p class="auth-demo-label" id="auth-demo-label">${icon('sparkles', { size: 14 })}<span>Demo accounts: tap one to fill the form</span></p>
          <div class="auth-demo-chips">
            ${demo.map((d, i) => html`<button type="button" class="auth-demo-chip" data-demo="${i}" aria-pressed="false">
                <span class="auth-demo-icon ${ROLE_TONE[d.role] || 'tone-neutral'}" aria-hidden="true">${icon(ROLE_ICON[d.role] || 'user', { size: 14 })}</span>
                <b>${d.username}</b><span>${ROLE_LABEL[d.role] || d.role}</span>
              </button>`)}
          </div>
        </div>`
      : ''}
    ${cfg?.allow_signup
      ? html`<p class="auth-alt">New to the team? <a href="#/signup">Create staff account</a></p>`
      : html`<p class="auth-alt">Need an account? Ask your hospital administrator.</p>`}`;
}

function passwordFieldHtml() {
  return passwordField({ id: 'login-password', name: 'password', label: 'Password', autocomplete: 'current-password' });
}

export default {
  id: 'login',
  title: 'Sign in',
  subtitle: '',

  async mount(el, ctx) {
    const next = safeNext(ctx.query.get('next'));
    const cleanups = [];
    let lockTimer = 0;

    const render = () => {
      const cfg = getConfig();
      el.innerHTML = authLayout({
        screen: 'login',
        title: 'Sign in',
        subtitle: cfg ? html`Welcome back. Sign in to the ${hospitalName()} front desk.` : 'Welcome back. Sign in to the front desk.',
        body: formHtml(cfg),
        below: html`${icon('lock', { size: 12 })} A sign-in lasts one shift. On a shared computer, sign out when you leave the desk.`,
      });
      cleanups.splice(0).forEach((fn) => fn());
      cleanups.push(mountAuthChrome(el));
      stagger(el.querySelector('.auth-values'), ':scope > li', { step: 60 });
      const form = el.querySelector('[data-form]');
      cleanups.push(bindPasswordFields(form), clearOnInput(form));
      bind(form);

      // Server unreachable at boot: say so (and offer a retry) instead of a dead form.
      const bootError = getSessionError();
      if (!cfg && bootError) {
        showNotice(noticeHtml({
          tone: 'danger',
          title: 'Can’t reach the MediFlow server',
          message: html`${bootError.message}. Check the network cable or Wi-Fi, then try again.<br><button type="button" class="btn btn-secondary btn-sm" data-retry>${icon('refresh', { size: 15 })}<span>Try again</span></button>`,
        }));
      }
    };

    const notice = () => el.querySelector('[data-notice]');
    function showNotice(content) {
      const n = notice();
      if (n) n.innerHTML = content || '';
    }

    function lockout(seconds, message) {
      const btn = el.querySelector('[data-submit]');
      window.clearInterval(lockTimer);
      let left = Math.max(1, Number(seconds) || 60);
      const unlockAt = formatTime(new Date(Date.now() + left * 1000));
      showNotice(noticeHtml({
        tone: 'warning',
        iconName: 'lock',
        title: message,
        message: html`Sign-in for this account is paused to protect it. It unlocks at <strong class="num">${unlockAt}</strong> (${retryText(left)}). If you’ve forgotten your password, ask an administrator to reset it.`,
      }));
      if (btn) btn.disabled = true;
      lockTimer = window.setInterval(() => {
        left -= 1;
        if (left > 0) return;
        window.clearInterval(lockTimer);
        if (btn) btn.disabled = false;
        showNotice(noticeHtml({ tone: 'info', message: 'You can try signing in again now.' }));
      }, 1000);
    }

    function bind(form) {
      const userInput = form.querySelector('[name="username"]');
      const passInput = form.querySelector('[name="password"]');
      const btn = form.querySelector('[data-submit]');

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (btn.disabled) return;
        const username = userInput.value.trim();
        const password = passInput.value;
        const bad = setFieldErrors(form, {
          username: username ? '' : 'Enter your username.',
          password: password ? '' : 'Enter your password.',
        });
        if (bad) return;

        showNotice('');
        setBusy(btn, true);
        try {
          const res = await api.auth.login(username, password);
          if (!ctx.isActive()) return;
          setUser(res.user, 'signed-in');
          if (!res.user.must_change_password) {
            const fn = greetingName(res.user);
            toast.success(`Signed in to ${hospitalName()}.`, { title: fn ? `Welcome back, ${fn}` : 'Welcome back' });
          }
          ctx.navigate(next || homePath(res.user), { replace: true });
        } catch (err) {
          if (!ctx.isActive()) return;
          setBusy(btn, false);
          if (err.status === 429) {
            lockout(err.retryAfter ?? 900, err.message);
            return;
          }
          if (err.status === 401) {
            showNotice(noticeHtml({ tone: 'danger', message: err.message }));
            passInput.value = '';
            refreshPasswordField(passInput);
            passInput.focus();
            return;
          }
          if (err.status === 403) {
            const pending = /approval|pending/i.test(err.message);
            showNotice(noticeHtml({
              tone: 'warning',
              iconName: pending ? 'hourglass' : 'lock',
              title: err.message,
              message: pending
                ? 'An administrator needs to approve your sign-up first. Ask them to open Staff & settings.'
                : 'Contact your hospital administrator if you think this is a mistake.',
            }));
            return;
          }
          showNotice(noticeHtml({ tone: 'danger', title: err.isNetwork ? 'Can’t reach the MediFlow server' : '', message: err.message }));
        }
      });
    }

    // Delegated: demo chips fill the form, retry reloads the session.
    el.addEventListener('click', async (e) => {
      const chip = e.target.closest('[data-demo]');
      if (chip) {
        const acct = getConfig()?.demo_accounts?.[Number(chip.dataset.demo)];
        if (!acct) return;
        const form = el.querySelector('[data-form]');
        form.querySelector('[name="username"]').value = acct.username;
        const pw = form.querySelector('[name="password"]');
        pw.value = acct.password;
        refreshPasswordField(pw);
        setFieldErrors(form, { username: '', password: '' }, { focus: false });
        el.querySelectorAll('[data-demo]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
        form.querySelector('[data-submit]')?.focus();
        return;
      }
      const retry = e.target.closest('[data-retry]');
      if (retry) {
        setBusy(retry, true);
        await refreshSession('retry');
        if (!ctx.isActive()) return;
        if (getConfig()?.needs_setup) ctx.navigate('/setup', { replace: true });
        else render();
      }
    });

    render();

    return () => {
      window.clearInterval(lockTimer);
      cleanups.forEach((fn) => fn());
    };
  },
};
