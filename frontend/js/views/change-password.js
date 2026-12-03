/**
 * Forced password change — #/change-password[?next=…]
 * Shown before anything else while the signed-in user has `must_change_password` (an admin
 * created the account or reset its password). The everyday variant is the modal in
 * components/account.js (account menu → Change password).
 */
import { html } from '../core/utils.js';
import { getUser, greetingName, homePath } from '../core/session.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import { bindPasswordFields, clearOnInput, setBusy } from '../components/auth-fields.js';
import { changePasswordFields, signOut, submitChangePassword } from '../components/account.js';
import { authLayout, mountAuthChrome, noticeHtml, safeNext } from './auth/shell.js';

export default {
  id: 'change-password',
  title: 'Choose a new password',
  subtitle: '',

  async mount(el, ctx) {
    const user = getUser();
    const next = safeNext(ctx.query.get('next'));
    const first = greetingName(user);

    el.innerHTML = authLayout({
      screen: 'change-password',
      title: 'Choose a new password',
      subtitle: html`${first ? `Hi ${first}. ` : ''}Your account is using a temporary password. Choose your own to continue. Only you should know it.`,
      body: html`${changePasswordFields('cpf', { forced: true, username: user?.username || '' })}
        <button type="submit" form="cpf-form" class="btn btn-primary btn-lg btn-block auth-submit" data-submit style="margin-top: 18px">
          <span>Save and continue</span>${icon('arrow-right', { size: 18 })}
        </button>
        <p class="auth-alt">Not ${user?.full_name || 'you'}? <button type="button" class="auth-link-btn" data-signout>Sign out</button></p>`,
    });
    const cleanups = [mountAuthChrome(el)];

    const form = el.querySelector('[data-cp-form]');
    form.id = 'cpf-form';
    form.classList.add('auth-form');
    const btn = el.querySelector('[data-submit]');
    cleanups.push(bindPasswordFields(form), clearOnInput(form));

    const notice = form.querySelector('[data-notice]');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      notice.innerHTML = '';
      setBusy(btn, true);
      try {
        const ok = await submitChangePassword(form);
        if (!ctx.isActive()) return;
        if (!ok) {
          setBusy(btn, false);
          return;
        }
        toast.success('Your new password is set. Other devices were signed out.', { title: 'Password updated' });
        ctx.navigate(next || homePath(), { replace: true });
      } catch (err) {
        if (!ctx.isActive()) return;
        setBusy(btn, false);
        notice.innerHTML = noticeHtml({ tone: 'danger', message: err.message });
      }
    });

    el.querySelector('[data-signout]')?.addEventListener('click', () => signOut({ message: '' }));

    return () => cleanups.forEach((fn) => fn());
  },
};
