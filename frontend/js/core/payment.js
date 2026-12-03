/**
 * Payment collection.
 *
 *   const payment = await collectPayment({ amount: 600, purpose: 'Consultation — Cardiology', name, mobile });
 *   if (!payment) return;                       // user cancelled → keep the form as it is
 *   await api.patients.register({ ...body, payment_id: payment.payment_id, amount_paid: payment.amount });
 *
 * Resolves { payment_id, amount, mode: 'razorpay' | 'demo', method? } or null when cancelled.
 *
 * Razorpay Checkout is used only when config.RAZORPAY_KEY is a real key; checkout.js is then
 * loaded lazily. Otherwise (placeholder key, or checkout.js fails to load) a demo payment modal
 * is shown. Nothing here verifies payments server-side — that is out of scope (see ARCHITECTURE.md).
 */
import { RAZORPAY_KEY, HOSPITAL_NAME } from '../config.js';
import { html, inr } from './utils.js';
import { icon } from '../components/icons.js';
import { openModal } from '../components/modal.js';
import { toast } from '../components/toast.js';

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

export function isRealRazorpayKey(key = RAZORPAY_KEY) {
  return typeof key === 'string' && /^rzp_(test|live)_[A-Za-z0-9]{6,}$/.test(key) && !/REPLACE/i.test(key);
}

/** True when payments go through the demo modal. */
export const isDemoMode = () => !isRealRazorpayKey();

let checkoutPromise = null;
function loadCheckout() {
  if (window.Razorpay) return Promise.resolve(true);
  if (checkoutPromise) return checkoutPromise;
  checkoutPromise = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = CHECKOUT_SRC;
    s.async = true;
    s.onload = () => resolve(!!window.Razorpay);
    s.onerror = () => {
      checkoutPromise = null;
      s.remove();
      resolve(false);
    };
    document.head.append(s);
  });
  return checkoutPromise;
}

function demoPaymentId() {
  const rand4 = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `DEMO_${Math.floor(Date.now() / 1000)}_${rand4}`;
}

function payWithRazorpay({ amount, purpose, name, mobile }) {
  return new Promise((resolve) => {
    const rzp = new window.Razorpay({
      key: RAZORPAY_KEY,
      amount: Math.round(Number(amount) * 100),
      currency: 'INR',
      name: HOSPITAL_NAME,
      description: purpose || 'Hospital payment',
      prefill: { name: name || '', contact: mobile || '' },
      theme: { color: '#1660E8' },
      handler: (resp) => resolve({ payment_id: resp.razorpay_payment_id, amount: Number(amount), mode: 'razorpay' }),
      modal: { ondismiss: () => resolve(null) },
    });
    rzp.on?.('payment.failed', (resp) => {
      toast.error(resp?.error?.description || 'Payment failed. Please try again.');
    });
    rzp.open();
  });
}

const METHODS = [
  { value: 'upi', label: 'UPI', hint: 'Any UPI app', icon: 'smartphone' },
  { value: 'card', label: 'Card', hint: 'Debit or credit', icon: 'credit-card' },
  { value: 'cash', label: 'Cash', hint: 'At the desk', icon: 'banknote' },
];

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function payDemo({ amount, purpose, name, mobile }) {
  return new Promise((resolve) => {
    let result = null;
    const amountText = inr(amount);

    const body = html`
      <div class="pay-sheet" data-state="idle">
        <div class="pay-summary">
          <p class="pay-amount-label">Amount due</p>
          <p class="pay-amount">${amountText}</p>
          ${purpose ? html`<p class="pay-purpose">${purpose}</p>` : ''}
          ${name || mobile
            ? html`<p class="pay-payer">${icon('user', { size: 14 })}<span>${name || ''}${name && mobile ? ', ' : ''}${mobile || ''}</span></p>`
            : ''}
        </div>

        <fieldset class="pay-methods">
          <legend class="label">Payment method</legend>
          <div class="pay-method-grid">
            ${METHODS.map(
              (m, i) => html`<label class="pay-method">
                <input type="radio" name="pay-method" value="${m.value}" ${i === 0 ? 'checked' : ''}>
                <span class="pay-method-tile">
                  <span class="pay-method-icon">${icon(m.icon, { size: 20 })}</span>
                  <span class="pay-method-label">${m.label}</span>
                  <span class="pay-method-hint">${m.hint}</span>
                  <span class="pay-method-check" aria-hidden="true">${icon('check', { size: 12, strokeWidth: 3 })}</span>
                </span>
              </label>`,
            )}
          </div>
        </fieldset>

        <p class="notice notice-info pay-notice">${icon('info', { size: 16 })}<span>Demo mode — no real money is charged.</span></p>

        <div class="pay-status" aria-live="polite">
          <div class="pay-processing">
            <span class="spinner" style="--size: 34px" aria-hidden="true"></span>
            <p class="pay-status-title">Processing payment…</p>
            <p class="pay-status-text">Please keep this window open.</p>
          </div>
          <div class="pay-success">
            <svg class="pay-tick" viewBox="0 0 52 52" aria-hidden="true">
              <circle class="pay-tick-circle" cx="26" cy="26" r="24" fill="none"/>
              <path class="pay-tick-check" fill="none" d="M15 27l7 7 15-16"/>
            </svg>
            <p class="pay-status-title">Payment successful</p>
            <p class="pay-status-text"><span class="pay-success-amount"></span> received</p>
            <p class="pay-status-id mono"></p>
          </div>
        </div>
      </div>`;

    const modal = openModal({
      title: 'Collect payment',
      size: 'sm',
      className: 'pay-modal',
      body,
      actions: [
        { label: 'Cancel', variant: 'ghost', value: null },
        {
          label: `Pay ${amountText}`,
          variant: 'primary',
          icon: 'shield-check',
          autofocus: true,
          onClick: async ({ body: bodyEl, el }) => {
            const sheet = bodyEl.querySelector('.pay-sheet');
            const method = bodyEl.querySelector('input[name="pay-method"]:checked')?.value || 'upi';
            modal.setDismissible(false);
            el.querySelectorAll('.modal-footer .btn-ghost, input[name="pay-method"]').forEach((n) => {
              n.disabled = true;
            });
            sheet.dataset.state = 'processing';
            await wait(900);

            result = { payment_id: demoPaymentId(), amount: Number(amount), mode: 'demo', method };
            bodyEl.querySelector('.pay-success-amount').textContent = amountText;
            bodyEl.querySelector('.pay-status-id').textContent = result.payment_id;
            sheet.dataset.state = 'success';
            el.querySelector('.modal-footer').hidden = true;
            await wait(reducedMotion() ? 600 : 1100);
            return result;
          },
        },
      ],
      onClose: () => resolve(result),
    });
  });
}

/**
 * @param {{ amount: number, purpose?: string, name?: string, mobile?: string }} opts
 * @returns {Promise<{ payment_id: string, amount: number, mode: 'razorpay'|'demo', method?: string } | null>}
 */
export async function collectPayment({ amount, purpose = '', name = '', mobile = '' } = {}) {
  const details = { amount: Number(amount) || 0, purpose, name, mobile };
  if (isRealRazorpayKey()) {
    const loaded = await loadCheckout();
    if (loaded && window.Razorpay) return payWithRazorpay(details);
    toast.warning('Razorpay could not be loaded. Switched to demo payment.', { title: 'Payment gateway offline' });
  }
  return payDemo(details);
}

export default collectPayment;
