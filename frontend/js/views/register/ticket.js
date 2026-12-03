/**
 * Token card shown after a successful registration. The ticket itself is the `.print-slip`,
 * so window.print() prints only the slip (see css/layout.css print rules). It doubles as the
 * payment receipt: receipt no (server `payment_id`), method, amount and paid time — or the fee
 * still due for a "pay later" registration. Print styles (register.css) fit 80 mm thermal
 * rolls and A5 sheets.
 */
import { html, formatTime, formatDate, formatMinutes, inr } from '../../core/utils.js';
import { deptStyle } from '../../core/departments.js';
import { hospitalName } from '../../core/session.js';
import { methodLabel } from '../../core/payment.js';
import { icon } from '../../components/icons.js';
import { deptChip, deptIcon, priorityBadge } from '../../components/ui.js';
import { reducedMotion } from '../../core/motion.js';

function ordinalPosition(n) {
  if (n == null) return '—';
  return `#${n}`;
}

function aheadText(position) {
  if (position == null) return '';
  const ahead = Math.max(0, position - 1);
  if (ahead === 0) return 'Next in line';
  return `${ahead} ${ahead === 1 ? 'patient' : 'patients'} ahead`;
}

/** Receipt block of the slip (exported so the view can refresh it once a due fee is paid). */
export function receiptHtml(p, fee) {
  const paid = !!p.payment_id;
  if (!paid) {
    return html`<div class="reg-receipt is-due">
      <p class="reg-receipt-title">Fee due</p>
      <p class="reg-receipt-due"><span class="num">${fee != null ? inr(fee) : '—'}</span><span>Pay at the registration desk before your consultation.</span></p>
    </div>`;
  }
  const ref = p.payment_ref && p.payment_method !== 'online' ? p.payment_ref : '';
  return html`<div class="reg-receipt">
    <p class="reg-receipt-title">Payment receipt</p>
    <dl class="reg-receipt-rows">
      <div><dt>Receipt no</dt><dd class="mono">${p.payment_id}</dd></div>
      <div><dt>Amount paid</dt><dd class="num reg-receipt-amount">${inr(p.amount_paid)}</dd></div>
      <div><dt>Method</dt><dd>${methodLabel(p.payment_method) || '—'}</dd></div>
      ${ref ? html`<div><dt>Reference</dt><dd class="mono reg-receipt-ref">${ref}</dd></div>` : ''}
      ${p.payment_method === 'online' && p.payment_ref ? html`<div><dt>Razorpay id</dt><dd class="mono reg-receipt-ref">${p.payment_ref}</dd></div>` : ''}
      <div><dt>Paid at</dt><dd class="num">${formatTime(p.paid_at)}, ${formatDate(p.paid_at)}</dd></div>
    </dl>
  </div>`;
}

/**
 * @param {object} p  Patient returned by POST /patients/register
 * @param {{ fee?: number }} [opts]  consultation fee, printed as "Fee due" when unpaid
 */
export function ticketView(p, { fee = null } = {}) {
  const emergency = p.priority === 'Emergency';
  // The estimate printed at registration is what the server tracks for live accuracy.
  const estimate = p.estimate_at_registration_min ?? p.estimated_wait_min;
  return html`
    <div class="reg-result${emergency ? ' is-emergency' : ''}" style="${deptStyle(p.department)}">
      <div class="reg-result-head">
        <span class="reg-result-check" aria-hidden="true">${icon('check', { size: 18, strokeWidth: 2.5 })}</span>
        <div>
          <h2 class="reg-result-title" tabindex="-1">Token issued</h2>
          <p class="reg-result-sub">${p.name} is in the ${p.department} queue. Hand over the printed slip.</p>
        </div>
      </div>

      <div class="ticket-wrap reg-ticket-wrap">
        <article class="ticket print-slip reg-ticket" aria-label="Token slip ${p.token}">
          <header class="reg-ticket-top">
            <div class="reg-ticket-brand">
              ${deptIcon(p.department, { size: 34 })}
              <div>
                <p class="reg-ticket-hospital">${hospitalName()}</p>
                <p class="reg-ticket-kind">Outpatient consultation</p>
              </div>
            </div>
            ${priorityBadge(p.priority, { hideNormal: true })}
          </header>

          <div class="reg-ticket-main">
            <p class="reg-ticket-label">Token number</p>
            <p class="reg-ticket-token">${p.token}</p>
            <p class="reg-ticket-name">${p.name}</p>
            <p class="reg-ticket-meta">${p.age} yrs, ${p.gender}</p>
            <div class="reg-ticket-dept">${deptChip(p.department)}</div>
          </div>

          <hr class="ticket-divider reg-ticket-divider">

          <dl class="reg-ticket-facts">
            <div>
              <dt>Queue position</dt>
              <dd class="num">${ordinalPosition(p.queue_position)}</dd>
              <dd class="reg-ticket-note">${aheadText(p.queue_position)}</dd>
            </div>
            <div>
              <dt>Estimated wait</dt>
              <dd class="num">${formatMinutes(estimate)}</dd>
              <dd class="reg-ticket-note">${emergency ? 'Called ahead of routine patients' : 'May change with the queue'}</dd>
            </div>
            <div>
              <dt>Registered</dt>
              <dd class="num">${formatTime(p.registered_at)}</dd>
              <dd class="reg-ticket-note">${formatDate(p.registered_at)}</dd>
            </div>
          </dl>

          <hr class="ticket-divider reg-ticket-divider-2">
          ${receiptHtml(p, fee)}

          <p class="reg-ticket-foot">Please wait until your token appears on the display board.</p>
          <span class="reg-ticket-sheen no-print" aria-hidden="true"></span>
        </article>
      </div>

      <div class="reg-result-actions">
        <button type="button" class="btn btn-secondary" data-action="print">${icon('printer', { size: 16 })}<span>Print slip</span></button>
        <a class="btn btn-secondary" href="#/queue?department=${encodeURIComponent(p.department)}">${icon('list-ordered', { size: 16 })}<span>View in queue</span></a>
        <span class="spacer"></span>
        <button type="button" class="btn btn-primary" data-action="another">${icon('user-plus', { size: 16 })}<span>Register another</span></button>
      </div>
    </div>`;
}

/**
 * Pointer-only hover tilt: the ticket turns a few degrees to face the cursor and a faint
 * glare follows it; it eases back flat on leave. Skipped for touch, coarse pointers and
 * reduced motion. Print ignores the inline transform (register.css print rules).
 * @param {HTMLElement} root  element containing the rendered ticket
 */
export function bindTicketTilt(root, { max = 4 } = {}) {
  const wrap = root.querySelector('.reg-ticket-wrap');
  const ticket = root.querySelector('.reg-ticket');
  if (!wrap || !ticket || reducedMotion() || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let frame = 0;
  let last = null;
  const apply = () => {
    frame = 0;
    if (!last) return;
    // Measure the untransformed wrapper, so the tilt never feeds back into the maths.
    const r = wrap.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (last.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (last.clientY - r.top) / r.height));
    ticket.style.transform = `perspective(900px) rotateX(${((0.5 - y) * 2 * max).toFixed(2)}deg) rotateY(${((x - 0.5) * 2 * max).toFixed(2)}deg)`;
    ticket.style.setProperty('--gx', `${(x * 100).toFixed(1)}%`);
    ticket.style.setProperty('--gy', `${(y * 100).toFixed(1)}%`);
  };
  wrap.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    last = e;
    ticket.classList.add('is-tilting');
    if (!frame) frame = requestAnimationFrame(apply);
  });
  wrap.addEventListener('pointerleave', () => {
    cancelAnimationFrame(frame);
    frame = 0;
    last = null;
    ticket.classList.remove('is-tilting');
    ticket.style.transform = '';
  });
}

/**
 * Line the ticket's side notches up with the dashed divider (the notch position is a % of height).
 * @param {HTMLElement} root  element containing the rendered ticket
 */
export function alignNotches(root) {
  const ticket = root.querySelector('.reg-ticket');
  const divider = root.querySelector('.reg-ticket-divider');
  if (!ticket || !divider || !ticket.offsetHeight) return;
  const y = divider.offsetTop + divider.offsetHeight / 2;
  ticket.style.setProperty('--notch-y', `${((y / ticket.offsetHeight) * 100).toFixed(2)}%`);
}
