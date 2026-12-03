# MediFlow UI Spec (v3.0)

Vanilla HTML/CSS/ES-module JavaScript. **No build step, no framework, no CDN JS libraries.**
Fonts from Google Fonts with system fallbacks (the app must still look right offline).
Every interpolated string goes through the `html` tagged template (auto-escaping) — no raw
user data into `innerHTML`.

## 1. Visual direction — "clinical calm"

Calm, precise, trustworthy. White and cool-grey surfaces, deep ink-navy text, one confident
medical blue, semantic colours used sparingly for status. Generous whitespace, 12–16 px radii,
soft layered shadows, subtle 150–250 ms transitions, no gratuitous gradients (one restrained
gradient allowed in the dashboard hero and the display board). Report continuity: blue-and-white.

### Tokens (`css/tokens.css`, CSS custom properties on `:root`, dark theme on `[data-theme="dark"]`)

| Token | Light | Use |
|---|---|---|
| `--bg` | `#F4F7FB` | page background |
| `--surface` | `#FFFFFF` | cards |
| `--surface-2` | `#F8FAFD` | inset areas, table headers |
| `--border` | `#E3E9F2` | hairlines |
| `--text` | `#0E1B2E` | primary text |
| `--text-2` | `#4A5A73` | secondary |
| `--text-3` | `#8494AD` | muted / labels |
| `--primary` | `#1660E8` | brand, primary buttons, focus |
| `--primary-600` | `#0F4FC7` | hover |
| `--primary-50` | `#EBF2FF` | tinted backgrounds |
| `--success` | `#0E9F6E` (bg `#E7F8F1`) | Completed, available, online |
| `--warning` | `#D97706` (bg `#FEF5E6`) | Called |
| `--info` | `#7C3AED` (bg `#F3EEFF`) | In Consultation |
| `--waiting` | `#1660E8` (bg `#EBF2FF`) | Waiting |
| `--danger` | `#E11D48` (bg `#FFEDF1`) | Emergency, errors, Cancelled |
| radii | `--r-sm 8px · --r 12px · --r-lg 16px · --r-xl 22px` | |
| shadows | `--shadow-1` (cards), `--shadow-2` (hover/popovers), `--shadow-3` (modals) | |
| fonts | `--font: "Plus Jakarta Sans", system-ui, …` · `--mono: "JetBrains Mono", ui-monospace, …` | tokens & numbers in mono with `tabular-nums` |

Dark theme: bg `#0B1220`, surface `#111A2B`, surface-2 `#0E1626`, border `#1F2A3F`, text `#E6ECF5`,
text-2 `#A3B1C6`, text-3 `#6B7A93`, primary `#4C8DFF`; semantic bg colours become 15 % alpha tints.

### Department identity (`js/core/departments.js`)
Each department has a colour + icon used on chips, cards, bars and the display board:
General Medicine `#1660E8` stethoscope · Cardiology `#E11D48` heart-pulse · Orthopedics `#D97706` bone ·
Dermatology `#DB2777` sparkles · Pediatrics `#0E9F6E` baby · Neurology `#7C3AED` brain · ENT `#0891B2` ear.

## 2. Shell (`index.html` + `css/layout.css`)

* **Sidebar** 256 px, white, logo mark + "MediFlow" wordmark + "Hospital Intelligence" caption.
  Groups: **Main** — Dashboard, Register Patient, Queue, Appointments, AI Prediction;
  **Hospital** — Doctors, Departments; **Display** — Queue Display Board (opens `#/display`).
  Active item: primary-50 background, primary text, 3 px left indicator. Footer: model status pill.
  Collapses to an off-canvas drawer under 1024 px (hamburger in topbar).
* **Topbar** sticky, blurred translucent surface: page title + subtitle (from the view), token
  quick-lookup input (`/` or `Ctrl+K` focuses it; Enter opens the patient drawer), live clock,
  health badge ("Online · AI ready" green / "Offline" red, from `/api/health` every 15 s), theme toggle.
* **View outlet** `<main id="view">`, max-width 1440 px, 28 px padding; views fade/slide in (180 ms).
* `#/display` hides sidebar + topbar (body class `is-display`).
* Print CSS: only `.print-slip` is printed (token slip).

## 3. Core JS modules (foundation — implemented first, used by every view)

```js
// core/api.js
export class ApiError extends Error { status; details }   // message is human readable (422 flattened)
export const api = {
  health(), departments(), stats(), activity(limit),
  patients: { register(body), list(params), get(token), confirmPayment(token, body), start(token), complete(token) },
  queue: { get(dept), callNext(dept) },
  display(),
  doctors: { list(dept), create(body), setAvailability(id, available) },
  appointments: { create(body), list(params), setStatus(id, status), confirmPayment(id, body) },
  predict(body), modelInfo(),
};

// core/router.js — hash router
// views export default { id, title, subtitle, mount(el, ctx) }  ; mount may return a cleanup fn
// ctx = { navigate(path), query: URLSearchParams }        e.g. #/register?department=Cardiology

// core/poller.js
export function createPoller(fn, intervalMs) // → { start(), stop(), refresh() }; pauses while tab hidden

// core/store.js
export function getDepartments(force = false)   // cached GET /api/departments
export function on(event, cb) / emit(event, payload)   // 'data:changed' after any write action

// core/payment.js
export function collectPayment({ amount, purpose, name, mobile })
//   → Promise<{ payment_id, amount, mode: 'razorpay' | 'demo' } | null (cancelled)>
//   Real Razorpay Checkout if config.RAZORPAY_KEY is a real key and checkout.js loads,
//   otherwise a polished demo-payment modal (UPI / Card / Cash choice, amount, 900 ms processing
//   state, success tick) returning payment_id "DEMO_<timestamp>_<rand4>".

// core/utils.js
html`...` (auto-escape tagged template; arrays joined; raw(str) to opt out), escapeHtml,
formatTime(iso) "10:15 AM", formatDate(iso) "3 Dec 2026", relativeTime(iso) "5 min ago",
minutesSince(iso), formatMinutes(min) "~35 min" / "1 h 10 min", inr(n) "₹1,200",
todayISO(), initials(name), debounce(fn, ms), $(sel, root), $$(sel, root)

// components/icons.js   icon(name, { size = 18, cls = '' }) → SVG string (Lucide-style, stroke 1.75)
// components/toast.js   toast.success|error|info|warning(message, { title })
// components/modal.js   openModal({ title, body, actions, size }) → { el, close }
//                       confirmDialog({ title, message, confirmLabel, tone }) → Promise<boolean>
// components/drawer.js  openPatientDrawer(token) — side panel with patient details + status timeline
// components/ui.js      statusBadge(status), priorityBadge(priority), deptChip(name), avatar(name),
//                       statCard({ label, value, icon, tone, hint }), emptyState({ icon, title, text, action }),
//                       skeleton(rows), sectionHeader(title, actionsHtml), segmented(name, options, value)
```

CSS component classes (in `css/components.css`): `.card`, `.card-header`, `.btn` (+ `.btn-primary`,
`.btn-ghost`, `.btn-danger`, `.btn-success`, `.btn-sm`, `.btn-icon`, `[aria-busy=true]` spinner),
`.field`, `.input`, `.select`, `.textarea`, `.label`, `.hint`, `.error-text`, `.segmented`, `.switch`,
`.badge` (+ tone modifiers `-waiting -called -consult -done -danger -neutral`), `.chip`, `.tabs`/`.tab`,
`.table`, `.stat-card`, `.empty`, `.skeleton`, `.kbd`, `.progress`, `.grid-2/3/4`, `.stack`, `.row`.

## 4. Screens

1. **Dashboard** `#/dashboard` — hero band (greeting by time of day, date, short summary
   "7 patients waiting across 4 departments", buttons Register patient / Book appointment /
   Open display board). Row of 4 stat cards: Waiting, In consultation, Completed today, Appointments
   today. Secondary row of 3 compact metrics: Avg wait today, Revenue today, Doctors on duty (x/9).
   Grid: **Department load** (bar per department: waiting + in-consultation stacked, est. wait for a new
   arrival on the right) · **Registrations today** (SVG bar chart hours 8–20, current hour highlighted) ·
   **Live activity** (server activity feed with type icons + relative time). Polls every 10 s.
2. **Register Patient** `#/register` — form card (name, age, gender segmented, mobile, place,
   department select, priority switch "Emergency"), inline validation mirroring backend rules.
   Side "Visit summary" card updates live: department chip, consultation fee, patients waiting,
   doctors available, estimated wait if registered now. Submit "Pay ₹600 & Register" →
   `collectPayment` → register → **token card** (large mono token, department, position, est. wait,
   priority, Print slip button using print CSS, Register another button). Accepts `?department=`.
3. **Queue** `#/queue` — department tabs with waiting-count pills (accepts `?department=`), header
   "Call next" primary button, three columns: **Waiting** (position, token, name, priority badge,
   waited-for, estimated wait), **Called** (Start button), **In consultation** (elapsed timer, Complete
   button). Emergency rows have a red left edge. Token status lookup card. Polls every 5 s.
4. **Appointments** `#/appointments` — booking form (patient name, mobile, department, doctor select
   filtered by department showing availability, date min today, time input plus quick slot chips,
   reason), fee shown, "Pay ₹1,200 & Book" or "Book, pay later". List panel with date picker
   (default today) and status tabs (All/Scheduled/Confirmed/Completed/Cancelled); row actions:
   Collect payment (Scheduled), Mark completed, Cancel (confirm dialog). Accepts `?department=`.
5. **AI Prediction** `#/predict` — inputs as range slider + number pairs (queue 0–60, service time
   5–60, hour 0–23, doctors 1–10), "Fill from live queue" department select (reads `/api/queue/{d}`).
   Result panel: large minutes number, range badge (in / outside training range), source. "What-if"
   SVG line chart: predicted wait vs queue size 0–40 (step 5) for current other inputs. Model card from
   `/api/model/info`: MAE, RMSE, R², samples, trained at, feature-importance bars, honest synthetic-data note.
6. **Doctors** `#/doctors` — department filter chips + search, card grid (avatar initials in
   department colour, name, qualification, department chip, availability switch), "Add doctor" modal.
7. **Departments** `#/departments` — 7 cards with department colour/icon, consultation & appointment
   fee, doctors available/total, waiting now, est. wait for new patient, buttons Register / Book / View queue.
8. **Display board** `#/display` — full-screen TV layout, dark navy by default with a light "daylight" option (sun/moon button, remembered per screen): hospital name, big clock, grid of
   department tiles with **Now serving** tokens (large mono), **Up next** tokens, waiting count and
   est. wait. Newly called tokens flash for 6 s; optional voice announcement toggle
   (`speechSynthesis`: "Token T 0 0 9, please proceed to Cardiology"). Exit button. Polls every 5 s.

## 5. Quality bar

* Every async action: button `aria-busy` spinner, success/error toast, then `emit('data:changed')`.
* Loading → skeletons; empty → `emptyState`; API down → friendly error card with Retry.
* Keyboard accessible, visible focus ring (`--primary` 2 px outline offset 2 px), `aria-label`s on icon
  buttons, colour is never the only signal (badges carry text).
* Responsive down to 380 px wide. Respect `prefers-reduced-motion`.
