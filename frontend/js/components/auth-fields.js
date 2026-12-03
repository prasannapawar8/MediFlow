/**
 * Form helpers shared by the auth screens, the change-password modal and Staff & settings.
 *
 *   passwordField({ id, name, label, autocomplete: 'new-password', meter: true, rules: true })
 *   bindPasswordFields(root)            // show/hide toggle, caps-lock warning, strength meter
 *   setFieldErrors(form, { username: 'Enter your username' })   // inline errors + focus first
 *   clearOnInput(form)                  // an edited field drops its error
 *   setBusy(button, true)               // aria-busy spinner + disabled
 *   passwordProblem(pw) / usernameProblem(u) / generatePassword()
 *
 * Field markup convention (labels, aria-describedby and error ids are wired by these helpers):
 *   <div class="field" data-field="username"> <label …> <input name="username" …> <p class="error-text" data-error></p> </div>
 */
import { html } from '../core/utils.js';
import { icon } from './icons.js';

/* ------------------------------------------------------------ rules */

/** Mirrors the contract: 8–128 chars, at least one letter and one digit. */
export const PASSWORD_RULES = Object.freeze([
  { id: 'len', label: '8 or more characters', test: (pw) => pw.length >= 8 && pw.length <= 128 },
  { id: 'letter', label: 'At least one letter', test: (pw) => /[A-Za-z]/.test(pw) },
  { id: 'digit', label: 'At least one number', test: (pw) => /\d/.test(pw) },
]);

export function passwordProblem(pw) {
  const s = String(pw || '');
  if (!s) return 'Enter a password.';
  if (s.length < 8) return 'Use at least 8 characters.';
  if (s.length > 128) return 'Use 128 characters or fewer.';
  if (!/[A-Za-z]/.test(s)) return 'Include at least one letter.';
  if (!/\d/.test(s)) return 'Include at least one number.';
  return '';
}

/** 3–32 chars, lowercase a-z 0-9 . _ -, starts with a letter. */
export const USERNAME_RE = /^[a-z][a-z0-9._-]{2,31}$/;

export function usernameProblem(u) {
  const s = String(u || '').trim();
  if (!s) return 'Choose a username.';
  if (s.length < 3) return 'Use at least 3 characters.';
  if (s.length > 32) return 'Use 32 characters or fewer.';
  if (!/^[a-z]/.test(s)) return 'Start with a lowercase letter.';
  if (!USERNAME_RE.test(s)) return 'Use only lowercase letters, numbers, dots, dashes and underscores.';
  return '';
}

export function fullNameProblem(n) {
  const s = String(n || '').trim();
  if (s.length < 2) return 'Enter the full name (at least 2 letters).';
  if (s.length > 100) return 'Keep the name under 100 characters.';
  return '';
}

const COMMON = /^(password|passw0rd|admin|welcome|qwerty|letmein|mediflow|hospital|12345678|abc12345|iloveyou)/i;
const STRENGTH_LABEL = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'];

/** Rough strength estimate for the meter: { score: 0–4, label }. Never blocks a valid password. */
export function passwordStrength(pw) {
  const s = String(pw || '');
  if (!s) return { score: 0, label: '' };
  if (passwordProblem(s)) return { score: 0, label: STRENGTH_LABEL[0] };
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(s)).length;
  let score = 0;
  if (s.length >= 8) score += 1;
  if (s.length >= 12) score += 1;
  if (classes >= 3) score += 1;
  if (s.length >= 16 || (classes === 4 && s.length >= 10)) score += 1;
  if (/(.)\1{2,}/.test(s) || /^(?:0123|1234|2345|abcd|qwer)/i.test(s)) score -= 1;
  if (COMMON.test(s)) score = Math.min(score, 1);
  score = Math.max(1, Math.min(4, score));
  return { score, label: STRENGTH_LABEL[score] };
}

/** Readable temporary password, e.g. "Kite-mrpa-47" (no look-alike characters). */
export function generatePassword() {
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '23456789';
  const rnd = new Uint32Array(10);
  crypto.getRandomValues(rnd);
  const pick = (set, i) => set[rnd[i] % set.length];
  return `${pick(upper, 0)}${pick(lower, 1)}${pick(lower, 2)}${pick(lower, 3)}-${pick(lower, 4)}${pick(lower, 5)}${pick(lower, 6)}${pick(lower, 7)}-${pick(digits, 8)}${pick(digits, 9)}`;
}

/* ----------------------------------------------------------- markup */

/**
 * Password input with show/hide toggle, caps-lock warning and optional strength meter + rules.
 * @param {{ id: string, name?: string, label?: string, autocomplete?: string, placeholder?: string,
 *           meter?: boolean, rules?: boolean, hint?: string, value?: string, required?: boolean, autofocus?: boolean }} o
 */
export function passwordField({
  id, name = 'password', label = 'Password', autocomplete = 'current-password', placeholder = '',
  meter = false, rules = false, hint = '', value = '', required = true, autofocus = false,
}) {
  const describedBy = [`${id}-err`, `${id}-caps`, hint && `${id}-hint`, rules && `${id}-rules`].filter(Boolean).join(' ');
  return html`<div class="field pw-field" data-field="${name}">
      <label class="label" for="${id}">${label}${required ? '' : html` <span class="optional">(optional)</span>`}</label>
      <div class="pw-wrap">
        <input class="input pw-input" type="password" id="${id}" name="${name}" autocomplete="${autocomplete}"
               ${placeholder ? html`placeholder="${placeholder}"` : ''} ${value ? html`value="${value}"` : ''}
               spellcheck="false" autocapitalize="none" autocorrect="off" maxlength="128"
               ${required ? 'aria-required="true"' : ''} aria-describedby="${describedBy}" ${autofocus ? 'autofocus' : ''}
               ${meter ? 'data-meter' : ''}>
        <button type="button" class="pw-toggle" data-pw-toggle aria-controls="${id}" aria-pressed="false" aria-label="Show password" title="Show password">
          ${icon('eye', { size: 18 })}
        </button>
      </div>
      <p class="pw-caps" id="${id}-caps" role="status" hidden>${icon('alert-triangle', { size: 13 })}<span>Caps Lock is on</span></p>
      ${meter
        ? html`<div class="pw-meter" data-pw-meter data-score="0" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
               <p class="pw-meter-label" data-pw-meter-label aria-live="polite"></p>`
        : ''}
      ${rules
        ? html`<ul class="pw-rules" id="${id}-rules" data-pw-rules aria-label="Password rules">
            ${PASSWORD_RULES.map((r) => html`<li class="pw-rule" data-rule="${r.id}">${icon('check', { size: 13, strokeWidth: 2.5 })}<span>${r.label}</span><span class="sr-only" data-rule-state>, not met yet</span></li>`)}
          </ul>`
        : ''}
      ${hint ? html`<p class="hint" id="${id}-hint">${hint}</p>` : ''}
      <p class="error-text" id="${id}-err" data-error></p>
    </div>`;
}

/* ---------------------------------------------------------- behaviour */

function updateMeter(input) {
  const field = input.closest('.pw-field');
  if (!field) return;
  const pw = input.value;
  const meter = field.querySelector('[data-pw-meter]');
  if (meter) {
    const { score, label } = passwordStrength(pw);
    meter.dataset.score = String(pw ? score : 0);
    meter.dataset.empty = pw ? 'false' : 'true';
    const lbl = field.querySelector('[data-pw-meter-label]');
    if (lbl) lbl.textContent = pw ? `Strength: ${label}` : '';
    lbl?.setAttribute('data-score', String(score));
  }
  field.querySelectorAll('[data-rule]').forEach((li) => {
    const rule = PASSWORD_RULES.find((r) => r.id === li.dataset.rule);
    const ok = !!rule && rule.test(pw);
    li.classList.toggle('is-ok', ok);
    const st = li.querySelector('[data-rule-state]');
    if (st) st.textContent = ok ? ', done' : ', not met yet';
  });
}

/** Wire every password field inside `root`. Returns a cleanup function. */
export function bindPasswordFields(root) {
  const onClick = (e) => {
    const btn = e.target.closest('[data-pw-toggle]');
    if (!btn || !root.contains(btn)) return;
    const input = root.querySelector(`#${CSS.escape(btn.getAttribute('aria-controls'))}`);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', String(show));
    const label = show ? 'Hide password' : 'Show password';
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.innerHTML = icon(show ? 'eye-off' : 'eye', { size: 18 });
    // keep the caret where it was
    const pos = input.selectionStart;
    input.focus({ preventScroll: true });
    try {
      input.setSelectionRange(pos, pos);
    } catch {
      /* not supported for this input type */
    }
  };
  const onKey = (e) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || !input.classList.contains('pw-input')) return;
    if (typeof e.getModifierState !== 'function') return;
    const caps = e.getModifierState('CapsLock');
    const warn = root.querySelector(`#${CSS.escape(input.id)}-caps`);
    if (warn) warn.hidden = !caps;
  };
  const onBlur = (e) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || !input.classList.contains('pw-input')) return;
    const warn = root.querySelector(`#${CSS.escape(input.id)}-caps`);
    if (warn) warn.hidden = true;
  };
  const onInput = (e) => {
    const input = e.target;
    if (input instanceof HTMLInputElement && input.classList.contains('pw-input')) updateMeter(input);
  };
  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKey);
  root.addEventListener('keyup', onKey);
  root.addEventListener('focusout', onBlur);
  root.addEventListener('input', onInput);
  root.querySelectorAll('.pw-input').forEach(updateMeter);
  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('keydown', onKey);
    root.removeEventListener('keyup', onKey);
    root.removeEventListener('focusout', onBlur);
    root.removeEventListener('input', onInput);
  };
}

/** Re-run the meter after a value was set from code (generate / demo fill). */
export function refreshPasswordField(input) {
  if (input) updateMeter(input);
}

/**
 * Show inline errors: `errors` maps field name → message ('' clears). Focuses the first field
 * with an error unless { focus: false }. Returns true when there were errors.
 */
export function setFieldErrors(form, errors = {}, { focus = true } = {}) {
  let first = null;
  form.querySelectorAll('[data-field]').forEach((f) => {
    const name = f.dataset.field;
    if (!(name in errors)) return;
    const msg = errors[name] || '';
    f.classList.toggle('has-error', !!msg);
    const err = f.querySelector('[data-error]');
    if (err) err.innerHTML = msg ? html`${icon('alert-circle', { size: 13 })}<span>${msg}</span>` : '';
    const control = f.querySelector('input:not([type="hidden"]):not([type="radio"]), select, textarea');
    if (control) control.setAttribute('aria-invalid', msg ? 'true' : 'false');
    if (msg && !first) first = control || f.querySelector('input');
  });
  if (first && focus) first.focus();
  return !!first;
}

export function clearFieldErrors(form) {
  const errors = {};
  form.querySelectorAll('[data-field]').forEach((f) => {
    errors[f.dataset.field] = '';
  });
  setFieldErrors(form, errors, { focus: false });
}

/** An edited field drops its error straight away. Returns a cleanup function. */
export function clearOnInput(form) {
  const handler = (e) => {
    const f = e.target.closest?.('[data-field]');
    if (f?.classList.contains('has-error')) setFieldErrors(form, { [f.dataset.field]: '' }, { focus: false });
  };
  form.addEventListener('input', handler);
  form.addEventListener('change', handler);
  return () => {
    form.removeEventListener('input', handler);
    form.removeEventListener('change', handler);
  };
}

/** Busy state for a submit button (spinner via aria-busy, disabled to block double submits). */
export function setBusy(btn, busy) {
  if (!btn) return;
  if (busy) {
    btn.setAttribute('aria-busy', 'true');
    btn.disabled = true;
  } else {
    btn.removeAttribute('aria-busy');
    btn.disabled = false;
  }
}

/** "in 14 minutes" / "in 40 seconds" for a lockout. */
export function retryText(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s >= 90) return `in ${Math.ceil(s / 60)} minutes`;
  if (s >= 60) return 'in about a minute';
  return `in ${s} second${s === 1 ? '' : 's'}`;
}
