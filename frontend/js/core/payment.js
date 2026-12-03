/**
 * Payment sheet: the front desk records money it actually received.
 *
 *   const payment = await collectPayment({
 *     purpose: 'registration',                     // 'registration' | 'appointment'
 *     amount: dept.consultation_fee,               // informational: the server decides the amount
 *     name, mobile,
 *     context: { department: 'Cardiology' },       // registration: department; appointment: { appointment_id, department }
 *   });
 *   if (!payment) return;                          // cancelled: keep the form as it is
 *   await api.patients.register({ ...body, payment });
 *
 * Resolves a contract Payment object (docs/API_CONTRACT.md):
 *   { method: 'cash' } | { method: 'upi' | 'card', reference?: string }
 *   | { method: 'online', razorpay_order_id, razorpay_payment_id, razorpay_signature }
 * or null when the sheet is closed without paying.
 *
 * Counter methods come from GET /api/config → payments.counter_methods. When payments.upi_id is
 * set, the UPI option shows a scannable UPI QR (generated locally, js/vendor/qrcode-generator.js).
 * When payments.online is true an "Online (Razorpay)" option creates a server order
 * (POST /api/payments/order), lazily loads Razorpay Checkout and resolves with the signed result,
 * which the server verifies before recording anything.
 */
import { api, request } from './api.js';
import { getConfig } from './session.js';
import { html, raw, inr, escapeHtml } from './utils.js';
import { icon } from '../components/icons.js';
import { openModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import qrcode from '../vendor/qrcode-generator.js';

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
const REFERENCE_MAX = 64;

/* ------------------------------------------------------------------ config */

const DEFAULT_PAYMENTS = Object.freeze({
  counter_methods: ['cash', 'upi', 'card'],
  upi_id: null,
  upi_payee: null,
  online: false,
  razorpay_key_id: null,
});

let configPromise = null;

/**
 * The public GET /api/config result. Uses the session module's copy (loaded at boot, refreshed
 * when an admin changes settings); falls back to asking the server once.
 */
export function loadAppConfig({ force = false } = {}) {
  const shared = getConfig();
  if (shared && !force) return Promise.resolve(shared);
  if (!configPromise || force) {
    configPromise = (typeof api.config === 'function' ? api.config() : request('GET', '/config')).catch((err) => {
      configPromise = null;
      throw err;
    });
  }
  return configPromise;
}

/** payments block of the config, with safe defaults when the server can't be reached. */
export async function getPaymentConfig() {
  try {
    const cfg = await loadAppConfig();
    return { ...DEFAULT_PAYMENTS, ...(cfg?.payments || {}), hospital_name: cfg?.hospital_name || '' };
  } catch {
    return { ...DEFAULT_PAYMENTS, hospital_name: '' };
  }
}

/* ------------------------------------------------------------------- labels */

export const METHOD_LABEL = Object.freeze({ cash: 'Cash', upi: 'UPI', card: 'Card', online: 'Online (Razorpay)' });

/** "Cash", "UPI", "Card", "Online" — for receipts, rows and the drawer. */
export function methodLabel(method, { short = true } = {}) {
  if (!method) return '';
  if (method === 'online') return short ? 'Online' : METHOD_LABEL.online;
  return METHOD_LABEL[method] || String(method).toUpperCase();
}

const METHODS = {
  cash: { label: 'Cash', hint: 'Notes at the counter', icon: 'banknote' },
  upi: { label: 'UPI', hint: 'Scan or UPI ID', icon: 'smartphone' },
  card: { label: 'Card', hint: 'Desk card machine', icon: 'credit-card' },
  online: { label: 'Online', hint: 'Razorpay, verified', icon: 'shield-check' },
};

function describePurpose(purpose, context = {}) {
  if (context.label) return context.label;
  const dept = context.department ? `, ${context.department}` : '';
  if (purpose === 'appointment') return `Appointment fee${dept}`;
  if (purpose === 'registration') return `Consultation fee${dept}`;
  return purpose || 'Hospital payment';
}

/* ----------------------------------------------------------------- UPI + QR */

const UPI_ID_RE = /^[A-Za-z0-9._-]{2,256}@[A-Za-z0-9.-]{2,64}$/;

/**
 * upi://pay deep link (NPCI UPI linking spec). The VPA is left readable (some apps reject an
 * encoded "@"); payee and note are percent-encoded so the payload stays ASCII.
 */
export function upiUri({ upiId, payee, amount, note }) {
  const pa = UPI_ID_RE.test(upiId || '') ? upiId : encodeURIComponent(upiId || '');
  const parts = [`pa=${pa}`];
  if (payee) parts.push(`pn=${encodeURIComponent(payee)}`);
  if (Number(amount) > 0) parts.push(`am=${Number(amount)}`);
  parts.push('cu=INR');
  if (note) parts.push(`tn=${encodeURIComponent(note.slice(0, 60))}`);
  return `upi://pay?${parts.join('&')}`;
}

/**
 * QR code as an inline SVG (black on white with a 4-module quiet zone, as scanners expect).
 * Rows are run-length encoded into one path, so a typical UPI code is ~2 KB of markup.
 */
export function qrSvg(text, { label = 'QR code' } = {}) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const q = 4;
  let d = '';
  for (let r = 0; r < n; r += 1) {
    let c = 0;
    while (c < n) {
      if (!qr.isDark(r, c)) {
        c += 1;
        continue;
      }
      const start = c;
      while (c < n && qr.isDark(r, c)) c += 1;
      d += `M${start + q} ${r + q}h${c - start}v1h-${c - start}z`;
    }
  }
  const size = n + q * 2;
  return raw(
    `<svg class="pay-qr-svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="${escapeHtml(label)}" xmlns="http://www.w3.org/2000/svg"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`,
  );
}

/* ----------------------------------------------------------------- Razorpay */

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

/**
 * Open Razorpay Checkout for a server-created order.
 * Resolves { status: 'paid', payment } | { status: 'dismissed', failure?: string }.
 */
function openCheckout({ order, keyId, hospitalName, description, name, mobile }) {
  return new Promise((resolve) => {
    let failure = '';
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    const rzp = new window.Razorpay({
      key: order.key_id || keyId,
      order_id: order.order_id,
      currency: order.currency || 'INR',
      name: hospitalName || 'Hospital',
      description,
      prefill: { name: name || '', contact: mobile || '' },
      theme: /^#[0-9a-f]{3,8}$/i.test(accent) ? { color: accent } : undefined,
      handler: (resp) =>
        done({
          status: 'paid',
          payment: {
            method: 'online',
            razorpay_order_id: resp.razorpay_order_id || order.order_id,
            razorpay_payment_id: resp.razorpay_payment_id,
            razorpay_signature: resp.razorpay_signature,
          },
        }),
      modal: { ondismiss: () => done({ status: 'dismissed', failure }) },
    });
    // Checkout stays open after a failed attempt so the patient can retry; remember why.
    rzp.on?.('payment.failed', (resp) => {
      failure = resp?.error?.description || 'The payment failed.';
    });
    rzp.open();
  });
}

/* -------------------------------------------------------------------- sheet */

function methodTile(value, checked, { disabled = false, note = '' } = {}) {
  const m = METHODS[value];
  return html`<label class="pay-method${disabled ? ' is-disabled' : ''}">
    <input type="radio" name="pay-method" value="${value}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
    <span class="pay-method-tile">
      <span class="pay-method-icon">${icon(m.icon, { size: 18 })}</span>
      <span class="pay-method-label">${m.label}</span>
      <span class="pay-method-hint">${note || m.hint}</span>
    </span>
  </label>`;
}

function sheetHtml({ methods, initial, amount, label, name, mobile, cfg, onlineBlocked, upiNote }) {
  const amountText = inr(amount);
  const hasQr = !!cfg.upi_id;
  const payee = cfg.upi_payee || cfg.hospital_name || '';
  return html`
    <form class="pay-sheet" data-method="${initial}" novalidate autocomplete="off">
      <div class="pay-head">
        <div class="pay-head-text">
          <p class="pay-purpose">${label}</p>
          ${name || mobile
            ? html`<p class="pay-payer">${icon('user', { size: 13 })}<span>${name || ''}</span>${mobile ? html`<span class="mono">${mobile}</span>` : ''}</p>`
            : ''}
        </div>
        <div class="pay-amount-box">
          <p class="pay-amount num">${amountText}</p>
          <p class="pay-amount-note">Fee set by the hospital</p>
        </div>
      </div>

      <fieldset class="pay-methods">
        <legend class="pay-legend">How is the patient paying?</legend>
        <div class="pay-method-grid" style="--cols: ${methods.length}; --cols-sm: ${methods.length === 3 ? 3 : 2}">
          ${methods.map((m) =>
            methodTile(m, m === initial, m === 'online' && onlineBlocked ? { disabled: true, note: onlineBlocked } : {}),
          )}
        </div>
      </fieldset>

      <div class="pay-panels">
        <section class="pay-panel" data-panel="cash">
          <p class="pay-step">${icon('banknote', { size: 16 })}<span>Collect <strong class="num">${amountText}</strong> in cash, then mark it as paid. The printed slip is the patient’s receipt.</span></p>
        </section>

        <section class="pay-panel" data-panel="upi">
          ${hasQr
            ? html`<div class="pay-upi">
                <figure class="pay-qr">
                  <div class="pay-qr-code" data-qr></div>
                  <figcaption class="pay-qr-id"><span class="pay-qr-id-label">UPI ID</span><span class="mono" data-upi-id>${cfg.upi_id}</span></figcaption>
                </figure>
                <ol class="pay-upi-steps">
                  <li>Patient scans with any UPI app. <strong class="num">${amountText}</strong> is filled in.</li>
                  ${payee ? html`<li>They should see <strong>${payee}</strong> as the payee.</li>` : ''}
                  <li>Check the money arrived on the hospital’s UPI phone or soundbox before marking it paid.</li>
                </ol>
              </div>`
            : html`<p class="pay-step">${icon('smartphone', { size: 16 })}<span>${upiNote}</span></p>`}
        </section>

        <section class="pay-panel" data-panel="card">
          <p class="pay-step">${icon('credit-card', { size: 16 })}<span>Charge <strong class="num">${amountText}</strong> on the desk card machine and wait for the approved slip.</span></p>
        </section>

        <section class="pay-panel" data-panel="online">
          <p class="pay-step">${icon('shield-check', { size: 16 })}<span>Opens Razorpay Checkout for the patient to pay by UPI, card or net banking. The server verifies the payment before it is recorded.</span></p>
          <div class="pay-online-status" data-online-status aria-live="polite"></div>
        </section>
      </div>

      <div class="field pay-ref" data-ref-field>
        <label class="label" for="pay-reference"><span data-ref-label>Reference</span> <span class="optional">optional</span></label>
        <input class="input" id="pay-reference" name="reference" type="text" maxlength="${REFERENCE_MAX}" autocomplete="off" spellcheck="false">
        <p class="hint" data-ref-hint></p>
      </div>
    </form>`;
}

const REF_COPY = {
  upi: { label: 'UPI reference', placeholder: 'UTR / transaction ID, e.g. 4021 9988 7711', hint: 'From the payment message on the hospital phone. Helps match the bank statement.' },
  card: { label: 'Card reference', placeholder: 'Last 4 digits or slip no., e.g. 4417', hint: 'From the card machine slip.' },
};

/**
 * @param {{ purpose: 'registration'|'appointment', amount?: number, name?: string, mobile?: string,
 *           context?: { department?: string, appointment_id?: number, label?: string } }} opts
 * @returns {Promise<object|null>} a contract Payment object, or null when cancelled
 */
export async function collectPayment({ purpose = 'registration', amount = 0, name = '', mobile = '', context = {} } = {}) {
  const cfg = await getPaymentConfig();
  const counter = (Array.isArray(cfg.counter_methods) && cfg.counter_methods.length ? cfg.counter_methods : DEFAULT_PAYMENTS.counter_methods)
    .filter((m) => m in METHODS && m !== 'online');
  const methods = [...counter];
  if (cfg.online) methods.push('online');

  // An appointment that doesn't exist yet can't have a Razorpay order (it is tied to the id).
  const onlineBlocked = cfg.online && purpose === 'appointment' && !context.appointment_id ? 'After booking' : '';
  const label = describePurpose(purpose, context);
  const fee = Number(amount) || 0;
  const initial = methods[0] || 'cash';
  const upiNote = 'Show the hospital’s UPI QR at the counter, check the money arrived, then mark it as paid.';

  return new Promise((resolve) => {
    let result = null;
    let modal = null;

    const body = sheetHtml({ methods, initial, amount: fee, label, name, mobile, cfg, onlineBlocked, upiNote });

    const selected = (root) => root.querySelector('input[name="pay-method"]:checked')?.value || initial;

    function paint(root) {
      const sheet = root.querySelector('.pay-sheet');
      const method = selected(root);
      sheet.dataset.method = method;
      root.querySelectorAll('[data-panel]').forEach((p) => {
        p.hidden = p.dataset.panel !== method;
      });
      const refField = root.querySelector('[data-ref-field]');
      const copy = REF_COPY[method];
      refField.hidden = !copy;
      if (copy) {
        root.querySelector('[data-ref-label]').textContent = copy.label;
        root.querySelector('[data-ref-hint]').textContent = copy.hint;
        root.querySelector('#pay-reference').placeholder = copy.placeholder;
      }
      if (method === 'upi' && cfg.upi_id) {
        const box = root.querySelector('[data-qr]');
        if (box && !box.firstChild) {
          const uri = upiUri({ upiId: cfg.upi_id, payee: cfg.upi_payee || cfg.hospital_name, amount: fee, note: [label, name].filter(Boolean).join(' - ') });
          box.dataset.uri = uri;
          try {
            box.innerHTML = qrSvg(uri, { label: `UPI QR code to pay ${inr(fee)} to ${cfg.upi_id}` });
          } catch (err) {
            console.error(err);
            box.innerHTML = html`<p class="pay-qr-fallback">QR unavailable. Pay to the UPI ID below.</p>`;
          }
        }
      }
      const btn = modal?.el.querySelector('[data-pay-confirm]');
      if (btn) {
        const online = method === 'online';
        btn.innerHTML = html`${icon(online ? 'external-link' : 'check', { size: 16 })}<span>${online ? `Pay ${inr(fee)} online` : 'Mark as paid'}</span>`;
      }
    }

    function setOnlineStatus(root, content) {
      const box = root.querySelector('[data-online-status]');
      if (box) box.innerHTML = content || '';
    }

    async function payOnline(root) {
      setOnlineStatus(root, '');
      const orderBody = purpose === 'appointment'
        ? { purpose: 'appointment', appointment_id: context.appointment_id }
        : { purpose: 'registration', department: context.department };
      let order;
      try {
        order = await api.payments.order(orderBody);
      } catch (err) {
        setOnlineStatus(root, html`<p class="notice notice-danger">${icon('alert-circle', { size: 16 })}<span>${err.status === 503 ? 'Online payments are not set up on this server. Use a counter method.' : err.message}</span></p>`);
        return false;
      }
      const loaded = await loadCheckout();
      if (!loaded || !window.Razorpay) {
        setOnlineStatus(root, html`<p class="notice notice-warning">${icon('wifi-off', { size: 16 })}<span>Razorpay Checkout could not be loaded (no internet?). Use a counter method instead.</span></p>`);
        return false;
      }
      // Hand the screen to Checkout; our sheet stays underneath but out of the way.
      const overlay = modal.el.closest('.modal-overlay');
      overlay?.classList.add('is-handoff');
      modal.setDismissible(false);
      const out = await openCheckout({
        order,
        keyId: cfg.razorpay_key_id,
        hospitalName: cfg.hospital_name,
        description: label,
        name,
        mobile,
      });
      overlay?.classList.remove('is-handoff');
      modal.setDismissible(true);
      if (out.status === 'paid') return out.payment;
      setOnlineStatus(
        root,
        out.failure
          ? html`<p class="notice notice-danger">${icon('x-circle', { size: 16 })}<span>${out.failure} Nothing was recorded. Try again or use a counter method.</span></p>`
          : html`<p class="notice notice-neutral">${icon('info', { size: 16 })}<span>Online payment was closed before it finished. Nothing was recorded.</span></p>`,
      );
      return false;
    }

    modal = openModal({
      title: 'Collect payment',
      size: 'md',
      className: 'pay-modal',
      body,
      actions: [
        { label: 'Cancel', variant: 'ghost', value: null },
        {
          label: 'Mark as paid',
          variant: 'primary',
          icon: 'check',
          type: 'submit',
          autofocus: true,
          onClick: async ({ body: root }) => {
            const method = selected(root);
            if (method === 'online') {
              const pay = await payOnline(root);
              if (!pay) return false;
              result = pay;
              return result;
            }
            const reference = String(root.querySelector('#pay-reference')?.value || '').trim().slice(0, REFERENCE_MAX);
            result = REF_COPY[method] && reference ? { method, reference } : { method };
            return result;
          },
        },
      ],
      onClose: () => resolve(result),
    });

    const confirmBtn = modal.el.querySelector('.modal-footer .btn-primary');
    confirmBtn?.setAttribute('data-pay-confirm', '');
    modal.body.addEventListener('change', (e) => {
      if (e.target.name === 'pay-method') {
        setOnlineStatus(modal.body, '');
        paint(modal.body);
      }
    });
    paint(modal.body);
  });
}

export default collectPayment;
