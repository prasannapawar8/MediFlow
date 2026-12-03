/**
 * Register Patient — #/register[?department=Cardiology]
 *
 * Form (validated client-side with the backend's rules) + live "Visit summary" side card.
 * Submit → collectPayment (cash / UPI / card / online) → POST /patients/register with `payment`
 * → token card (printable slip + receipt) in place of the form. "Pay later" registers unpaid
 * (payment: null); the fee is then collected from the patient drawer.
 */
import { html, inr, formatMinutes, $ } from '../core/utils.js';
import { api } from '../core/api.js';
import { getDepartments, on, emit } from '../core/store.js';
import { createPoller } from '../core/poller.js';
import { collectPayment, methodLabel } from '../core/payment.js';
import { deptMeta, deptStyle } from '../core/departments.js';
import { POLL } from '../config.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import { deptIcon, errorState, segmented, skeleton, switchControl } from '../components/ui.js';
import { validators, FIELD_ORDER, GENDERS, cleanMobile, fieldErrorsFromDetail } from './register/validation.js';
import { ticketView, receiptHtml, alignNotches, bindTicketTilt } from './register/ticket.js';
import { splitFlap } from '../core/split-flap.js';
import { animateNumber, flashChange, reducedMotion } from '../core/motion.js';

/* ------------------------------------------------------------- markup */

function fieldError(name) {
  return html`<p class="error-text" id="reg-${name}-error" data-error-for="${name}" aria-live="polite"></p>`;
}

function formView(depts, selected) {
  return html`
    <form class="card reg-form" novalidate autocomplete="off" aria-labelledby="reg-form-title">
      <header class="reg-form-head">
        <div>
          <h2 class="card-title" id="reg-form-title">Patient details</h2>
          <p class="card-sub">Every field is required. Collect the fee now, or register and collect it later.</p>
        </div>
        <span class="reg-step-pill">${icon('user-plus', { size: 14 })}Walk-in</span>
      </header>

      <fieldset class="reg-section">
        <legend class="reg-section-title">Patient</legend>
        <div class="form-grid">
          <div class="field span-2" data-field="name">
            <label class="label" for="reg-name">Full name</label>
            <input class="input" id="reg-name" name="name" type="text" maxlength="100" placeholder="e.g. Riya Sharma"
                   autocomplete="off" aria-describedby="reg-name-error">
            ${fieldError('name')}
          </div>

          <div class="field" data-field="age">
            <label class="label" for="reg-age">Age</label>
            <div class="input-group reg-suffix-group">
              <input class="input" id="reg-age" name="age" type="number" inputmode="numeric" min="0" max="120" step="1"
                     placeholder="34" aria-describedby="reg-age-error">
              <span class="reg-suffix" aria-hidden="true">years</span>
            </div>
            ${fieldError('age')}
          </div>

          <div class="field" data-field="gender">
            <span class="label" id="reg-gender-label">Gender</span>
            <div class="reg-gender" aria-describedby="reg-gender-error">
              ${segmented('gender', GENDERS, '', { label: 'Gender' })}
            </div>
            ${fieldError('gender')}
          </div>

          <div class="field" data-field="mobile">
            <label class="label" for="reg-mobile">Mobile number</label>
            <div class="input-group">
              <span class="input-icon">${icon('phone', { size: 16 })}</span>
              <input class="input" id="reg-mobile" name="mobile" type="tel" inputmode="tel" maxlength="24"
                     placeholder="98765 43210" aria-describedby="reg-mobile-hint reg-mobile-error">
            </div>
            <p class="hint" id="reg-mobile-hint">10–15 digits. Spaces, hyphens and brackets are fine.</p>
            ${fieldError('mobile')}
          </div>

          <div class="field" data-field="place">
            <label class="label" for="reg-place">Place</label>
            <div class="input-group">
              <span class="input-icon">${icon('map-pin', { size: 16 })}</span>
              <input class="input" id="reg-place" name="place" type="text" maxlength="100" placeholder="Town or city"
                     aria-describedby="reg-place-error">
            </div>
            ${fieldError('place')}
          </div>
        </div>
      </fieldset>

      <fieldset class="reg-section">
        <legend class="reg-section-title">Visit</legend>
        <div class="form-grid">
          <div class="field span-2" data-field="department">
            <label class="label" for="reg-department">Department</label>
            <div class="input-group reg-dept-group" style="${deptStyle(selected)}">
              <span class="reg-dept-swatch" aria-hidden="true">${icon(selected ? deptMeta(selected).icon : 'building', { size: 16 })}</span>
              <select class="select" id="reg-department" name="department" aria-describedby="reg-department-error">
                <option value="" ${selected ? '' : 'selected'}>Choose a department</option>
                ${depts.map(
                  (d) => html`<option value="${d.name}" ${d.name === selected ? 'selected' : ''}>${d.name} (${inr(d.consultation_fee)})</option>`,
                )}
              </select>
            </div>
            ${fieldError('department')}
          </div>

          <div class="field span-2">
            <div class="reg-priority">
              ${switchControl({
                name: 'emergency',
                id: 'reg-emergency',
                label: 'Emergency',
                hint: 'Moves the patient ahead of everyone waiting in this department. Use for urgent cases only.',
              })}
              <span class="reg-priority-flag">${icon('siren', { size: 14 })}Priority</span>
            </div>
          </div>
        </div>
      </fieldset>

      <div class="reg-pending" hidden></div>

      <footer class="reg-form-foot">
        <p class="reg-foot-note">
          ${icon('wallet', { size: 16 })}
          <span>Record the fee only once it is received. The slip doubles as the receipt.</span>
        </p>
        <div class="reg-foot-actions">
          <button type="button" class="btn btn-ghost" data-action="clear">Clear</button>
          <button type="submit" class="btn btn-secondary btn-lg reg-later" data-mode="later" title="Register now and collect the fee later from the patient panel">
            ${icon('clock', { size: 16 })}<span>Pay later</span>
          </button>
          <button type="submit" class="btn btn-primary btn-lg reg-submit" data-mode="pay">
            ${icon('wallet', { size: 18 })}<span class="reg-submit-label">Collect fee &amp; Register</span>
          </button>
        </div>
      </footer>
    </form>`;
}

function summaryEmptyView() {
  return html`
    <div class="card reg-summary is-empty">
      <header class="reg-summary-head">
        <h2 class="card-title">Visit summary</h2>
      </header>
      <div class="reg-summary-empty">
        <span class="reg-summary-empty-icon" aria-hidden="true">${icon('stethoscope', { size: 22 })}</span>
        <p class="reg-summary-empty-title">Choose a department</p>
        <p class="reg-summary-empty-text">The consultation fee, doctors on duty and the current wait show up here.</p>
      </div>
    </div>`;
}

/**
 * Department summary shell. Values are filled (and later tweened) in place by paintSummary(),
 * so switching department or toggling Emergency animates instead of re-rendering the card.
 */
function summaryCardView() {
  return html`
    <div class="card reg-summary" data-summary>
      <header class="reg-summary-head">
        <h2 class="card-title">Visit summary</h2>
        <span class="reg-live" data-sum="live"><span class="live-dot" aria-hidden="true"></span>Live</span>
      </header>

      <div class="reg-summary-dept">
        <span class="reg-summary-icon" data-sum="icon"></span>
        <div class="reg-summary-dept-text">
          <p class="reg-summary-dept-name" data-sum="name"></p>
          <p class="reg-summary-dept-sub"><span class="num" data-sum="avg"></span> min average consultation</p>
        </div>
      </div>

      <div class="reg-fee">
        <span class="reg-fee-label">Consultation fee</span>
        <span class="reg-fee-value num" data-sum="fee"></span>
      </div>

      <dl class="kv reg-kv">
        <div class="kv-row">
          <dt>${icon('users', { size: 15 })}Patients waiting now</dt>
          <dd><span class="num" data-sum="waiting"></span></dd>
        </div>
        <div class="kv-row">
          <dt>${icon('stethoscope', { size: 15 })}Doctors available</dt>
          <dd class="reg-docs" data-sum="docs-row"><span class="num" data-sum="docs"></span></dd>
        </div>
        <div class="kv-row">
          <dt>${icon('hourglass', { size: 15 })}Estimated wait if registered now</dt>
          <dd class="reg-wait">
            <span class="num reg-wait-est" data-sum="wait"></span>
            <span class="reg-wait-first" aria-hidden="true">Called first</span>
          </dd>
        </div>
      </dl>

      <div class="reg-notices">
        <div class="reg-collapse" data-notice="emergency" aria-hidden="true">
          <div><p class="notice notice-danger reg-summary-notice">${icon('siren', { size: 16 })}<span>Emergency patients are called before routine patients. Without priority the estimate would be <span data-sum="wait-plain"></span>.</span></p></div>
        </div>
        <div class="reg-collapse" data-notice="no-doctor" aria-hidden="true">
          <div><p class="notice notice-warning reg-summary-notice">${icon('alert-triangle', { size: 16 })}<span>No doctor is available in <span data-sum="name-inline"></span> right now. Waits may be longer than shown.</span></p></div>
        </div>
      </div>
    </div>`;
}

function summarySkeleton() {
  return html`<div class="card reg-summary"><header class="reg-summary-head"><h2 class="card-title">Visit summary</h2></header>${skeleton(5, { height: 14 })}</div>`;
}

/* --------------------------------------------------------------- view */

export default {
  id: 'register',
  title: 'Register Patient',
  subtitle: 'New walk-in registration and token',

  async mount(el, ctx) {
    el.innerHTML = html`
      <div class="page-grid reg-grid">
        <div class="reg-main">
          <div class="card">${skeleton(7, { height: 16 })}</div>
        </div>
        <aside class="is-sticky reg-aside" aria-label="Visit summary">${summarySkeleton()}</aside>
      </div>`;

    const main = $('.reg-main', el);
    const aside = $('.reg-aside', el);

    let depts = [];
    let lastDeptsAt = null;
    let form = null;
    let touched = new Set();
    let busy = false;
    /** Payment taken for a registration the server then rejected; reused on the next attempt. */
    let pendingPayment = null;
    let summaryDept = null; // department shown in the summary while the token card is on screen
    let shownTicket = null; // { patient, fee } of the slip on screen (to refresh an unpaid receipt)
    let swapTimer = 0;
    const cleanups = [];

    const initialDept = ctx.query.get('department') || '';

    /* ---------- loading ---------- */

    async function loadDepartments(force) {
      depts = await getDepartments(force);
      lastDeptsAt = new Date();
      return depts;
    }

    async function boot() {
      try {
        await loadDepartments(true);
      } catch (err) {
        if (!ctx.isActive()) return;
        main.innerHTML = errorState({ title: 'Couldn’t load departments', message: err.message });
        aside.innerHTML = '';
        $('[data-action="retry"]', main)?.addEventListener('click', () => {
          main.innerHTML = html`<div class="card">${skeleton(7, { height: 16 })}</div>`;
          aside.innerHTML = summarySkeleton();
          boot();
        });
        return;
      }
      if (!ctx.isActive()) return;
      const names = depts.map((d) => d.name);
      const match = names.find((n) => n.toLowerCase() === initialDept.toLowerCase()) || '';
      if (initialDept && !match) toast.warning(`“${initialDept}” is not a department here. Choose one from the list.`);
      renderForm(match);
      startSummaryPolling();
    }

    /* ---------- form ---------- */

    function renderForm(selected = '') {
      main.innerHTML = formView(depts, selected);
      form = $('form', main);
      touched = new Set();
      bindForm();
      updateDeptUi();
    }

    const current = () => depts.find((d) => d.name === form?.elements.department.value) || null;
    const isEmergency = () => !!form?.elements.emergency.checked;

    function readValue(name) {
      if (!form) return '';
      if (name === 'gender') return form.querySelector('input[name="gender"]:checked')?.value || '';
      return form.elements[name]?.value ?? '';
    }

    function setFieldError(name, message) {
      const field = form.querySelector(`[data-field="${name}"]`);
      const err = form.querySelector(`[data-error-for="${name}"]`);
      if (!field || !err) return;
      field.classList.toggle('has-error', !!message);
      const prev = err.dataset.msg || '';
      if (message !== prev) {
        err.innerHTML = message ? html`${icon('alert-circle', { size: 13 })}<span>${message}</span>` : '';
        err.dataset.msg = message || '';
      }
      if (message && !prev) restartAnimation(err, 'reg-error-in'); // fade in once, not on every keystroke
      const control = name === 'gender' ? field.querySelector('.segmented') : form.elements[name];
      if (control && control.setAttribute) {
        if (message) control.setAttribute('aria-invalid', 'true');
        else control.removeAttribute('aria-invalid');
      }
    }

    function restartAnimation(node, cls) {
      if (!node || reducedMotion()) return;
      node.classList.remove(cls);
      void node.offsetWidth;
      node.classList.add(cls);
      node.addEventListener('animationend', () => node.classList.remove(cls), { once: true });
    }

    /** Short horizontal shake on the first invalid field after a failed submit, then focus it. */
    function nudgeField(name) {
      const field = form?.querySelector(`[data-field="${name}"]`);
      if (!field) return;
      restartAnimation(field.querySelector('.segmented, .input-group, .input, .select'), 'reg-shake');
      const target = name === 'gender' ? form.querySelector('input[name="gender"]') : form.elements[name];
      target?.focus?.();
    }

    function validateField(name) {
      const value = readValue(name);
      const msg = name === 'department' ? validators.department(value, depts.map((d) => d.name)) : validators[name](value);
      setFieldError(name, msg);
      return msg;
    }

    function updateDeptUi() {
      const dept = current();
      const group = $('.reg-dept-group', form);
      group.setAttribute('style', deptStyle(dept?.name || ''));
      group.classList.toggle('has-dept', !!dept);
      $('.reg-dept-swatch', form).innerHTML = icon(dept ? deptMeta(dept.name).icon : 'building', { size: 16 });
      const label = $('.reg-submit-label', form);
      const held = pendingPayment && dept && pendingPayment.amount === dept.consultation_fee;
      label.textContent = held ? 'Register (fee received)' : dept ? `Collect ${inr(dept.consultation_fee)} & Register` : 'Collect fee & Register';
      // Money already taken for this attempt: registering unpaid would lose track of it.
      $('.reg-later', form).disabled = busy || !!held;
      $('.reg-priority', form).classList.toggle('is-on', isEmergency());
      paintSummary();
      renderPending();
    }

    /** Set a number in the summary: instant when the card is new, tweened afterwards. */
    function setSummaryNum(node, value, format, { fresh, flash }) {
      if (!node) return;
      if (value == null || Number.isNaN(Number(value))) {
        delete node.dataset.motionValue;
        node.textContent = format(null);
        return;
      }
      if (fresh) {
        node.dataset.motionValue = String(value);
        node.textContent = format(value);
        return;
      }
      if (animateNumber(node, value, { format, duration: 500 }) && flash) flashChange(node);
    }

    function enterNode(node) {
      restartAnimation(node, 'reg-enter');
    }

    /**
     * Paint the visit summary for the form's department (or, while the token card is shown, the
     * department the patient joined). `fromPoll` flashes values that changed on a live refresh.
     */
    function paintSummary({ fromPoll = false } = {}) {
      const dept = form ? current() : depts.find((d) => d.name === summaryDept) || null;
      const emergency = form ? isEmergency() : false;

      if (!dept) {
        if (!aside.querySelector('.reg-summary.is-empty')) {
          aside.innerHTML = summaryEmptyView();
          enterNode(aside.firstElementChild);
        }
        return;
      }

      let card = aside.querySelector('[data-summary]');
      const fresh = !card;
      if (fresh) {
        aside.innerHTML = summaryCardView();
        card = aside.querySelector('[data-summary]');
        enterNode(card); // crossfade in from the empty state / skeleton
      }
      const q = (k) => card.querySelector(`[data-sum="${k}"]`);

      if (card.dataset.dept !== dept.name) {
        card.dataset.dept = dept.name;
        card.setAttribute('style', deptStyle(dept.name));
        q('icon').innerHTML = deptIcon(dept.name, { size: 44 });
        q('name').textContent = dept.name;
        q('name-inline').textContent = dept.name;
      }
      q('live').title = lastDeptsAt ? `Updated ${lastDeptsAt.toLocaleTimeString()}` : '';

      const opts = { fresh, flash: fromPoll };
      const total = dept.doctors_total ?? 0;
      const docsOk = dept.doctors_available > 0;
      setSummaryNum(q('avg'), dept.avg_service_time, (n) => (n == null ? '—' : String(Math.round(n))), opts);
      setSummaryNum(q('fee'), dept.consultation_fee, inr, opts);
      setSummaryNum(q('waiting'), dept.waiting ?? 0, (n) => String(Math.round(n ?? 0)), opts);
      setSummaryNum(q('docs'), dept.doctors_available, (n) => `${n == null ? '—' : Math.round(n)} of ${total}`, opts);
      setSummaryNum(q('wait'), dept.estimated_wait_new_min, formatMinutes, opts);
      q('wait-plain').textContent = formatMinutes(dept.estimated_wait_new_min);
      q('docs-row').classList.toggle('text-danger', !docsOk);

      // Emergency: the estimate gives way to "Called first" and the notice slides open (CSS transitions)
      card.classList.toggle('is-emergency', emergency);
      q('wait').setAttribute('aria-hidden', String(emergency));
      card.querySelector('.reg-wait-first').setAttribute('aria-hidden', String(!emergency));
      const openNotice = emergency ? 'emergency' : !docsOk ? 'no-doctor' : '';
      card.querySelectorAll('[data-notice]').forEach((n) => {
        const open = n.dataset.notice === openNotice;
        n.classList.toggle('is-open', open);
        n.setAttribute('aria-hidden', String(!open));
      });
    }

    function renderPending() {
      const box = $('.reg-pending', form);
      if (!pendingPayment) {
        box.hidden = true;
        box.innerHTML = '';
        return;
      }
      const dept = current();
      const p = pendingPayment;
      const reusable = !dept || p.amount === dept.consultation_fee;
      const how = methodLabel(p.payment.method);
      const ref = p.payment.reference || p.payment.razorpay_payment_id || '';
      box.hidden = false;
      box.innerHTML = reusable
        ? html`<p class="notice notice-success">${icon('check-circle', { size: 16 })}<span>${inr(p.amount)} received by ${how}${ref ? html` (<span class="mono">${ref}</span>)` : ''}, not saved yet. Fix the details above and register. The patient won’t be asked to pay again.</span></p>`
        : html`<p class="notice notice-warning">${icon('alert-triangle', { size: 16 })}<span>The ${inr(p.amount)} received by ${how} doesn’t match this department’s fee, so a new payment will be collected. ${p.payment.method === 'online' ? 'Refund the online payment from the Razorpay dashboard.' : `Return the ${inr(p.amount)} to the patient.`}</span></p>`;
    }

    function bindForm() {
      form.addEventListener('focusout', (e) => {
        const name = e.target?.name;
        if (!name || !FIELD_ORDER.includes(name)) return;
        // only validate once focus leaves the whole radio group
        if (name === 'gender' && e.relatedTarget?.name === 'gender') return;
        if (!String(readValue(name)).trim() && !touched.has(name)) return; // don't nag on a pass-through tab
        touched.add(name);
        validateField(name);
      });

      form.addEventListener('input', (e) => {
        const name = e.target?.name;
        if (name && touched.has(name)) validateField(name);
      });

      form.addEventListener('change', (e) => {
        const name = e.target?.name;
        if (name === 'department') {
          touched.add('department');
          validateField('department');
          ctx.setQuery({ department: e.target.value || null });
          updateDeptUi();
          refreshDepartments(); // live counts for the newly picked department
        } else if (name === 'emergency') {
          updateDeptUi();
        } else if (name === 'gender') {
          touched.add('gender');
          validateField('gender');
        }
      });

      form.addEventListener('click', (e) => {
        if (e.target.closest('[data-action="clear"]')) {
          resetForm({ keepDepartment: false });
        }
      });

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        // Enter in a field means the main action (collect + register), never "pay later".
        submit(e.submitter?.dataset.mode === 'later' ? 'later' : 'pay', e.submitter);
      });
    }

    function resetForm({ keepDepartment = true } = {}) {
      const dept = keepDepartment ? form?.elements.department.value || '' : '';
      renderForm(dept);
      if (!keepDepartment) ctx.setQuery({ department: null });
      $('#reg-name', main)?.focus();
    }

    /* ---------- submit ---------- */

    async function submit(mode = 'pay', submitter = null) {
      if (busy) return;
      const errors = FIELD_ORDER.map((n) => [n, validateField(n)]).filter(([, m]) => m);
      FIELD_ORDER.forEach((n) => touched.add(n));
      if (errors.length) {
        nudgeField(errors[0][0]);
        toast.warning(errors.length === 1 ? errors[0][1] : `Check the ${errors.length} highlighted fields.`, { title: 'Some details need attention' });
        return;
      }

      const dept = current();
      const body = {
        name: readValue('name').trim(),
        age: Number(readValue('age')),
        gender: readValue('gender'),
        mobile: cleanMobile(readValue('mobile').trim()),
        place: readValue('place').trim(),
        department: dept.name,
        priority: isEmergency() ? 'Emergency' : 'Normal',
      };

      const btn = submitter && submitter.dataset.mode ? submitter : $('.reg-submit', form);
      const buttons = [$('.reg-submit', form), $('.reg-later', form)];
      busy = true;
      btn.setAttribute('aria-busy', 'true');
      buttons.forEach((b) => {
        b.disabled = true;
      });

      try {
        let held = pendingPayment && pendingPayment.amount === dept.consultation_fee ? pendingPayment : null;
        let payment = null;
        if (mode === 'pay') {
          payment = held?.payment || null;
          if (!payment) {
            payment = await collectPayment({
              purpose: 'registration',
              amount: dept.consultation_fee,
              name: body.name,
              mobile: body.mobile,
              context: { department: dept.name },
            });
            if (!ctx.isActive()) return;
            if (!payment) return; // cancelled: leave the form exactly as it is
            held = { payment, amount: dept.consultation_fee, department: dept.name };
          }
        }

        let patient;
        try {
          patient = await api.patients.register({ ...body, payment });
        } catch (err) {
          if (!ctx.isActive()) return;
          // An online payment the server refused can't be reused; counter money stays held.
          const rejectedPayment = (err.status === 400 && /payment/i.test(err.message)) || (payment?.method === 'online' && err.status === 503);
          pendingPayment = payment && !rejectedPayment ? held : null;
          showServerError(err);
          updateDeptUi();
          return;
        }
        if (!ctx.isActive()) return;

        pendingPayment = null;
        const where = `${patient.name} is ${patient.queue_position ? `#${patient.queue_position} in` : 'in'} the ${patient.department} queue.`;
        if (payment) toast.success(where, { title: `Token ${patient.token} issued` });
        else toast.warning(`${where} Fee of ${inr(dept.consultation_fee)} is still due.`, { title: `Token ${patient.token} issued, unpaid` });
        emit('data:changed', { source: 'register' });
        showTicket(patient, dept);
      } finally {
        busy = false;
        buttons.forEach((b) => {
          if (b.isConnected) b.disabled = false;
        });
        if (btn.isConnected) btn.removeAttribute('aria-busy');
        if (form && ctx.isActive()) updateDeptUi();
      }
    }

    function showServerError(err) {
      if (err.status === 422) {
        const map = fieldErrorsFromDetail(err.details);
        const fields = Object.keys(map);
        fields.forEach((f) => setFieldError(f, map[f]));
        const firstBad = FIELD_ORDER.find((f) => fields.includes(f));
        if (firstBad) nudgeField(firstBad);
        toast.error(fields.length ? 'The server rejected some details. Fix the highlighted fields and try again.' : err.message, {
          title: 'Registration not saved',
        });
      } else if (err.status === 400 && /payment/i.test(err.message)) {
        toast.error(`${err.message}. Nothing was recorded; collect the fee again.`, { title: 'Registration not saved' });
      } else if (err.status === 400) {
        if (/department/i.test(err.message)) {
          setFieldError('department', err.message);
          nudgeField('department');
        }
        toast.error(err.message, { title: 'Registration not saved' });
      } else {
        toast.error(err.message, { title: 'Registration not saved' });
      }
    }

    function showTicket(patient, dept = null) {
      const leaving = form;
      shownTicket = { patient, fee: dept?.consultation_fee ?? null };
      form = null;
      // summary keeps showing the department the patient joined
      summaryDept = patient.department;
      paintSummary();

      const swap = () => {
        if (!ctx.isActive()) return;
        main.innerHTML = ticketView(patient, { fee: dept?.consultation_fee }); // CSS: card fades in, ticket rises, the check pops, one sheen sweeps
        alignNotches(main);
        // The token rolls in like the display board's split-flap, as the ticket settles.
        splitFlap($('.reg-ticket-token', main), patient.token, {
          from: '',
          delay: 260,
          line: 'color-mix(in srgb, currentColor 22%, var(--surface))',
        });
        bindTicketTilt(main);
        $('.reg-result-title', main)?.focus({ preventScroll: true });
        if (main.getBoundingClientRect().top < 0) main.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
        main.querySelector('[data-action="print"]').addEventListener('click', () => window.print());
        main.querySelector('[data-action="another"]').addEventListener('click', () => {
          shownTicket = null;
          renderForm(patient.department);
          enterNode($('form', main));
          $('#reg-name', main)?.focus();
        });
      };

      // the form steps back first (160 ms) so the swap reads as one deliberate transition
      if (!leaving || reducedMotion()) {
        swap();
        return;
      }
      leaving.inert = true;
      leaving.classList.add('reg-form-leave');
      clearTimeout(swapTimer);
      swapTimer = setTimeout(swap, 160);
    }

    /* ---------- live summary ---------- */

    async function refreshDepartments() {
      try {
        await loadDepartments(true);
      } catch {
        return; // keep the last good numbers; the shell's health badge shows the outage
      }
      if (!ctx.isActive()) return;
      if (form || summaryDept) paintSummary({ fromPoll: true });
    }

    /** A "pay later" slip on screen whose fee was just collected (patient drawer): show the receipt. */
    async function refreshShownReceipt() {
      const t = shownTicket;
      if (!t || t.patient.payment_id) return;
      let fresh;
      try {
        fresh = await api.patients.get(t.patient.token);
      } catch {
        return;
      }
      if (!ctx.isActive() || shownTicket !== t || !fresh.payment_id) return;
      t.patient = fresh;
      const box = main.querySelector('.reg-receipt');
      if (box) box.outerHTML = String(receiptHtml(fresh, t.fee));
      alignNotches(main);
    }

    function startSummaryPolling() {
      const poller = createPoller(refreshDepartments, POLL.dashboard, { immediate: false });
      poller.start();
      cleanups.push(() => poller.stop());
      cleanups.push(on('data:changed', () => {
        poller.refresh();
        refreshShownReceipt();
      }));
    }

    cleanups.push(() => clearTimeout(swapTimer));
    const onResize = () => alignNotches(main);
    window.addEventListener('resize', onResize);
    cleanups.push(() => window.removeEventListener('resize', onResize));

    await boot();

    return () => cleanups.forEach((fn) => fn());
  },
};
