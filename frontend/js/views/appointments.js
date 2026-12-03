/**
 * Appointments — booking form (pay now or later) and the day's schedule with row actions.
 * Route: #/appointments   (optional ?department=)
 */
import { html, inr, formatTime, formatDate, todayISO, plural, parseISO, debounce } from '../core/utils.js';
import { api } from '../core/api.js';
import { can } from '../core/session.js';
import { getDepartments, on, emit } from '../core/store.js';
import { createPoller } from '../core/poller.js';
import { collectPayment, methodLabel } from '../core/payment.js';
import { DEPARTMENTS, deptMeta } from '../core/departments.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';
import { confirmDialog } from '../components/modal.js';
import { deptChip, deptIcon, emptyState, errorState, skeleton, statusBadge } from '../components/ui.js';
import { animateNumber, flashChange, reducedMotion, slidingMarker, stagger } from '../core/motion.js';

const SOURCE = 'appointments';
const STATUSES = ['Scheduled', 'Confirmed', 'Completed', 'Cancelled'];
const LIST_POLL_MS = 30000;
const MOBILE_RE = /^\+?\d{10,15}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Quick slots: a morning and an afternoon session, every 30 minutes, lunch break 13:00–13:30. */
const SLOT_GROUPS = [
  { label: 'Morning', slots: ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30', '12:00', '12:30'] },
  { label: 'Afternoon', slots: ['13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00'] },
];

const pad = (n) => String(n).padStart(2, '0');
const cleanMobile = (v) => String(v || '').replace(/[\s\-()[\]]/g, '');
const nowHM = () => {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
function addDaysISO(iso, days) {
  const d = parseISO(iso) || new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function longDate(iso) {
  const d = parseISO(iso);
  if (!d) return '—';
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}
function dayWord(iso) {
  const today = todayISO();
  if (iso === today) return 'today';
  if (iso === addDaysISO(today, 1)) return 'tomorrow';
  if (iso === addDaysISO(today, -1)) return 'yesterday';
  return `on ${formatDate(iso)}`;
}

/** Counter reference or Razorpay payment id of a Payment object, for notices. */
const refOf = (p) => (p && (p.reference || p.razorpay_payment_id)) || '';

/* ===================================================================== view */

export default {
  id: 'appointments',
  title: 'Appointments',
  subtitle: 'Book and manage appointments',

  async mount(el, ctx) {
    const qDept = ctx.query.get('department');
    const today = todayISO();
    const state = {
      depts: [],
      doctors: [],
      dept: DEPARTMENTS.some((d) => d.name === qDept) ? qDept : '',
      doctorId: '',
      date: today,
      time: '',
      dayRows: [], // appointments of the form's department + date (for "booked" markers)
      submitted: false,
      heldPayment: null, // { payment, amount }: money received but booking failed, reused on the next attempt
      list: { date: today, status: 'All', dept: '', rows: null, error: null, seq: 0 },
      highlightId: null,
    };
    /* motion bookkeeping for the schedule */
    let listEntrance = 35; // stagger step for the next list render: 35 first load, 25 after a filter change, 0 = none
    let listSig = ''; // what the table currently shows; an identical poll result is not re-rendered
    let shownStatus = new Map(); // id → status as last shown, to flash badges that changed
    let lastFee = null; // fee shown before a department change, so the amount tweens
    /** appointment id → Payment object received at the desk whose confirm-payment failed (retry as-is). */
    const rowHeld = new Map();

    el.innerHTML = html`<div class="page-grid is-aside-left appt-layout${can('appointments.create') ? '' : ' is-readonly'}">
        <section class="card appt-book" aria-labelledby="appt-book-title">
          <header class="appt-book-head">
            <span class="appt-book-icon" aria-hidden="true">${icon('calendar-plus', { size: 20 })}</span>
            <div>
              <h2 class="card-title" id="appt-book-title">Book an appointment</h2>
              <p class="card-sub">Pay now to confirm, or collect the fee at the visit.</p>
            </div>
          </header>

          <form class="appt-form" novalidate data-form>
            <div data-form-notice></div>

            <div class="form-grid">
              <div class="field" data-field="patient_name">
                <label class="label" for="appt-name">Patient name <span class="req" aria-hidden="true">*</span></label>
                <input class="input" id="appt-name" name="patient_name" aria-required="true" maxlength="100" autocomplete="off" placeholder="Kunal Patil">
                <p class="error-text" data-error></p>
              </div>
              <div class="field" data-field="mobile">
                <label class="label" for="appt-mobile">Mobile <span class="req" aria-hidden="true">*</span></label>
                <input class="input" id="appt-mobile" name="mobile" aria-required="true" type="tel" inputmode="tel" maxlength="20" autocomplete="off" placeholder="98220 12345">
                <p class="error-text" data-error></p>
              </div>

              <div class="field span-2" data-field="department">
                <label class="label" for="appt-dept">Department <span class="req" aria-hidden="true">*</span></label>
                <select class="select" id="appt-dept" name="department" aria-required="true" data-dept-select>
                  <option value="" disabled ${state.dept ? '' : 'selected'}>Choose a department</option>
                  ${DEPARTMENTS.map((d) => html`<option value="${d.name}" ${state.dept === d.name ? 'selected' : ''}>${d.name}</option>`)}
                </select>
                <p class="error-text" data-error></p>
              </div>

              <div class="field span-2" data-field="doctor_id">
                <label class="label" for="appt-doctor">Doctor</label>
                <select class="select" id="appt-doctor" name="doctor_id" data-doctor-select></select>
                <p class="hint appt-doctor-hint" data-doctor-hint></p>
                <p class="error-text" data-error></p>
              </div>

              <div class="field" data-field="date">
                <label class="label" for="appt-date">Date <span class="req" aria-hidden="true">*</span></label>
                <input class="input" id="appt-date" name="date" aria-required="true" type="date" min="${today}" value="${today}" data-date>
                <p class="error-text" data-error></p>
              </div>
              <div class="field" data-field="time">
                <label class="label" for="appt-time">Time <span class="req" aria-hidden="true">*</span></label>
                <input class="input" id="appt-time" name="time" aria-required="true" type="time" step="300" data-time>
                <p class="error-text" data-error></p>
              </div>

              <div class="span-2 appt-slots" data-slots aria-label="Quick time slots"></div>

              <div class="field span-2" data-field="reason">
                <div class="row row-between">
                  <label class="label" for="appt-reason">Reason for visit <span class="optional">(optional)</span></label>
                  <span class="appt-counter num" data-counter>0/200</span>
                </div>
                <textarea class="textarea" id="appt-reason" name="reason" rows="2" maxlength="200" placeholder="Follow-up after ECG" data-reason></textarea>
                <p class="error-text" data-error></p>
              </div>
            </div>

            <div class="appt-fee" data-fee></div>

            <div class="appt-submit">
              <button type="submit" class="btn btn-primary btn-lg btn-block" data-mode="pay" data-pay-btn>
                ${icon('wallet', { size: 18 })}<span data-pay-label>Collect fee &amp; Book</span>
              </button>
              <button type="submit" class="btn btn-secondary btn-block" data-mode="later" data-later-btn>
                ${icon('clock', { size: 16 })}<span>Book, pay later</span>
              </button>
              <p class="appt-submit-hint">${icon('info', { size: 13 })}<span>Unpaid bookings stay <strong>Scheduled</strong> until the fee is collected. Collect it from the schedule when the patient pays.</span></p>
            </div>
          </form>
        </section>

        <section class="card is-flush appt-list" aria-labelledby="appt-list-title">
          <header class="appt-list-head">
            <div class="appt-list-heading">
              <h2 class="card-title" id="appt-list-title">Schedule</h2>
              <p class="card-sub" data-list-sub>${longDate(today)}</p>
            </div>
            <div class="appt-list-controls">
              <div class="segmented segmented-sm appt-quickdays" role="radiogroup" aria-label="Quick date">
                <label class="segmented-item"><input type="radio" name="appt-quickday" value="today" data-quickday><span>Today</span></label>
                <label class="segmented-item"><input type="radio" name="appt-quickday" value="tomorrow" data-quickday><span>Tomorrow</span></label>
              </div>
              <input class="input input-sm appt-list-date" type="date" value="${today}" aria-label="Schedule date" data-list-date>
              <select class="select select-sm appt-list-dept" aria-label="Filter by department" data-list-dept>
                <option value="">All departments</option>
                ${DEPARTMENTS.map((d) => html`<option value="${d.name}">${d.name}</option>`)}
              </select>
            </div>
          </header>
          <div class="tabs appt-tabs" role="tablist" aria-label="Filter by status" data-tabs></div>
          <div class="appt-list-body" role="tabpanel" aria-labelledby="appt-list-title" data-list>${skeleton(5)}</div>
          <footer class="appt-list-foot" data-list-foot hidden></footer>
        </section>
      </div>`;

    /* ----------------------------------------------------------- refs */
    const $ = (sel) => el.querySelector(sel);
    const form = $('[data-form]');
    const $deptSel = $('[data-dept-select]');
    const $docSel = $('[data-doctor-select]');
    const $docHint = $('[data-doctor-hint]');
    const $date = $('[data-date]');
    const $time = $('[data-time]');
    const $slots = $('[data-slots]');
    const $reason = $('[data-reason]');
    const $counter = $('[data-counter]');
    const $fee = $('[data-fee]');
    const $payBtn = $('[data-pay-btn]');
    const $payLabel = $('[data-pay-label]');
    const $laterBtn = $('[data-later-btn]');
    const $notice = $('[data-form-notice]');
    const $list = $('[data-list]');
    const $tabs = $('[data-tabs]');
    const $listSub = $('[data-list-sub]');
    const $listFoot = $('[data-list-foot]');
    const $listDate = $('[data-list-date]');
    const $listDept = $('[data-list-dept]');

    const deptInfo = (name = state.dept) => state.depts.find((d) => d.name === name) || null;
    const deptDoctors = () => state.doctors.filter((d) => d.department === state.dept);
    const selectedDoctor = () => state.doctors.find((d) => String(d.id) === String(state.doctorId)) || null;

    /* ======================================================= form render */

    function renderDoctorOptions() {
      if (!state.dept) {
        $docSel.innerHTML = html`<option value="">Choose a department first</option>`;
        $docSel.disabled = true;
        $docHint.textContent = '';
        return;
      }
      const docs = deptDoctors();
      if (state.doctorId && !docs.some((d) => String(d.id) === String(state.doctorId))) state.doctorId = '';
      const availableCount = docs.filter((d) => d.available).length;
      $docSel.disabled = false;
      $docSel.innerHTML = html`
        <option value="" ${state.doctorId ? '' : 'selected'}>Any available doctor${docs.length ? ` (${availableCount} of ${docs.length} on duty)` : ''}</option>
        ${docs.map(
          (d) => html`<option value="${d.id}" ${String(d.id) === String(state.doctorId) ? 'selected' : ''}>${d.name} (${d.available ? 'available' : 'off duty'})</option>`,
        )}`;
      renderDoctorHint();
    }

    function renderDoctorHint() {
      const doc = selectedDoctor();
      $docHint.classList.remove('is-warning');
      if (doc) {
        if (!doc.available) {
          $docHint.classList.add('is-warning');
          $docHint.innerHTML = html`${icon('alert-triangle', { size: 13 })}<span>${doc.name} is off duty right now. You can still book a later visit.</span>`;
        } else {
          $docHint.innerHTML = html`${icon('check-circle', { size: 13 })}<span>${doc.name} is on duty.</span>`;
        }
        return;
      }
      const docs = deptDoctors();
      const first = docs.find((d) => d.available);
      if (first) $docHint.innerHTML = html`${icon('info', { size: 13 })}<span>The first available doctor is assigned, currently ${first.name}.</span>`;
      else if (docs.length) {
        $docHint.classList.add('is-warning');
        $docHint.innerHTML = html`${icon('alert-triangle', { size: 13 })}<span>No doctor is on duty in ${state.dept} right now. A doctor from the department is assigned.</span>`;
      } else $docHint.textContent = '';
    }

    function bookedMap() {
      const map = new Map();
      state.dayRows
        .filter((r) => r.status !== 'Cancelled' && (!state.doctorId || String(r.doctor_id) === String(state.doctorId)))
        .forEach((r) => map.set(r.time, (map.get(r.time) || 0) + 1));
      return map;
    }

    function renderSlots() {
      const isToday = state.date === todayISO();
      const now = nowHM();
      const booked = bookedMap();
      const who = selectedDoctor()?.name || state.dept || '';
      const allPast = isToday && SLOT_GROUPS.every((g) => g.slots.every((s) => s < now));
      $slots.innerHTML = html`
        ${SLOT_GROUPS.map(
          (g) => html`<div class="appt-slot-group">
            <p class="appt-slot-label">${g.label}</p>
            <div class="appt-slot-grid">
              ${g.slots.map((s) => {
                const past = isToday && s < now;
                const count = booked.get(s) || 0;
                const label = `${formatTime(s)}${past ? ', past' : ''}${count ? `, ${count} already booked${who ? ` for ${who}` : ''}` : ''}`;
                return html`<button type="button" class="appt-slot${count ? ' is-booked' : ''}" data-slot="${s}"
                    aria-pressed="${String(state.time === s)}" aria-label="${label}" title="${count ? `${plural(count, 'booking')} at ${formatTime(s)}` : formatTime(s)}" ${past ? 'disabled' : ''}>${formatTime(s)}</button>`;
              })}
            </div>
          </div>`,
        )}
        ${allPast ? html`<p class="appt-slot-note">Today’s quick slots are over. Type a time, or pick tomorrow.</p>` : ''}`;
    }

    function renderFee() {
      const d = deptInfo();
      const doc = selectedDoctor();
      if (!state.dept) {
        $fee.innerHTML = html`<div class="appt-fee-empty">${icon('indian-rupee', { size: 16 })}<span>Choose a department to see the appointment fee.</span></div>`;
      } else {
        $fee.innerHTML = html`
          ${deptIcon(state.dept, { size: 40 })}
          <div class="appt-fee-text">
            <p class="appt-fee-label">Appointment fee</p>
            <p class="appt-fee-meta">${state.dept}${doc ? `, ${doc.name}` : ''}</p>
          </div>
          <p class="appt-fee-amount num" data-fee-amount>${d ? inr(d.appointment_fee) : '—'}</p>`;
        const amount = $fee.querySelector('[data-fee-amount]');
        if (d && lastFee != null) {
          amount.dataset.motionValue = String(lastFee);
          amount.textContent = inr(lastFee);
          animateNumber(amount, d.appointment_fee, { format: inr, duration: 500 });
        } else if (d) {
          amount.dataset.motionValue = String(d.appointment_fee);
        }
      }
      lastFee = state.dept && deptInfo() ? deptInfo().appointment_fee : null;
      $fee.classList.toggle('is-empty', !state.dept);
      $fee.setAttribute('style', state.dept ? `--dept: ${deptMeta(state.dept).color}` : '');
      renderButtons();
    }

    function renderButtons() {
      const d = deptInfo();
      if (state.heldPayment) {
        $payLabel.textContent = `Book with ${inr(state.heldPayment.amount)} received`;
        $laterBtn.disabled = true;
      } else {
        $payLabel.textContent = d ? `Collect ${inr(d.appointment_fee)} & Book` : 'Collect fee & Book';
        $laterBtn.disabled = false;
      }
    }

    function renderNotice(content = null) {
      if (state.heldPayment && !content) {
        const p = state.heldPayment;
        $notice.innerHTML = html`<div class="notice notice-warning appt-notice" role="status">
            ${icon('wallet', { size: 16 })}
            <div class="appt-notice-body">
              <p><strong>${inr(p.amount)} received by ${methodLabel(p.payment.method)}</strong>${refOf(p.payment) ? html` (<span class="mono">${refOf(p.payment)}</span>)` : ''} but the appointment is not booked yet.
              Fix the details and book again; the patient is not asked to pay twice.</p>
              <button type="button" class="btn btn-ghost btn-sm appt-notice-btn" data-action="drop-payment">Discard this payment</button>
            </div>
          </div>`;
        return;
      }
      $notice.innerHTML = content || '';
    }

    function updateCounter() {
      const n = $reason.value.length;
      $counter.textContent = `${n}/200`;
      $counter.classList.toggle('is-near', n >= 180);
    }

    /* ===================================================== validation */

    function readForm() {
      const fd = new FormData(form);
      return {
        patient_name: String(fd.get('patient_name') || '').trim(),
        mobile: cleanMobile(fd.get('mobile')),
        department: state.dept,
        doctor_id: state.doctorId ? Number(state.doctorId) : null,
        date: $date.value,
        time: $time.value,
        reason: String(fd.get('reason') || '').trim() || null,
      };
    }

    function validate(body) {
      const e = {};
      if (body.patient_name.length < 2) e.patient_name = 'Enter the patient’s name (at least 2 letters).';
      else if (body.patient_name.length > 100) e.patient_name = 'Keep the name under 100 characters.';
      if (!body.mobile) e.mobile = 'Enter a mobile number.';
      else if (!MOBILE_RE.test(body.mobile)) e.mobile = 'Use 10 to 15 digits, optionally starting with +.';
      if (!body.department) e.department = 'Choose a department.';
      if (!body.date) e.date = 'Choose a date.';
      else if (body.date < todayISO()) e.date = 'Pick today or a later date.';
      if (!body.time) e.time = 'Choose a time or tap a slot.';
      else if (!TIME_RE.test(body.time)) e.time = 'Use a time like 10:30.';
      else if (body.date === todayISO() && body.time < nowHM()) e.time = 'That time has passed. Pick a later one.';
      if (body.reason && body.reason.length > 200) e.reason = 'Keep the reason under 200 characters.';
      return e;
    }

    function showErrors(errors) {
      form.querySelectorAll('[data-field]').forEach((f) => {
        const msg = errors[f.dataset.field] || '';
        f.classList.toggle('has-error', !!msg);
        const err = f.querySelector('[data-error]');
        if (err) err.textContent = msg;
        f.querySelector('input, select, textarea')?.setAttribute('aria-invalid', msg ? 'true' : 'false');
      });
    }

    function revalidate() {
      if (state.submitted) showErrors(validate(readForm()));
    }

    /** Map a server 400/422 onto fields where we can; the message is always shown in the notice too. */
    function serverFieldErrors(err) {
      const out = {};
      if (Array.isArray(err.details)) {
        err.details.forEach((d) => {
          const field = (d.loc || []).filter((p) => !['body', 'query', 'path'].includes(p))[0];
          if (field) out[field] = String(d.msg || 'Invalid value').replace(/^Value error,\s*/i, '');
        });
      } else {
        const m = String(err.message || '').toLowerCase();
        if (m.includes('doctor')) out.doctor_id = err.message;
        else if (m.includes('date')) out.date = err.message;
        else if (m.includes('department')) out.department = err.message;
      }
      return out;
    }

    /* ======================================================= submit */

    function setFormBusy(btn, busy) {
      [$payBtn, $laterBtn].forEach((b) => {
        b.disabled = busy || (b === $laterBtn && !!state.heldPayment);
      });
      if (busy) btn.setAttribute('aria-busy', 'true');
      else btn.removeAttribute('aria-busy');
    }

    function resetAfterBooking() {
      form.querySelector('[name="patient_name"]').value = '';
      form.querySelector('[name="mobile"]').value = '';
      $reason.value = '';
      $time.value = '';
      state.time = '';
      state.submitted = false;
      updateCounter();
      showErrors({});
      renderSlots();
    }

    async function onBooked(appt, paid) {
      toast.success(
        `${appt.patient_name}, ${dayWord(appt.date)} at ${formatTime(appt.time)}${appt.doctor_name ? ` with ${appt.doctor_name}` : ''}.`,
        { title: paid ? 'Appointment confirmed' : 'Appointment booked' },
      );
      state.heldPayment = null;
      renderNotice();
      renderButtons();
      resetAfterBooking();
      // bring the new booking into view in the schedule
      state.highlightId = appt.id;
      if (state.list.date !== appt.date) filterChanged();
      state.list.date = appt.date;
      $listDate.value = appt.date;
      if (state.list.status !== 'All' && state.list.status !== appt.status) {
        state.list.status = 'All';
        listEntrance = 25;
      }
      if (state.list.dept && state.list.dept !== appt.department) {
        state.list.dept = '';
        $listDept.value = '';
        filterChanged();
      }
      syncQuickDays();
      emit('data:changed', { source: SOURCE });
    }

    async function submit(mode, btn) {
      state.submitted = true;
      const body = readForm();
      const errors = validate(body);
      showErrors(errors);
      const firstBad = Object.keys(errors)[0];
      if (firstBad) {
        form.querySelector(`[data-field="${firstBad}"] input, [data-field="${firstBad}"] select, [data-field="${firstBad}"] textarea`)?.focus();
        return;
      }
      if (mode === 'pay' && !state.heldPayment && !deptInfo()) {
        toast.error('The appointment fee hasn’t loaded yet. Check the server connection and try again.', { title: 'Fee unavailable' });
        loadReference();
        return;
      }
      if (!state.heldPayment) renderNotice('');
      setFormBusy(btn, true);
      try {
        let payment = null;
        let held = null;
        if (mode === 'pay') {
          held = state.heldPayment;
          payment = held?.payment || null;
          if (!payment) {
            const fee = deptInfo()?.appointment_fee;
            // Not booked yet, so no appointment id: the sheet offers counter methods only.
            payment = await collectPayment({
              purpose: 'appointment',
              amount: fee,
              name: body.patient_name,
              mobile: body.mobile,
              context: { department: body.department },
            });
            if (!ctx.isActive()) return;
            if (!payment) return; // cancelled: keep the form as it is
            held = { payment, amount: fee };
          }
        }
        try {
          const appt = await api.appointments.create({ ...body, payment });
          if (!ctx.isActive()) return;
          await onBooked(appt, !!payment);
        } catch (err) {
          if (!ctx.isActive()) return;
          if (payment) state.heldPayment = held;
          const fieldErrs = serverFieldErrors(err);
          if (Object.keys(fieldErrs).length) showErrors(fieldErrs);
          if (state.heldPayment) {
            renderNotice();
            toast.error(err.message, { title: 'Payment received, booking failed' });
          } else {
            renderNotice(html`<div class="notice notice-danger appt-notice" role="alert">${icon('alert-circle', { size: 16 })}<span>${err.message}</span></div>`);
            toast.error(err.message, { title: 'Appointment not booked' });
          }
          renderButtons();
        }
      } finally {
        if (ctx.isActive()) setFormBusy(btn, false);
      }
    }

    /* ================================================ booked markers */

    let dayReq = 0;
    async function loadDayRows() {
      const seq = ++dayReq;
      if (!state.dept || !state.date) {
        state.dayRows = [];
        renderSlots();
        return;
      }
      try {
        const rows = await api.appointments.list({ department: state.dept, date: state.date });
        if (seq !== dayReq || !ctx.isActive()) return;
        state.dayRows = Array.isArray(rows) ? rows : [];
      } catch {
        if (seq !== dayReq) return;
        state.dayRows = [];
      }
      renderSlots();
    }
    const loadDayRowsSoon = debounce(loadDayRows, 200);

    /* ========================================================== list */

    function syncQuickDays() {
      const t = todayISO();
      el.querySelectorAll('[data-quickday]').forEach((r) => {
        r.checked = (r.value === 'today' && state.list.date === t) || (r.value === 'tomorrow' && state.list.date === addDaysISO(t, 1));
      });
    }

    // Tabs are built once and updated in place, so the sliding marker and count tweens survive renders.
    $tabs.innerHTML = html`${['All', ...STATUSES].map(
      (s) => html`<button type="button" class="tab" role="tab" data-status="${s}" aria-selected="${String(s === 'All')}" tabindex="${s === 'All' ? '0' : '-1'}">${s}<span class="tab-count" data-tab-count hidden>0</span></button>`,
    )}`;
    const updateTabMarker = slidingMarker($tabs, '.tab[aria-selected="true"]', { axis: 'x', className: 'appt-tab-marker' });
    const tabsRO = new ResizeObserver(() => updateTabMarker());
    tabsRO.observe($tabs);
    $tabs.querySelectorAll('.tab').forEach((t) => tabsRO.observe(t));

    function renderTabs() {
      const rows = state.list.rows;
      const count = (s) => (s === 'All' ? rows.length : rows.filter((r) => r.status === s).length);
      $tabs.querySelectorAll('[data-status]').forEach((t) => {
        const on = t.dataset.status === state.list.status;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const pill = t.querySelector('[data-tab-count]');
        if (!rows) {
          pill.hidden = true;
          return;
        }
        const n = count(t.dataset.status);
        if (pill.hidden) {
          // counts reappear after a reload of the list: show them settled, then tween later changes
          pill.hidden = false;
          if (pill.dataset.motionValue === undefined) pill.dataset.motionValue = String(n);
        }
        animateNumber(pill, n, { duration: 400 });
      });
      updateTabMarker();
    }

    /** Three fixed slots (Collect · Complete · Cancel) so the icons line up in every row. */
    function rowActions(a) {
      const busy = (act) => html`data-act="${act}" data-id="${a.id}"`;
      const open = a.status === 'Scheduled' || a.status === 'Confirmed';
      if (!open) return null;
      const slot = html`<span class="appt-act-slot" aria-hidden="true"></span>`;
      return html`<div class="appt-actions">
          ${a.status === 'Scheduled' && can('appointments.pay')
            ? html`<button type="button" class="btn btn-soft btn-sm appt-act-pay" ${busy('pay')} title="Collect ${inr(a.fee)} and confirm">${icon('credit-card', { size: 15 })}<span>Collect</span></button>`
            : slot}
          <button type="button" class="btn btn-ghost btn-sm btn-icon appt-act" ${busy('complete')} aria-label="Mark ${a.patient_name}’s appointment completed" title="Mark completed">${icon('check', { size: 16 })}<span class="appt-act-label">Complete</span></button>
          <button type="button" class="btn btn-danger-ghost btn-sm btn-icon appt-act" ${busy('cancel')} aria-label="Cancel ${a.patient_name}’s appointment" title="Cancel appointment">${icon('x', { size: 16 })}<span class="appt-act-label">Cancel</span></button>
        </div>`;
    }

    function payLine(a) {
      if (a.payment_id && a.amount_paid != null) {
        const when = a.paid_at ? `Paid ${formatTime(a.paid_at)}, ${formatDate(a.paid_at)}` : 'Paid';
        const ref = a.payment_ref ? ` · ref ${a.payment_ref}` : '';
        return html`<span class="appt-paid is-paid" title="${when}${ref}">${icon('check', { size: 12, strokeWidth: 2.5 })}<span class="num">${inr(a.amount_paid)}</span> ${methodLabel(a.payment_method) || 'paid'}</span>
          <span class="appt-receipt mono" title="Receipt number">${a.payment_id}</span>`;
      }
      if (rowHeld.has(a.id)) return html`<span class="appt-paid is-due">${icon('alert-triangle', { size: 12 })}<span class="num">${inr(a.fee)}</span> received, not saved</span>`;
      if (a.status === 'Cancelled') return html`<span class="appt-paid"><span class="num">${inr(a.fee)}</span> not charged</span>`;
      if (a.status === 'Completed') return html`<span class="appt-paid is-due"><span class="num">${inr(a.fee)}</span> unpaid</span>`;
      return html`<span class="appt-paid is-due"><span class="num">${inr(a.fee)}</span> due</span>`;
    }

    function rowHtml(a) {
      const actions = rowActions(a);
      return html`<tr class="appt-row is-${a.status.toLowerCase()}${a.id === state.highlightId ? ' is-new' : ''}" data-row="${a.id}">
          <td class="appt-c-time"><span class="appt-time num">${formatTime(a.time)}</span></td>
          <td class="appt-c-patient">
            <p class="appt-patient">${a.patient_name}</p>
            <p class="appt-sub"><span class="mono">${a.mobile || '—'}</span></p>
            ${a.reason ? html`<p class="appt-reason" title="${a.reason}">${a.reason}</p>` : ''}
          </td>
          <td class="appt-c-dept">
            ${deptChip(a.department, { size: 'sm' })}
            <p class="appt-sub appt-doctor">${a.doctor_name || 'Doctor not assigned'}</p>
          </td>
          <td class="appt-c-status"><span class="appt-badge-wrap" data-status-badge>${statusBadge(a.status)}</span>${payLine(a)}</td>
          <td class="appt-c-actions cell-actions${actions ? '' : ' is-empty'}">${actions || html`<div class="appt-actions"><span class="appt-act-slot" aria-hidden="true"></span><span class="appt-act-slot" aria-hidden="true"></span><span class="appt-no-act" aria-label="No actions">—</span></div>`}</td>
        </tr>`;
    }

    function emptyFor(total) {
      const { status, dept, date } = state.list;
      const where = dept ? ` in ${dept}` : '';
      const when = dayWord(date);
      const canBook = date >= todayISO();
      if (status !== 'All' && total > 0) {
        return emptyState({
          icon: 'filter',
          title: `No ${status.toLowerCase()} appointments ${when}`,
          text: `${plural(total, 'appointment')}${where} ${when}, none of them ${status.toLowerCase()}.`,
          action: { label: 'Show all', variant: 'secondary', action: 'show-all', icon: 'list-ordered' },
        });
      }
      return emptyState({
        icon: 'calendar',
        title: `No appointments${where} ${when}`,
        text: canBook ? 'Book one with the form, or pick another day.' : 'Nothing was booked for this day.',
        action: canBook ? { label: 'Book an appointment', variant: 'secondary', action: 'focus-form', icon: 'calendar-plus' } : null,
      });
    }

    function renderList() {
      const L = state.list;
      $listSub.textContent = longDate(L.date);
      renderTabs();
      if (L.error && !L.rows) {
        $list.innerHTML = errorState({ title: 'Couldn’t load appointments', message: L.error });
        $listFoot.hidden = true;
        listSig = '';
        return;
      }
      if (!L.rows) {
        $list.innerHTML = html`<div class="appt-list-pad">${skeleton(5)}</div>`;
        listSig = '';
        return;
      }
      const shown = L.status === 'All' ? L.rows : L.rows.filter((r) => r.status === L.status);

      // A poll that returns exactly what is on screen changes nothing (keeps focus/hover, no flicker).
      const sig = JSON.stringify([L.date, L.dept, L.status, [...rowHeld.keys()], L.rows.map((r) => [r.id, r.status, r.time, r.payment_id, r.amount_paid, r.payment_method, r.doctor_name, r.patient_name, r.reason])]);
      if (sig === listSig && state.highlightId == null) return;
      listSig = sig;

      // badges whose status changed since the last render of the same day/department
      const prevStatus = shownStatus;
      shownStatus = new Map(L.rows.map((r) => [r.id, r.status]));
      const changedIds = listEntrance ? [] : shown.filter((r) => prevStatus.has(r.id) && prevStatus.get(r.id) !== r.status).map((r) => r.id);

      if (!shown.length) {
        $list.innerHTML = emptyFor(L.rows.length);
        if (listEntrance) stagger($list, ':scope > .empty', { step: 0 });
      } else {
        $list.innerHTML = html`<div class="table-wrap is-flush appt-table-wrap">
            <table class="table appt-table">
              <thead><tr>
                <th scope="col">Time</th><th scope="col">Patient</th><th scope="col">Department &amp; doctor</th>
                <th scope="col">Status &amp; fee</th><th scope="col" class="is-num"><span class="sr-only">Actions</span></th>
              </tr></thead>
              <tbody>${shown.map(rowHtml)}</tbody>
            </table>
          </div>`;
        if (listEntrance) stagger($list.querySelector('tbody'), ':scope > tr', { step: listEntrance });
        changedIds.forEach((id) => flashChange($list.querySelector(`[data-row="${id}"] [data-status-badge]`)));
      }
      listEntrance = 0;
      const live = L.rows.filter((r) => r.status !== 'Cancelled');
      const collected = L.rows.reduce((s, r) => s + (r.payment_id ? Number(r.amount_paid) || 0 : 0), 0);
      const due = live.filter((r) => !r.payment_id && r.status !== 'Completed').reduce((s, r) => s + (Number(r.fee) || 0), 0);
      $listFoot.hidden = !L.rows.length;
      $listFoot.innerHTML = html`
        <span>${plural(live.length, 'active booking')}${L.rows.length !== live.length ? `, ${L.rows.length - live.length} cancelled` : ''}</span>
        <span class="appt-foot-money"><span>Collected <strong class="num">${inr(collected)}</strong></span>${due ? html`<span>Due <strong class="num">${inr(due)}</strong></span>` : ''}</span>`;
      if (state.highlightId != null && shown.some((r) => r.id === state.highlightId)) {
        const row = $list.querySelector(`[data-row="${state.highlightId}"]`);
        row?.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
        state.highlightId = null;
      }
    }

    async function loadList() {
      const L = state.list;
      const seq = ++L.seq;
      try {
        const rows = await api.appointments.list({ date: L.date, department: L.dept || null });
        if (seq !== L.seq || !ctx.isActive()) return;
        L.rows = (Array.isArray(rows) ? rows : []).sort((a, b) => a.time.localeCompare(b.time) || a.id - b.id);
        L.error = null;
      } catch (err) {
        if (seq !== L.seq || !ctx.isActive()) return;
        L.error = err.message;
        if (L.rows) toast.error(err.message, { title: 'Couldn’t refresh appointments' });
      }
      renderList();
    }

    /** A filter changed: the next list render staggers in quickly and nothing counts as "changed". */
    function filterChanged() {
      listEntrance = 25;
      listSig = '';
      shownStatus = new Map();
    }

    function changeListDate(iso) {
      if (!iso) return;
      filterChanged();
      state.list.date = iso;
      state.list.rows = null;
      $listDate.value = iso;
      syncQuickDays();
      renderList();
      poller.refresh();
    }

    /* ---------------------------------------------------- row actions */

    async function rowAction(btn) {
      const id = Number(btn.dataset.id);
      const a = state.list.rows?.find((r) => r.id === id);
      if (!a) return;
      const rowBtns = Array.from(btn.closest('tr')?.querySelectorAll('button') || []);
      const lock = (on) => {
        rowBtns.forEach((b) => {
          b.disabled = on;
        });
        if (on) btn.setAttribute('aria-busy', 'true');
        else btn.removeAttribute('aria-busy');
      };
      const act = btn.dataset.act;
      try {
        if (act === 'pay') {
          // A payment received earlier whose save failed is retried as-is (no second collection).
          let pay = rowHeld.get(a.id) || null;
          if (!pay) {
            pay = await collectPayment({
              purpose: 'appointment',
              amount: a.fee,
              name: a.patient_name,
              mobile: a.mobile,
              context: { appointment_id: a.id, department: a.department },
            });
          }
          if (!pay || !ctx.isActive()) return;
          lock(true);
          let saved;
          try {
            saved = await api.appointments.confirmPayment(a.id, pay);
            rowHeld.delete(a.id);
          } catch (err) {
            if (err.status === 409) {
              rowHeld.delete(a.id);
              toast.warning(`${a.patient_name}’s fee was already recorded, so nothing was added. Don’t collect it twice.`, { title: 'Already paid' });
              emit('data:changed', { source: SOURCE });
              return;
            }
            const rejected = (err.status === 400 && /payment/i.test(err.message)) || (pay.method === 'online' && err.status === 503);
            if (rejected) rowHeld.delete(a.id);
            else rowHeld.set(a.id, pay);
            renderList(); // shows "received, not saved" on the row
            toast.error(
              rejected
                ? `${err.message}. Nothing was recorded.`
                : `${err.message}. The ${inr(a.fee)} received is kept here: press Collect again to retry without collecting twice.`,
              { title: 'Payment not recorded' },
            );
            return;
          }
          const receipt = saved?.payment_id ? ` Receipt ${saved.payment_id}.` : '';
          toast.success(`${inr(saved?.amount_paid ?? a.fee)} by ${methodLabel(saved?.payment_method || pay.method)} from ${a.patient_name}.${receipt}`, { title: 'Appointment confirmed' });
        } else if (act === 'complete') {
          lock(true);
          await api.appointments.setStatus(a.id, 'Completed');
          toast.success(`${a.patient_name}’s ${formatTime(a.time)} appointment is done.`, { title: 'Appointment completed' });
        } else if (act === 'cancel') {
          const paidNote = a.payment_id ? ` The ${inr(a.amount_paid)} already paid is not refunded automatically.` : '';
          const ok = await confirmDialog({
            title: 'Cancel this appointment?',
            message: `${a.patient_name}, ${dayWord(a.date)} at ${formatTime(a.time)}${a.doctor_name ? ` with ${a.doctor_name}` : ''}. This can’t be undone.${paidNote}`,
            confirmLabel: 'Cancel appointment',
            cancelLabel: 'Keep it',
            tone: 'danger',
          });
          if (!ok || !ctx.isActive()) return;
          lock(true);
          await api.appointments.setStatus(a.id, 'Cancelled');
          toast.success(`${a.patient_name}’s ${formatTime(a.time)} appointment was cancelled.`, { title: 'Appointment cancelled' });
        } else return;
        emit('data:changed', { source: SOURCE }); // the refresh flashes this row's status badge
      } catch (err) {
        toast.error(err.message, { title: 'Action failed' });
      } finally {
        if (ctx.isActive() && btn.isConnected) lock(false);
      }
    }

    /* ======================================================== events */

    $deptSel.addEventListener('change', () => {
      state.dept = $deptSel.value;
      state.doctorId = '';
      renderDoctorOptions();
      renderFee();
      loadDayRowsSoon();
      revalidate();
    });

    $docSel.addEventListener('change', () => {
      state.doctorId = $docSel.value;
      renderDoctorHint();
      renderFee();
      renderSlots();
    });

    $date.addEventListener('change', () => {
      state.date = $date.value;
      if (state.date === todayISO() && state.time && state.time < nowHM()) {
        state.time = '';
        $time.value = '';
      }
      renderSlots();
      loadDayRowsSoon();
      revalidate();
    });

    $time.addEventListener('input', () => {
      state.time = $time.value;
      $slots.querySelectorAll('[data-slot]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.slot === state.time)));
      revalidate();
    });

    $slots.addEventListener('click', (e) => {
      const b = e.target.closest('[data-slot]');
      if (!b || b.disabled) return;
      state.time = b.dataset.slot;
      $time.value = state.time;
      $slots.querySelectorAll('[data-slot]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      revalidate();
    });

    $reason.addEventListener('input', updateCounter);

    form.addEventListener('input', (e) => {
      if (e.target.name === 'patient_name' || e.target.name === 'mobile' || e.target.name === 'reason') revalidate();
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const btn = e.submitter && e.submitter.dataset.mode ? e.submitter : $payBtn;
      if (btn.disabled || btn.getAttribute('aria-busy') === 'true') return;
      submit(btn.dataset.mode, btn);
    });

    $notice.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="drop-payment"]')) {
        const p = state.heldPayment;
        toast.warning(p ? `The ${inr(p.amount)} received by ${methodLabel(p.payment.method)} was not recorded. Return it to the patient.` : 'Payment discarded.', { title: 'Payment discarded' });
        state.heldPayment = null;
        renderNotice('');
        renderButtons();
      }
    });

    $tabs.addEventListener('click', (e) => {
      const t = e.target.closest('[data-status]');
      if (!t || t.dataset.status === state.list.status) return;
      state.list.status = t.dataset.status;
      listEntrance = 25;
      renderList();
      $tabs.querySelector(`[data-status="${state.list.status}"]`)?.focus();
    });
    $tabs.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      const order = ['All', ...STATUSES];
      let i = order.indexOf(state.list.status);
      if (e.key === 'ArrowLeft') i = (i - 1 + order.length) % order.length;
      if (e.key === 'ArrowRight') i = (i + 1) % order.length;
      if (e.key === 'Home') i = 0;
      if (e.key === 'End') i = order.length - 1;
      e.preventDefault();
      if (order[i] === state.list.status) return;
      state.list.status = order[i];
      listEntrance = 25;
      renderList();
      $tabs.querySelector(`[data-status="${state.list.status}"]`)?.focus();
    });

    el.querySelectorAll('[data-quickday]').forEach((r) =>
      r.addEventListener('change', () => changeListDate(r.value === 'today' ? todayISO() : addDaysISO(todayISO(), 1))),
    );
    $listDate.addEventListener('change', () => changeListDate($listDate.value));
    $listDept.addEventListener('change', () => {
      state.list.dept = $listDept.value;
      state.list.rows = null;
      filterChanged();
      renderList();
      poller.refresh();
    });

    $list.addEventListener('click', (e) => {
      const actBtn = e.target.closest('[data-act]');
      if (actBtn) {
        rowAction(actBtn);
        return;
      }
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'show-all') {
        state.list.status = 'All';
        listEntrance = 25;
        renderList();
      } else if (action === 'retry') {
        state.list.error = null;
        renderList();
        poller.refresh();
      } else if (action === 'focus-form') {
        if (state.list.date >= todayISO()) {
          $date.value = state.list.date;
          state.date = state.list.date;
          renderSlots();
          loadDayRowsSoon();
        }
        form.scrollIntoView({ block: 'start', behavior: 'smooth' });
        form.querySelector('[name="patient_name"]').focus({ preventScroll: true });
      }
    });

    /* ========================================================= boot */

    async function loadReference() {
      const [depts, doctors] = await Promise.allSettled([getDepartments(), api.doctors.list()]);
      if (!ctx.isActive()) return;
      if (depts.status === 'fulfilled') state.depts = depts.value;
      if (doctors.status === 'fulfilled') state.doctors = Array.isArray(doctors.value) ? doctors.value : [];
      const failed = [depts, doctors].find((r) => r.status === 'rejected');
      if (failed && !state.depts.length) {
        renderNotice(html`<div class="notice notice-danger appt-notice" role="alert">${icon('wifi-off', { size: 16 })}<span>${failed.reason?.message || 'Cannot reach the MediFlow server'}. Fees and doctors will appear once the server is back.</span></div>`);
      } else if (!state.heldPayment && $notice.querySelector('.notice-danger')) {
        renderNotice('');
      }
      renderDoctorOptions();
      renderFee();
    }

    syncQuickDays();
    updateCounter();
    renderDoctorOptions();
    renderFee();
    renderSlots();
    renderTabs();

    const poller = createPoller(loadList, LIST_POLL_MS);
    poller.start();
    const slotTimer = setInterval(() => {
      if (state.date === todayISO()) renderSlots();
    }, 60000);
    const off = on('data:changed', () => {
      poller.refresh();
      loadReference();
      loadDayRowsSoon();
    });

    await loadReference();
    loadDayRows();

    return () => {
      poller.stop();
      tabsRO.disconnect();
      clearInterval(slotTimer);
      loadDayRowsSoon.cancel();
      off();
    };
  },
};
