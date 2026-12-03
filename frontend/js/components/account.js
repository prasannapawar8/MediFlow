/**
 * Account UI: the sidebar-footer account menu, sign-out, and the change-password form
 * (used by the modal here and by the forced full-screen #/change-password view).
 *
 *   mountAccountMenu(slotEl)            // renders + keeps itself in sync with the session
 *   openChangePasswordModal()
 *   signOut({ message })
 *   changePasswordFields(prefix, { forced, username })   // form body markup
 *   submitChangePassword(form)          // validates, calls the API; resolves true / false
 */
import { html } from '../core/utils.js';
import { api } from '../core/api.js';
import { navigate } from '../core/router.js';
import { on } from '../core/store.js';
import { getUser, onSession, patchUser, clearSession, ROLE_LABEL } from '../core/session.js';
import { icon } from './icons.js';
import { toast } from './toast.js';
import { openModal, closeAllModals } from './modal.js';
import { avatar } from './ui.js';
import {
  passwordField, bindPasswordFields, passwordProblem, setFieldErrors, clearOnInput,
} from './auth-fields.js';

const ROLE_COLOR = { admin: 'var(--info)', reception: 'var(--primary)', doctor: 'var(--success)' };

export function roleBadge(role) {
  return html`<span class="badge role-badge is-${role}">${ROLE_LABEL[role] || role}</span>`;
}

export function userAvatar(user, size = 36) {
  return avatar(user?.full_name || user?.username || '?', { color: ROLE_COLOR[user?.role] || '', size });
}

/* ---------------------------------------------------------- sign out */

export async function signOut({ message = 'You have signed out.' } = {}) {
  try {
    await api.auth.logout();
  } catch {
    /* logout always succeeds server-side; a network error still clears the local session */
  }
  closeAllModals();
  clearSession('signed-out');
  navigate('/login', { replace: true });
  if (message) toast.info(message, { title: 'Signed out' });
}

/* -------------------------------------------------- change password */

/** Form markup. `forced`: the account still uses a temporary password. */
export function changePasswordFields(prefix, { forced = false, username = '' } = {}) {
  return html`<form class="stack cp-form" novalidate data-cp-form>
      <input type="text" name="username" autocomplete="username" value="${username}" hidden readonly>
      <div data-notice aria-live="assertive"></div>
      ${passwordField({
        id: `${prefix}-current`,
        name: 'current_password',
        label: forced ? 'Temporary password' : 'Current password',
        autocomplete: 'current-password',
        hint: forced ? 'The password your administrator gave you.' : '',
        autofocus: true,
      })}
      ${passwordField({ id: `${prefix}-new`, name: 'new_password', label: 'New password', autocomplete: 'new-password', meter: true, rules: true })}
      ${passwordField({ id: `${prefix}-confirm`, name: 'confirm', label: 'Confirm new password', autocomplete: 'new-password' })}
    </form>`;
}

/**
 * Validate + submit. Shows inline errors (wrong current password lands on its field).
 * Resolves true on success.
 */
export async function submitChangePassword(form) {
  const data = Object.fromEntries(new FormData(form));
  const errors = {
    current_password: data.current_password ? '' : 'Enter your current password.',
    new_password: passwordProblem(data.new_password),
    confirm: '',
  };
  if (!errors.new_password && data.new_password === data.current_password) {
    errors.new_password = 'Choose a password different from the current one.';
  }
  if (!errors.new_password) {
    if (!data.confirm) errors.confirm = 'Type the new password again.';
    else if (data.confirm !== data.new_password) errors.confirm = 'The passwords don’t match.';
  }
  if (setFieldErrors(form, errors)) return false;

  try {
    await api.auth.changePassword(data.current_password, data.new_password);
  } catch (err) {
    if (err.status === 400 && /current/i.test(err.message)) {
      setFieldErrors(form, { current_password: err.message });
      return false;
    }
    if (err.status === 422 || err.status === 400) {
      setFieldErrors(form, { new_password: err.message });
      return false;
    }
    throw err;
  }
  patchUser({ must_change_password: false });
  return true;
}

export function openChangePasswordModal() {
  const user = getUser();
  if (!user) return null;
  let cleanup = () => {};
  const m = openModal({
    title: 'Change password',
    description: 'Other devices signed in to your account will be signed out.',
    size: 'sm',
    body: changePasswordFields('cpm', { username: user.username }),
    actions: [
      { label: 'Cancel', variant: 'ghost' },
      {
        label: 'Change password',
        variant: 'primary',
        icon: 'key',
        type: 'submit',
        onClick: async ({ body }) => {
          const ok = await submitChangePassword(body.querySelector('form'));
          if (!ok) return false;
          toast.success('Use your new password next time you sign in.', { title: 'Password changed' });
          return true;
        },
      },
    ],
    onClose: () => cleanup(),
  });
  const form = m.body.querySelector('form');
  const a = bindPasswordFields(form);
  const b = clearOnInput(form);
  cleanup = () => {
    a();
    b();
  };
  return m;
}

/* ------------------------------------------------------ account menu */

function accountHtml(user) {
  return html`<button type="button" class="account-button" data-account-button aria-haspopup="menu" aria-expanded="false" aria-controls="account-menu">
      ${userAvatar(user, 36)}
      <span class="account-text">
        <span class="account-name">${user.full_name}</span>
        <span class="account-meta">${roleBadge(user.role)}${user.department ? html`<span class="account-dept">${user.department}</span>` : ''}</span>
      </span>
      ${icon('chevron-up', { size: 16, cls: 'account-chevron' })}
      <span class="sr-only">Account menu</span>
    </button>
    <div class="account-menu" id="account-menu" role="menu" aria-label="Account" hidden>
      <div class="account-menu-head" role="presentation">
        <p class="account-menu-user">${user.full_name}</p>
        <p class="account-menu-sub">@${user.username}</p>
      </div>
      <button type="button" class="account-menu-item" role="menuitem" data-account-action="password">${icon('key', { size: 16 })}<span>Change password</span></button>
      <button type="button" class="account-menu-item is-danger" role="menuitem" data-account-action="signout">${icon('log-out', { size: 16 })}<span>Sign out</span></button>
    </div>`;
}

/** Render the account block into `slot` and keep it in sync. Returns an unsubscribe fn. */
export function mountAccountMenu(slot) {
  if (!slot) return () => {};

  const close = (focusButton = false) => {
    const menu = slot.querySelector('.account-menu');
    const btn = slot.querySelector('[data-account-button]');
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    btn?.setAttribute('aria-expanded', 'false');
    if (focusButton) btn?.focus();
  };
  const open = () => {
    const menu = slot.querySelector('.account-menu');
    const btn = slot.querySelector('[data-account-button]');
    if (!menu) return;
    menu.hidden = false;
    btn?.setAttribute('aria-expanded', 'true');
    menu.querySelector('[role="menuitem"]')?.focus();
  };

  const render = () => {
    const user = getUser();
    slot.hidden = !user;
    slot.innerHTML = user ? accountHtml(user) : '';
  };

  slot.addEventListener('click', (e) => {
    if (e.target.closest('[data-account-button]')) {
      const menu = slot.querySelector('.account-menu');
      if (menu?.hidden) open();
      else close();
      return;
    }
    const action = e.target.closest('[data-account-action]')?.dataset.accountAction;
    if (!action) return;
    close();
    if (action === 'password') openChangePasswordModal();
    if (action === 'signout') signOut();
  });

  slot.addEventListener('keydown', (e) => {
    const menu = slot.querySelector('.account-menu');
    if (!menu || menu.hidden) {
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target.closest('[data-account-button]')) {
        e.preventDefault();
        open();
      }
      return;
    }
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(i + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      close();
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (!slot.contains(e.target)) close();
  });

  render();
  const offRoute = on('route:changed', () => close());
  const offSession = onSession(() => render());
  return () => {
    offRoute();
    offSession();
  };
}
