# MediFlow frontend — developer guide

Vanilla HTML + CSS + ES modules. No build step, no framework, no CDN JavaScript.
Specs: `docs/UI_SPEC.md` (design + screens), `docs/API_CONTRACT.md` (endpoints).

## Run it

- **Through the backend (normal):** `cd backend && python -m uvicorn app.main:app --port 8000` → http://127.0.0.1:8000/
- **Frontend only:** `cd frontend && python -m http.server 5500` → http://127.0.0.1:5500/ (the API is then expected at `http://127.0.0.1:8000/api`; ports 5500/5501/5173/4173/3000 count as "static dev server", any other port means "served by the backend" → same-origin `/api`)
- **Signing in:** a fresh database opens **#/setup** (hospital name + first admin). With `MEDIFLOW_DEMO_MODE=true` the login page shows demo-account chips (`admin / Admin@123`, `reception / Reception@123`, `doctor / Doctor@123`).
- **Different API:** `localStorage.setItem('mediflow_api', 'http://host:8000/api')`, then reload. Remove the key to go back.
- Debug from the console: `mediflow.api.stats()`, `mediflow.openPatientDrawer('T009')`.

## Module map

```
index.html              shell: sidebar, topbar, <main id="view">, #toast-region, #modal-root
css/tokens.css          design tokens (light + [data-theme="dark"])      — foundation, don't edit
css/base.css            reset, type, focus ring, utilities (.mono .num .text-2 .sr-only …) — foundation
css/layout.css          shell, responsive drawer, display mode, print       — foundation
css/components.css      every shared component class                        — foundation
css/views.css           shared view scaffolding (.view-header, .page-grid …)
css/views/<view>.css    ONE FILE PER SCREEN — add your CSS only in your own file
js/config.js            API_BASE, POLL intervals, REQUEST_TIMEOUT_MS, HOSPITAL_NAME (fallback)
js/boot-theme.js        classic script in <head>: theme before first paint (CSP: no inline scripts)
js/main.js              boot (config + /auth/me), route guard, routes, theme, account menu, role-aware nav,
                        Staff badge, clock, health polling, token lookup, error boundary
js/core/api.js          api.* endpoint wrappers + ApiError; transport (cookies, CSRF header, 401 → expired)
js/core/session.js      current user + config, can(action) / canView(route) (ONE permission map), hospitalName()
js/core/router.js       hash router (navigate, setQuery, …)
js/core/poller.js       createPoller
js/core/store.js        getDepartments cache + on/emit event bus + getHealth
js/core/payment.js      collectPayment: payment sheet (cash / UPI + QR / card / Razorpay) → Payment object
js/vendor/              third-party code served from our origin (qrcode-generator, MIT)
css/payment.css         payment sheet styles (.pay-*)
js/core/departments.js  DEPARTMENTS, deptMeta(name), deptStyle(name)
js/core/utils.js        html``, raw, escapeHtml, format helpers, $, $$
js/components/icons.js  icon(name, opts)
js/components/toast.js  toast.success|error|warning|info
js/components/modal.js  openModal, confirmDialog
js/components/drawer.js openPatientDrawer, openDrawer
js/components/ui.js     badges, chips, stat cards, empty/error states, skeletons, form bits
js/components/account.js account menu, signOut(), change-password form + modal, roleBadge, userAvatar
js/components/auth-fields.js passwordField (show/hide, caps lock, strength meter, rules), inline errors, busy
js/views/<id>.js        one file per screen. Replace your placeholder file completely.
js/views/auth/shell.js  full-screen auth layout (brand panel + form card), safeNext()
css/fonts.css           @font-face for the self-hosted fonts in assets/fonts (OFL licences alongside)
css/session.css         auth mode of the shell, account menu, nav badge, password fields, no-access card
```

## The view contract

```js
// js/views/queue.js
import { html } from '../core/utils.js';
import { api } from '../core/api.js';
import { createPoller } from '../core/poller.js';
import { on } from '../core/store.js';
import { POLL } from '../config.js';

export default {
  id: 'queue',
  title: 'Queue',                      // topbar title + document.title
  subtitle: 'Live department queues',  // topbar subtitle
  async mount(el, ctx) {
    const dept = ctx.query.get('department') || 'General Medicine';
    el.innerHTML = html`<div class="view-stack">…</div>`;

    const poller = createPoller(load, POLL.queue);
    poller.start();
    const off = on('data:changed', () => poller.refresh());

    return () => { poller.stop(); off(); };   // cleanup: ALWAYS stop pollers, timers, listeners
  },
};
```

`ctx`:

| member | what it does |
|---|---|
| `ctx.query` | `URLSearchParams` for the current URL (`#/register?department=Cardiology`) |
| `ctx.params` | extra path segments after the id (`#/queue/ENT` → `['ENT']`) |
| `ctx.navigate(path)` | `ctx.navigate('/queue?department=ENT')`. Navigating to the current URL remounts the view. |
| `ctx.setQuery(obj)` | updates the query string **without remounting**: `ctx.setQuery({ department: 'ENT' })`. `null` removes a key. |
| `ctx.setHeader({ title, subtitle })` | change the topbar text, e.g. a live greeting |
| `ctx.isActive()` | `false` once the user has left. Check it after an `await` before touching the DOM. |
| `ctx.reload()` | remount the view |

- `mount` may be async. If it throws (or your module fails to load) the router shows a friendly error card with Retry. You don't need a try/catch around the whole mount, but **do** handle API errors yourself so a dead server shows `errorState` with Retry instead of a broken screen.
- Changing the route closes any open modal or drawer.
- `#/display` adds `body.is-display`, which hides the sidebar and topbar. Build the board full screen.

## Rendering: `html```

```js
import { html, raw } from '../core/utils.js';
el.innerHTML = html`<p>${patient.name}</p>`;                       // escaped
html`<ul>${rows.map((r) => html`<li>${r.token}</li>`)}</ul>`;       // arrays joined, nested html not re-escaped
html`${isEmergency && html`<span class="badge badge-danger">Emergency</span>`}`;  // false/null/undefined → ''
html`<div>${raw(trustedSvgString)}</div>`;                         // opt out (trusted strings only, never user data)
```

`html` returns a `SafeHtml` (a String subclass), so you can assign it to `innerHTML` or nest it.
**Don't build markup with `+` or plain template literals.** The result is a plain string and gets escaped
when you nest it. Every component helper (`icon`, `statusBadge`, `statCard` …) already returns SafeHtml.

Attributes are escaped too: `html`<button data-token="${p.token}">`` is safe.
For inline department colour use `style="${deptStyle(name)}"`, which sets `--dept`.

## API (`core/api.js`)

```js
import { api, ApiError } from '../core/api.js';
const stats = await api.stats();
try { await api.queue.callNext('Cardiology'); }
catch (err) { toast.error(err.message); }   // err.status: 404 / 409 / 400 / 422 / 0 = network
```

| call | endpoint |
|---|---|
| `api.health()` | GET /health |
| `api.departments()` | GET /departments (prefer `getDepartments()` from the store) |
| `api.stats()` | GET /stats |
| `api.activity(limit = 20)` | GET /activity?limit= |
| `api.patients.register(body)` | POST /patients/register |
| `api.patients.list({ department, status, limit })` | GET /patients |
| `api.patients.get(token)` | GET /patients/{token} |
| `api.patients.confirmPayment(token, payment)` | POST …/confirm-payment (body = Payment object; 409 already paid) |
| `api.patients.start(token)` / `.complete(token)` | POST …/start, …/complete |
| `api.queue.get(dept)` / `api.queue.callNext(dept)` | GET /queue/{dept}, POST …/call-next |
| `api.display()` | GET /display |
| `api.doctors.list(dept?)` / `.create(body)` / `.setAvailability(id, bool)` | /doctors |
| `api.appointments.create(body)` / `.list({ department, date, status })` / `.setStatus(id, status)` / `.confirmPayment(id, payment)` | /appointments |
| `api.payments.order({ purpose, department \| appointment_id })` | POST /payments/order (Razorpay order; 503 when not configured) |
| `api.predict(body)` / `api.modelInfo()` | POST /predict-waiting-time, GET /model/info (`live` = real-world accuracy card on #/predict; optional `real_samples` when retrained with hospital data) |
| `api.config()` | GET /config (public; prefer `getConfig()` / `hospitalName()` from the session) |
| `api.setup.status()` / `api.setup.run(body)` | GET /setup/status, POST /setup |
| `api.auth.login(u, p)` / `.signup(body)` / `.logout()` / `.me()` / `.changePassword(cur, next)` | /auth/* |
| `api.users.list({ status })` / `.create(body)` / `.update(id, changes)` | /users (admin) |
| `api.admin.backupUrl()` / `api.admin.saveSettings({ hospital_name, allow_signup })` | GET /admin/backup (plain `<a download>`), PUT /admin/settings |
| `request(method, path, { body, params })` | low-level escape hatch |

`ApiError.message` is always ready to show to users. 422 arrays become `"mobile: invalid mobile number; age: …"`.
A network failure gives `"Cannot reach the MediFlow server"`, a timeout (12 s) gives a "took too long" message.
Empty / null query params are dropped automatically.

**Transport.** Every request sends `credentials: 'include'` (the session is an HttpOnly cookie) and
`X-Requested-With: MediFlow` (the server's CSRF guard: unsafe requests without it get 403). A 429 carries
`err.retryAfter` (seconds, from `Retry-After`). A **401 from any call except** `/auth/me`, `/auth/login`,
`/auth/signup`, `/auth/logout` and `/setup` runs the global session-expired handler (main.js): the user is
cleared, one "Session expired" toast shows, and the app goes to `#/login?next=<where you were>`. Views don't
need to handle 401 themselves (just don't show an error card for `err.status === 401`).

## Session and permissions (`core/session.js`)

```js
import { getUser, getConfig, can, canView, hospitalName, homePath, onSession } from '../core/session.js';
if (can('doctors.create')) …            // hide / disable actions the role can't use
hospitalName()                          // from GET /config (setup / admin settings), falls back to config.js
const off = onSession(({ user, config, reason }) => …);   // sign-in, sign-out, expiry, settings change
```

- **One permission map** (`PERMISSIONS`) mirrors the contract table: `patients.register`, `patients.pay`,
  `queue.advance`, `doctors.create`, `doctors.availability`, `appointments.create`, `appointments.pay`,
  `appointments.status`, `payments.order`, `predict`, `users.manage`, `admin.backup`, `admin.settings`.
  Never test `user.role` directly in a view: add or reuse an action. The server enforces the same table;
  the UI only avoids offering what would fail.
- **Routes:** `canView(id)` hides nav items and replaces screens a role can't use with a polite
  "You don't have access" card (`register` needs `patients.register`, `staff` needs `users.manage`,
  `doctors` needs `doctors.view`, `departments` needs `departments.view`). A nav group whose links are all
  hidden loses its heading too.
- **Today:** doctors see Dashboard, Queue, Appointments, AI Prediction and the display board only (no Register,
  Doctors, Departments, Book / Collect payment); reception can't add doctors or open Staff & settings. Doctors land on
  `#/queue?department=<their department>` (`homePath()`).
- **Boot** (main.js): `refreshSession()` loads `/config` and `/auth/me` in parallel, then the router starts with a
  **guard**: `needs_setup` → `#/setup`; signed out on a non-public route → `#/login?next=…`; `must_change_password`
  → `#/change-password` before anything else. Public routes: `login`, `signup`, `setup`, `display`.
  A non-secret `localStorage.mediflow_session_hint` skips the `/auth/me` call on browsers that never signed in.

## Auth screens (`views/login|signup|setup|change-password.js`)

Full screen (`body.is-auth` hides sidebar + topbar), built with `authLayout()` from `views/auth/shell.js`: a
fixed-dark brand panel (logo, hospital name, three value lines, a sample "now serving" board that advances
a token every few seconds, static under reduced motion) and the form card; below 900 px the panel becomes a
slim header band. Styles: `css/views/auth.css` (`.auth-`), shared password bits in `css/session.css` (`.pw-`).

- Native `<form novalidate>` + our inline errors (`setFieldErrors`): Enter submits, the first bad field gets
  focus, errors are linked with `aria-describedby`. Server messages are shown as-is in a notice.
- Autocomplete: `username`, `current-password`, `new-password` (the change-password form carries a hidden
  `username` field for password managers).
- Login: show/hide password, caps-lock warning, 429 lockout shows the unlock time and disables the button,
  403 pending/disabled explained, "Create staff account" only when `allow_signup`, demo chips in `demo_mode`.
- Change password: forced full-screen variant (`#/change-password`) and the normal modal
  (`openChangePasswordModal()` from the account menu); both use `changePasswordFields()` + `submitChangePassword()`.

## CSP rules (the server sends a strict Content-Security-Policy)

`script-src 'self'` and `font-src 'self'`, so:

1. **No inline `<script>` blocks and no inline event handlers** (`onclick=`, `onload=` …, `javascript:` URLs).
   Bind events with `addEventListener` (delegation from the view root is the usual pattern). Inline `style=""`
   attributes are allowed (`style-src 'unsafe-inline'`).
2. **No CDN fonts, scripts or styles.** Fonts are self-hosted (`assets/fonts`, `css/fonts.css`, latin subset,
   `font-display: swap`); the app also works on a hospital LAN with no internet. Razorpay Checkout is the only
   allowed external script.
3. Anything that must run before first paint goes in a classic file like `js/boot-theme.js`.

## Polling (`core/poller.js`)

```js
const poller = createPoller(async () => render(await api.queue.get(dept)), POLL.queue);
poller.start();          // runs now, then every interval after each call settles (never overlaps)
await poller.refresh();  // run immediately, e.g. right after "Call next"
poller.stop();           // REQUIRED in your cleanup function
```
It pauses while the tab is hidden and runs as soon as the tab is visible again. Errors thrown by `fn` are
logged and swallowed, so render your own error state inside `fn`.
Intervals: `POLL.dashboard` 10 s, `POLL.queue` 5 s, `POLL.display` 5 s, `POLL.health` 15 s.

## Store and events (`core/store.js`)

```js
import { getDepartments, on, emit, getHealth } from '../core/store.js';
const depts = await getDepartments();      // cached 30 s; getDepartments(true) for live counts
const off = on('data:changed', reload);     // returns an unsubscribe fn: call it in cleanup
emit('data:changed', { source: 'queue' });  // after EVERY successful write action
```
Events: `data:changed`, `health` (`{ online, modelLoaded, data, error }`), `theme:changed` (`'light' | 'dark'`), `route:changed`,
`session:changed` (use `onSession()`), `users:changed` (`{ pending? }`, Staff badge), `theme:toggle` (`{ origin }`, screens without the topbar).

## Payments (`core/payment.js`)

The front desk records money it **actually received**. Nothing is simulated: there is no demo mode.
The server decides every amount and issues the receipt number (`RCPT-YYYYMMDD-NNNN`, stored as
`payment_id`); the client only says *how* the patient paid.

```js
import { collectPayment } from '../core/payment.js';

const payment = await collectPayment({
  purpose: 'registration',                 // 'registration' | 'appointment'
  amount: dept.consultation_fee,           // shown large, informational only
  name, mobile,                            // shown on the sheet, prefilled in Razorpay
  context: { department: dept.name },      // appointment: { appointment_id, department }; optional label
});
if (!payment) return;                      // sheet closed: keep the form as it is
await api.patients.register({ ...form, payment });        // or payment: null = pay later
await api.appointments.confirmPayment(id, payment);       // 409 → "Already paid"
```

It resolves a contract **Payment object** or `null`:

| method | object | sheet |
|---|---|---|
| Cash | `{ method: 'cash' }` | "Collect ₹600 in cash, then mark it as paid" |
| UPI | `{ method: 'upi', reference? }` | UPI QR + UPI ID when `config.payments.upi_id` is set; optional UTR |
| Card | `{ method: 'card', reference? }` | optional last 4 digits / slip no. |
| Online | `{ method: 'online', razorpay_order_id, razorpay_payment_id, razorpay_signature }` | only when `config.payments.online` |

- **Config** comes from `GET /api/config → payments` (`counter_methods`, `upi_id`, `upi_payee`, `online`,
  `razorpay_key_id`), read through `core/session.js` (`getConfig()`), with a one-off fetch as fallback
  (`loadAppConfig()` / `getPaymentConfig()`).
- **UPI QR** encodes `upi://pay?pa=<upi_id>&pn=<payee>&am=<amount>&cu=INR&tn=<purpose - patient>`, generated
  locally by `js/vendor/qrcode-generator.js` (Kazuhiko Arase, MIT, vendored unmodified with its license
  header) and drawn as an inline SVG, always black on white (both themes). `upiUri()` and `qrSvg()` are exported.
- **"Mark as paid"** is the confirmation: staff press it only after the money is in hand / visible on the
  hospital's UPI phone or card slip. A reference is optional, ≤ 64 chars.
- **Online (Razorpay)**: `POST /payments/order` (`purpose: 'registration'` + department, or `'appointment'` +
  `appointment_id`), then `checkout.js` is loaded lazily from `checkout.razorpay.com` (allowed by the CSP)
  and opened with `order_id` + `key_id`. The sheet hides itself while Checkout is open. Dismiss / failure /
  503 / Checkout not loading show a notice in the sheet and nothing is recorded. The server verifies the
  signature; a rejected payment (400 "Payment could not be verified") is never reused. A **new** appointment
  has no id yet, so Online is disabled there ("After booking"): book, then Collect from the schedule.
- **Retries**: if the save fails after money was taken (validation error, network), the view keeps the
  Payment object and reuses it on the next attempt so the patient is not asked twice (register:
  "Register (fee received)"; appointments form: "Book with ₹X received"; schedule row: "received, not saved").
- `methodLabel(method)` gives "Cash" / "UPI" / "Card" / "Online" for rows, drawer and slip.

Where payments appear:

- **Register**: "Collect ₹X & Register" or **Pay later** (`payment: null`, toast warns the fee is due). The
  token slip is also the receipt: receipt no, amount, method, reference, paid time, plus the estimated wait
  printed at registration (`estimate_at_registration_min`). An unpaid slip prints "Fee due ₹X"; if the fee is
  then collected in the drawer the slip on screen switches to the receipt. Print CSS (register.css) fits an
  80 mm thermal roll (≈72 mm printable, pure black, no fills) and gives A5/A4 a larger slip with a cut line.
- **Patient drawer**: receipt no, method, reference / Razorpay id, paid time; unpaid visits get a "Fee due"
  badge and **Collect payment** (`can('patients.pay')`) → `POST /patients/{token}/confirm-payment`.
- **Appointments**: "Collect fee & Book" or "Book, pay later"; Scheduled rows have **Collect** →
  confirm-payment; paid rows show amount + method and the receipt no (hover: paid time, reference).
  409 → "Already paid" warning and a refresh.

## Toast, modal, drawer

```js
toast.success('Patient registered', { title: 'Token T009' });
toast.error(err.message);  toast.info('…');  toast.warning('…');

const m = openModal({
  title: 'Add doctor', description: 'New doctors start as available.', size: 'md',  // sm | md | lg
  body: html`<form class="stack">…</form>`,
  actions: [
    { label: 'Cancel', variant: 'ghost' },
    { label: 'Add doctor', variant: 'primary', icon: 'plus', type: 'submit',
      onClick: async ({ body, close }) => { await api.doctors.create(read(body)); } },  // return false to keep it open
  ],
});
// m.el, m.body, m.close(), await m.closed
// type: 'submit' runs native validation first; Enter in the form triggers it; the button spins while onClick runs;
// a thrown error keeps the modal open and shows a toast.

if (await confirmDialog({ title: 'Cancel appointment?', message: 'This cannot be undone.', confirmLabel: 'Cancel appointment', tone: 'danger' })) { … }

openPatientDrawer('T009');   // details, badges, queue position + estimated wait, status timeline, payment, Start/Complete
openDrawer({ title, subtitle, body, footer, width });   // generic: returns { setBody, setHeader, setFooter, close }
```

## UI helpers (`components/ui.js`). Each returns SafeHtml.

```js
statusBadge('In Consultation')                       // patient or appointment status, tone mapped
priorityBadge('Emergency')                           // solid red with siren; { hideNormal: true } hides Normal
badge('Model', 'consult', 'cpu')                     // generic: tones waiting called consult done danger neutral primary
deptChip('Cardiology', { size: 'sm' })               // colour + icon chip
deptIcon('Cardiology', { size: 40 })                 // tinted icon square
avatar('Dr. Meera Kulkarni', { color: deptMeta(d).color, size: 44 })
tokenTag('T009', { size: 'lg' })                     // sizes: '' | md | lg | xl
statCard({ label: 'Waiting', value: 7, icon: 'users', tone: 'waiting', hint: 'across 4 departments', compact: false })
emptyState({ icon: 'calendar', title: 'No appointments', text: '…', action: { label: 'Book one', href: '#/appointments', icon: 'calendar-plus' } })
errorState({ message: err.message })                 // then bind el.querySelector('[data-action="retry"]')
skeleton(4, { avatar: true })
sectionHeader('Department load', html`<a class="btn btn-ghost btn-sm" href="#/queue">View queue</a>`, { subtitle: 'Live', icon: 'activity' })
segmented('gender', ['Male', 'Female', 'Other'], 'Female', { label: 'Gender' })   // radio inputs: FormData works
switchControl({ name: 'emergency', label: 'Emergency', hint: 'Called first', checked: false })
progressBar(3, 10, { tone: 'warning' })
kbd('Ctrl', 'K');  spinner({ size: 20 })
icon('heart-pulse', { size: 18, cls: '', label: '' })   // see ICON_NAMES in icons.js for the full list
```

Formatting (`core/utils.js`): `formatTime(iso)` "10:15 AM" (also takes "HH:MM"), `formatDate(iso)` "3 Dec 2026",
`relativeTime(iso)` "5 min ago", `minutesSince(iso)`, `formatMinutes(min)` "~35 min" / "1 h 10 min",
`inr(n)` "₹1,200", `todayISO()`, `initials(name)`, `plural(n, 'patient')`, `debounce(fn, ms)`, `$(sel, root)`, `$$(sel, root)` (array), `parseISO(v)`.

## CSS cheat-sheet (components.css)

| group | classes |
|---|---|
| Layout | `.view-stack` `.view-header` `.view-title` `.view-sub` `.view-actions` `.page-grid` (+ `.is-even` `.is-aside-left`, child `.is-sticky`) `.grid-2` `.grid-3` `.grid-4` `.grid-auto` (`style="--min: 260px"`) `.stack` (`-xs -sm -lg`) `.row` (`-sm -lg -wrap -between -end -center -start`) `.spacer` |
| Cards | `.card` (`.is-flush` `.card-interactive`) `.card-header` `.card-title` `.card-sub` `.card-footer` `.card-inset` `.section-header` `.divider` |
| Buttons | `.btn` + `.btn-primary` `.btn-secondary` `.btn-ghost` `.btn-soft` `.btn-success` `.btn-danger` `.btn-danger-ghost`, sizes `.btn-sm` `.btn-lg` `.btn-icon` `.btn-block`, `.btn-group`; set `aria-busy="true"` for the spinner |
| Forms | `.form-grid` (`.span-2`) `.field` (`.has-error`) `.label` (`.req` `.optional`) `.input` `.select` `.textarea` (`-sm`) `.hint` `.error-text` `.input-group` + `.input-icon` / `.input-addon` `.range` `.segmented` (`-sm`) `.switch` (`.switch-danger` `.switch-success`); `aria-invalid="true"` turns a control red |
| Status | `.badge` + `.badge-waiting` `-called` `-consult` `-done` `-danger` `-neutral` `-primary`, `.badge-strong` `.badge-outline` `.badge-sm` `.badge-lg` `.badge-dot`; `.notice` + `-info -success -warning -danger -neutral`; `.live-dot` |
| Chips/tabs | `.chip` `.chip-dept` `.chip-sm` `.chip-lg` `.chip-filter` (`aria-pressed="true"`) `.chip-count`; `.tabs` (`.tabs-pill`) `.tab` (`aria-selected="true"`) `.tab-count` |
| Data | `.table-wrap` `.table` (`.table-compact`, cells `.num` `.is-num` `.cell-actions`) `.stat-card` (`.stat-card-compact`, `tone-*`) `.kv` `.kv-row` `.timeline` `.progress` `.progress-bar` `.progress-stack` (`-sm -lg`) |
| Identity | `.token` (`-md -lg -xl`) `.avatar` `.dept-icon` `.ticket` (wrap in `.ticket-wrap` for shadow) `.ticket-divider` |
| States | `.empty` (`-compact`) `.error-card` `.skeleton` `.skeleton-line` `.skeleton-block` `.skeleton-circle` `.spinner` `.kbd` |
| Tones | `.tone-primary` `-waiting` `-called` `-consult` `-done` `-success` `-warning` `-info` `-danger` `-neutral` set `--tone` / `--tone-bg` for stat cards, progress bars and your own elements |
| Text | `.mono` `.num` (tabular mono) `.text-2` `.text-3` `.muted` `.text-primary` `-success -warning -danger -info` `.text-xs` `.text-sm` `.text-lg` `.fw-*` `.truncate` `.nowrap` `.sr-only` |
| Print | `.print-slip` is the ONLY thing printed (`window.print()`); `.print-only` is hidden on screen and shown in print; `.no-print` inside the slip is hidden. Keep the slip inside the view, not inside a modal. |

## Rules

1. **Add your view's CSS only in `css/views/<view>.css`**, prefixed with your view prefix
   (`.dash-` `.reg-` `.queue-` `.appt-` `.predict-` `.doc-` `.depts-` `.board-` `.staff-` `.auth-`). Don't edit the foundation files.
   If you need a new shared component, ask.
2. Use tokens (`var(--surface-2)`, `var(--text-3)`, `var(--r-lg)`), never raw hex, and check dark mode with the topbar toggle.
   Department colour comes from `var(--dept)` (`deptStyle(name)`), tinted with `color-mix(in srgb, var(--dept) 12%, transparent)`.
3. Every async action: `aria-busy` on the button, a toast for success or error, then `emit('data:changed')`.
4. Loading shows `skeleton()`, empty shows `emptyState()`, API down shows `errorState()` with Retry.
5. Cleanup: stop pollers, clear intervals, call the unsubscribe functions, remove `document` listeners.
6. Tokens, numbers, money and times go in mono (`.num` / `.mono` / `tokenTag`). Badges always carry text, so colour is never the only signal.
7. Icon-only buttons need `aria-label`. Test at 380 px wide.
8. In `html```, `true`/`false`/`null` render as nothing (so `${cond && html`…`}` works). For attribute
   values write `aria-pressed="${String(isActive)}"`.
9. A modal action with `type: 'submit'` runs native `reportValidity()` first: use `aria-required`
   instead of `required` when you want your own inline errors to show.

## Motion (`js/core/motion.js`, `css/motion.css`)

Motion explains a change — something arrived, moved or updated. It never delays work and is
skipped entirely under `prefers-reduced-motion` (the helpers check it for you).

| Helper | Use it for | Rule |
|---|---|---|
| `stagger(container, selector, { step })` | Card grids / lists on **first render** | Never on poll refreshes. 30–40 ms step, max 12 items staggered |
| `animateNumber(el, value, { format, decimals })` | KPI and stat values | First call counts up from 0, later calls tween from the previous value. Returns `true` if the value changed |
| `flashChange(el)` | A live value that just changed on a poll | Pair with `animateNumber`'s return value. Small elements only |
| `flip(root, mutate)` | Items that move between lists (queue columns, reorder) | Give each item `data-flip-key="<token or id>"`; do the re-render inside `mutate` |
| `drawPath(path, { duration })` | SVG lines (charts, decorative ECG) | First render only |
| `withViewTransition(update)` | Swapping a whole panel (e.g. form → token card) | Optional; falls back to an instant swap |
| `progress.start()/done()` | Already wired: every non-GET request and every screen load | Don't call it for polls |
| `revealOnScroll(root, selector)` | Below-the-fold panels | Returns a disconnect fn — call it in cleanup. Above-the-fold items reveal at once |
| `data-spotlight` attribute | Cards that should get the cursor light (`.stat-card`, `.doc-card`, `.depts-card` have it already) | Hover-capable devices only; don't put it on form cards |
| `swapText(el, text)` | Text that changes in place (titles, labels) | Glides only when the text actually changes |
| `splitFlap(el, text, { from })` (`core/split-flap.js`) | Token numbers that change (display board, issued ticket) | Only changed characters flip; returns to plain text afterwards |

If a view sets its own `transition` on a spotlight card, include `--spot 320ms` in that list, otherwise
the cursor light snaps instead of fading. `flashChange` pulses the value's colour; add `.motion-ring`
for a ring around pill-shaped wrappers instead.

Premium details already global (css/motion.css): boot splash, focus-in screen entrance, primary-button
sheen on hover, spring modals with deeper blur, sidebar icon micro-motion, softer input focus ring.

Durations: entrances ≤ 320 ms, moves ~380 ms, number tweens ≤ 700 ms. Easing `var(--ease-out)`.
No infinite animations except "live" indicators (`.live-dot`, the Called pulse on the board).
`drawPath` measures with `getTotalLength()`, so don't combine it with `vector-effect: non-scaling-stroke`.
`slidingMarker` doesn't watch for resizes — call the returned `update()` from a ResizeObserver if the bar can reflow.

## Colour roles

Colour has **one job per form**, so status is never confused with a department:

* **Status colours** (`--waiting`, `--warning`/called, `--info`/consult, `--success`, `--danger`) own:
  badges, row left-edges, filled count pills, alert notices, meters that mean "good/bad".
* **Department colours** (`var(--dept)`) are an **identity accent only**: the icon tile, a small dot, a
  thin top border on a card, chart bars. Never a left edge (that means Emergency), never a filled count
  pill, never a large tinted panel.
* **Primary blue** is for actions and the active/selected state.
* Inactive filter chips and tabs are neutral (surface + text-2) with a coloured dot/icon; only the
  active one gets a tint.
