# MediFlow API Contract (v4.0)

Source of truth for backend and frontend. All endpoints are under the prefix **`/api`**.
JSON in, JSON out. Timestamps are local time ISO strings without timezone, seconds precision:
`"2026-12-03T10:15:42"`. Dates `"YYYY-MM-DD"`, times `"HH:MM"`. Money is integer rupees.

## Authentication model

- Staff sign in with **username + password**. A successful login sets an **HttpOnly** cookie
  `mediflow_session` (`SameSite=Lax`, `Path=/`, `Secure` when `cookie_secure` is on, `Max-Age` =
  `session_hours`, default 12 h — one shift). Sessions are stored server-side (only a SHA-256 hash of
  the random token is kept), so logout and deactivation revoke them immediately.
- Every **unsafe** request (`POST/PUT/PATCH/DELETE`) to `/api` must carry the header
  `X-Requested-With: MediFlow` (CSRF guard — a custom header forces a CORS preflight), else **403**
  `"Missing X-Requested-With header"`. This includes login, signup and setup.
- Passwords: 8–128 chars, at least one letter and one digit. Stored as `scrypt` hashes.
- Roles: `admin`, `reception`, `doctor`. Account status: `active`, `pending` (self-signup awaiting
  approval), `disabled`. Only `active` accounts can sign in.
- **Public endpoints** (no session needed): `GET /health`, `GET /config`, `GET /display`,
  `GET /setup/status`, `POST /setup`, `POST /auth/login`, `POST /auth/signup`, `POST /auth/logout`.
  Everything else needs a session → **401** `"Not signed in"`; wrong role → **403**
  `"Your role (doctor) cannot do this"`.

### Permissions (writes; every signed-in role can use every `GET` except where noted)

| Endpoint | admin | reception | doctor |
|---|:-:|:-:|:-:|
| `POST /patients/register`, `POST /patients/{t}/confirm-payment` | ✓ | ✓ | |
| `POST /patients/{t}/start`, `POST /patients/{t}/complete`, `POST /queue/{d}/call-next` | ✓ | ✓ | ✓ |
| `POST /doctors` | ✓ | | |
| `PUT /doctors/{id}/availability` | ✓ | ✓ | |
| `POST /appointments`, `POST /appointments/{id}/confirm-payment` | ✓ | ✓ | |
| `PUT /appointments/{id}/status` | ✓ | ✓ | ✓ |
| `POST /payments/order` | ✓ | ✓ | |
| `POST /predict-waiting-time` | ✓ | ✓ | ✓ |
| `/users` (all methods, incl. GET), `GET /admin/backup`, `PUT /admin/settings` | ✓ | | |

The table lives in one place in the backend (`app/core/permissions.py`); a test asserts every
`/api` route is either public or listed. A route missing from the table is denied (403).

## Error format

FastAPI default shape `{"detail": "..."}`.

| Status | When |
|--------|------|
| 400 | Business rule broken (invalid appointment status, doctor not in department, past date, unknown department, payment not verified) |
| 401 | Not signed in / session expired / wrong username or password |
| 403 | Signed in but role not allowed; account pending/disabled at login; missing CSRF header; setup already done |
| 404 | Unknown token / id, or no waiting patient on call-next |
| 409 | Invalid patient status transition; already paid; username taken |
| 422 | Pydantic validation failed (shape/range) |
| 429 | Too many failed logins (5 per username+IP in 15 min) — `Retry-After` header set (seconds), detail `"Too many failed sign-in attempts — try again in N min"` |
| 502 | Payment gateway (Razorpay) unreachable or failed (`POST /payments/order`) |
| 503 | Online payments not configured; model missing (predict only) |

## Shared objects

### User
```json
{ "id": 2, "username": "asha", "full_name": "Asha Patil", "role": "reception",
  "department": null,               // doctors: their department (opens their queue by default)
  "status": "active",               // active | pending | disabled
  "must_change_password": false,
  "created_at": "2026-12-03T09:00:00", "last_login_at": "2026-12-03T09:05:11" }
```
`username`: 3–32 chars, lowercase `a-z 0-9 . _ -`, starts with a letter, unique (case-insensitive).

### Payment (request body fragment)
Counter payment collected at the desk:
```json
{ "method": "cash" }                                  // or "upi" | "card"
{ "method": "upi", "reference": "UTR 4021 9988 7711" } // optional reference ≤ 64 chars
```
Online payment through Razorpay (only when configured, see `POST /payments/order`):
```json
{ "method": "online", "razorpay_order_id": "order_N…", "razorpay_payment_id": "pay_N…",
  "razorpay_signature": "hex…" }
```
The **server decides the amount** (department consultation fee for registration, appointment fee for
appointments); the client never sends an amount. Online payments are verified with
HMAC-SHA256(`order_id|payment_id`, key secret) and the order must have been created by this server for
the same amount and not used before (else **400** `"Payment could not be verified"`).
Every recorded payment gets a server receipt number `RCPT-YYYYMMDD-NNNN` (sequential per day across
patients and appointments), stored as `payment_id`.

### Patient
```json
{
  "id": 9, "token": "T009",
  "name": "Riya Sharma", "age": 34, "gender": "Female",
  "mobile": "9876543210", "place": "Pune",
  "department": "Cardiology", "priority": "Normal",
  "status": "Waiting",
  "registered_at": "2026-12-03T10:15:42", "called_at": null,
  "started_at": null, "completed_at": null,
  "payment_id": "RCPT-20261203-0007", "amount_paid": 600,
  "payment_method": "upi",          // cash | upi | card | online | null (unpaid)
  "payment_ref": "UTR 4021 9988 7711", // counter reference, or Razorpay payment id; null otherwise
  "paid_at": "2026-12-03T10:15:42",
  "estimate_at_registration_min": 38.0,  // the estimate printed on the ticket (kept for accuracy tracking)
  "queue_position": 3,            // null unless status == Waiting
  "estimated_wait_min": 41.5,     // null unless status == Waiting
  "estimate_source": "model"      // "model" | "heuristic" | null
}
```
`gender`: `Male | Female | Other`. `priority`: `Normal | Emergency`.
`status`: `Waiting | Called | In Consultation | Completed`.

### Doctor
```json
{ "id": 1, "name": "Dr. Anil Deshmukh", "department": "General Medicine",
  "qualification": "MBBS, MD", "available": true }
```

### Appointment
```json
{ "id": 4, "patient_name": "Kunal Patil", "mobile": "9822012345",
  "department": "Cardiology", "doctor_id": 3, "doctor_name": "Dr. Meera Kulkarni",
  "date": "2026-12-03", "time": "11:30", "reason": "Follow-up",
  "status": "Scheduled", "fee": 1200,
  "payment_id": null, "amount_paid": null, "payment_method": null, "payment_ref": null,
  "paid_at": null, "created_at": "2026-12-03T09:02:10" }
```
`status`: `Scheduled | Confirmed | Completed | Cancelled`.

---

## Setup (first run)

### `GET /api/setup/status` (public)
`{"needs_setup": true}` while the database has **no users**, else `false`.

### `POST /api/setup` (public, only while `needs_setup`) → **201** `{"user": User}` + session cookie
```json
{ "hospital_name": "Sai Multispeciality Hospital", "full_name": "Dr. R. Kulkarni",
  "username": "admin", "password": "…" }
```
Creates the first **admin** (active, `must_change_password: false`), stores the hospital name, and
signs them in. **403** `"Setup is already complete"` once any user exists.
If `MEDIFLOW_ADMIN_PASSWORD` is set, the server creates that admin at startup instead, so setup is
skipped (useful for automated deploys).

## Auth

### `POST /api/auth/login` → `{"user": User}` + session cookie
`{"username": "asha", "password": "…"}`. Username is case-insensitive.
Wrong credentials → **401** `"Invalid username or password"` (same message for unknown users).
`pending` → **403** `"Your account is waiting for admin approval"`; `disabled` → **403**
`"Your account has been disabled"`. Lockout → **429**. Updates `last_login_at`.

### `POST /api/auth/signup` → **201** `{"user": User}` (status `pending`, no cookie)
```json
{ "full_name": "Asha Patil", "username": "asha", "password": "…",
  "role": "reception", "department": null }
```
Staff self-signup. `role` ∈ `reception | doctor` (never admin); `department` required for doctors
(must be configured, 400), ignored otherwise. Username taken → **409**. Disabled when the admin turns
`allow_signup` off → **403** `"Sign-up is turned off — ask your administrator for an account"`.
Logged in the activity feed (`user_signup`) so admins see pending requests.

### `POST /api/auth/logout` → **204**
Revokes the current session (if any) and clears the cookie. Always succeeds.

### `GET /api/auth/me` → `{"user": User}` or **401**

### `POST /api/auth/change-password` → **204**
`{"current_password": "…", "new_password": "…"}`. Wrong current → **400**
`"Current password is incorrect"`. Clears `must_change_password` and revokes the user's *other*
sessions.

## Users (admin)

### `GET /api/users?status=` → [User] (pending first, then by full_name)
### `POST /api/users` → **201** User
`{"full_name", "username", "password", "role", "department"}` — created `active` with
`must_change_password: true` (temporary password handed over in person). `role` may be `admin`.
### `PATCH /api/users/{id}` → User
Any of `{"full_name", "role", "department", "status", "password"}`. `status` `active` approves a
pending signup; `disabled` revokes all their sessions. Setting `password` = admin reset → sets
`must_change_password: true` and revokes sessions. An admin cannot disable or demote **themselves**
(400 `"You cannot remove your own admin access"`), and the last active admin cannot be demoted or
disabled (400 `"At least one active admin is required"`). Doctors need a configured `department`
(400); other roles get `department: null`.

## Admin

### `GET /api/admin/backup` → `application/octet-stream`
Consistent SQLite snapshot (sqlite3 backup API), `Content-Disposition: attachment;
filename="mediflow-backup-YYYYMMDD-HHMM.db"`. Logged as `backup_downloaded`.

### `PUT /api/admin/settings` → Config (same shape as `GET /api/config`)
`{"hospital_name": "…", "allow_signup": true}` — either field optional. Stored in the database
(`app_settings` table) and overrides the environment default.

---

## System

### `GET /api/health` (public)
`{"status": "ok", "version": "4.0.0", "model_loaded": true, "server_time": "2026-12-03T10:15:42"}`

### `GET /api/config` (public)
```json
{ "hospital_name": "MediFlow Hospital", "version": "4.0.0",
  "environment": "production",          // development | production
  "demo_mode": false,
  "demo_accounts": [],                  // demo_mode only: [{"username","password","role"}]
  "allow_signup": true,
  "needs_setup": false,
  "payments": { "counter_methods": ["cash", "upi", "card"],
                "upi_id": "sai.hospital@okaxis",  // null → no UPI QR shown
                "upi_payee": "Sai Multispeciality Hospital",
                "online": false,                  // true when Razorpay keys are configured
                "razorpay_key_id": null } }
```

### `GET /api/departments`
Array, one entry per configured department, in configuration order:
```json
[{ "name": "Cardiology", "consultation_fee": 600, "appointment_fee": 1200,
   "avg_service_time": 20, "doctors_total": 2, "doctors_available": 1,
   "waiting": 3, "estimated_wait_new_min": 52.0 }]
```
`estimated_wait_new_min` = live estimate for a patient registering now (position = waiting + 1).

### `GET /api/stats`
```json
{
  "waiting": 7, "called": 1, "in_consultation": 1,
  "completed_today": 4, "registered_today": 13,
  "appointments_today": 3, "revenue_today": 5400,
  "avg_wait_today_min": 18.4,                 // mean(called_at - registered_at) of patients called today; null if none
  "doctors_available": 7, "doctors_total": 9,
  "by_department": [{ "department": "Cardiology", "waiting": 3, "in_consultation": 1 }],
  "hourly_registrations": [{ "hour": 8, "count": 0 }, … , { "hour": 20, "count": 1 }]
}
```
`by_department` lists all departments (zeros included). `hourly_registrations` covers hours 8–20
of today. `revenue_today` = sum of `amount_paid` of payments made today (`paid_at` today).

### `GET /api/activity?limit=20`
Newest first. `limit` 1–100, default 20.
```json
[{ "id": 31, "type": "patient_registered", "message": "T009 Riya Sharma registered — Cardiology",
   "token": "T009", "actor": "Asha Patil", "created_at": "2026-12-03T10:15:42" }]
```
`actor` = full name of the signed-in user who did it (null for system / signup events).
`type` ∈ `patient_registered, patient_called, consultation_started, consultation_completed,
payment_confirmed, appointment_booked, appointment_status, doctor_added, doctor_availability,
user_signup, user_created, user_updated, backup_downloaded, settings_changed`.

---

## Patients

### `POST /api/patients/register` → **201** Patient
```json
{ "name": "Riya Sharma", "age": 34, "gender": "Female", "mobile": "+91 98765-43210",
  "place": "Pune", "department": "Cardiology", "priority": "Normal",
  "payment": { "method": "cash" } }
```
Validation: `name` 2–100 chars (trimmed); `age` int 0–120; `gender` enum; `mobile` → strip spaces,
hyphens, brackets, then must match `^\+?\d{10,15}$`; `place` 2–100; `department` must be a configured
department (else **400**); `priority` default `Normal`; `payment` optional (null = pay later).
The stored mobile is the cleaned value. The server stores the estimate shown on the ticket and the
model inputs used for it (for live-accuracy tracking and retraining).

### `GET /api/patients?department=&status=&limit=50`
Array of Patient, newest first. `limit` 1–500.

### `GET /api/patients/{token}` → Patient (404 if unknown). Token lookup is case-insensitive.

### `POST /api/patients/{token}/confirm-payment` → Patient
Body = a Payment object. Already paid → **409** `"Already paid"`.

### `POST /api/patients/{token}/start`  — `Called → In Consultation`, else 409. → Patient
### `POST /api/patients/{token}/complete` — `In Consultation → Completed`, else 409. → Patient

---

## Payments

### `POST /api/payments/order` → `{"order_id", "amount", "currency": "INR", "key_id"}`
`{"purpose": "registration", "department": "Cardiology"}` or
`{"purpose": "appointment", "appointment_id": 4}`. The server computes the amount, creates a
Razorpay order (REST, amount in paise) and remembers it. `amount` in the response is rupees; open
Razorpay Checkout with `key: key_id, order_id` and send its `razorpay_order_id`,
`razorpay_payment_id`, `razorpay_signature` back as an `online` Payment object to
`POST /patients/register` (or `…/confirm-payment`). A registration order is tied to the department
(and its fee), an appointment order to that appointment; each order pays once.
**503** `"Online payments are not configured"` without keys; **502** if Razorpay is unreachable or
rejects the request; unknown department **400**; unknown appointment **404**; appointment already
paid **409** `"Already paid"`; cancelled appointment **400**.

---

## Queue

### `GET /api/queue/{department}`
400 for an unknown department.
```json
{ "department": "Cardiology", "avg_service_time": 20,
  "doctors_available": 1, "doctors_total": 2,
  "waiting": [Patient…],           // priority order, with queue_position + estimated_wait_min
  "called": [Patient…],            // oldest call first
  "in_consultation": [Patient…] }
```

### `POST /api/queue/{department}/call-next` → Patient (now `Called`, `called_at` set)
Picks the first Waiting patient in priority order. 404 `"No patients waiting in <dept>"` if empty.

### `GET /api/display` (public — tokens only, no patient names)
Waiting-room board, all departments:
```json
{ "server_time": "...", "hospital_name": "MediFlow Hospital", "departments": [
  { "department": "Cardiology",
    "now_serving": [{ "token": "T004", "status": "In Consultation" }, { "token": "T005", "status": "Called" }],
    "up_next": ["T009", "T011", "T012"],           // first 3 waiting tokens
    "waiting": 3, "estimated_wait_new_min": 52.0 } ] }
```

---

## Doctors

### `GET /api/doctors?department=` → [Doctor]
### `POST /api/doctors` → **201** Doctor
`{"name": "Dr. X", "department": "ENT", "qualification": "MBBS, MS (ENT)"}` — name 2–100,
qualification 2–100, department configured (400). New doctors are available.
### `PUT /api/doctors/{id}/availability` → Doctor
`{"available": false}`; 404 unknown id.

---

## Appointments

### `POST /api/appointments` → **201** Appointment
```json
{ "patient_name": "Kunal Patil", "mobile": "9822012345", "department": "Cardiology",
  "doctor_id": 3, "date": "2026-12-03", "time": "11:30", "reason": "Follow-up",
  "payment": null }
```
`doctor_id` optional — if null the first *available* doctor of the department is assigned (any doctor
of the department if none available), preferring a doctor who is free at that slot. Doctor must belong
to the department (400). Date must not be in the past, and a time earlier today is refused (400).
A doctor cannot hold two live (non-cancelled) appointments at the same date and time (400). `time` `HH:MM` 24h. `reason` optional ≤200. `fee` = appointment fee of department.
If `payment` is given the appointment is created `Confirmed`, otherwise `Scheduled`.
(Online payment for a new appointment: book first, then pay with `purpose: "appointment"`; an
`online` payment in this request → **400** `"Book the appointment first, then pay online"`.)

### `GET /api/appointments?department=&date=&status=` → [Appointment] ordered by date, time.
### `PUT /api/appointments/{id}/status` → Appointment
`{"status": "Completed"}`; unknown status → **400**; unknown id → 404.
### `POST /api/appointments/{id}/confirm-payment` → Appointment (status `Confirmed`)
Body = a Payment object. Already paid → **409**.

---

## Prediction

### `POST /api/predict-waiting-time`
```json
{ "queue_size": 5, "avg_service_time": 12, "hour_of_day": 11, "doctors_available": 2 }
```
Ranges: queue_size int 0–500, avg_service_time float >0 ≤240, hour_of_day int 0–23,
doctors_available int 1–100. Response:
```json
{ "predicted_wait_min": 35.0, "source": "model", "model": "RandomForestRegressor",
  "in_training_range": true,
  "note": "Estimate from a model trained on synthetic data — not validated on real hospital data." }
```
`in_training_range` false when any input lies outside the training ranges in model metadata.
503 `"Model not loaded"` only if the model file is missing (the live queue uses the heuristic instead).

### `GET /api/model/info`
```json
{ "loaded": true, "model": "RandomForestRegressor", "n_estimators": 100,
  "trained_at": "2026-12-03T09:00:00", "dataset": "synthetic-queueing-v2",
  "n_samples": 600, "train_size": 450, "test_size": 150,
  "metrics": { "mae": 4.1, "rmse": 5.6, "r2": 0.95 },
  "feature_importance": [{ "feature": "queue_size", "importance": 0.61 }, …],
  "feature_ranges": { "queue_size": {"min": 0, "max": 40}, … },
  "real_samples": null,             // hospital visits used in training (train_model.py --db), else null
  "live": { "samples": 42, "mae_min": 7.8, "window_days": 30 },
  "note": "Synthetic data; metrics show the pipeline works, not real-hospital accuracy." }
```
`live` compares the estimate printed at registration with the real wait (`called_at − registered_at`)
of patients called in the last 30 days; `mae_min` null when `samples` is 0. If not loaded:
`{"loaded": false}` plus nulls (`live` still reported).

---

## Configuration (environment, prefix `MEDIFLOW_`)

| Variable | Default | Purpose |
|---|---|---|
| `ENV` | `development` | `production` turns on secure cookies, hides API docs, empty CORS list |
| `HOSPITAL_NAME` | `MediFlow Hospital` | Default name (setup / admin settings override it) |
| `DB_PATH` | `backend/data/hospital.db` | SQLite file — put it on a persistent volume |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / empty | If a password is set and no users exist, create this admin at startup (skips setup) |
| `ALLOW_SIGNUP` | `true` | Default for staff self-signup (admin settings override) |
| `DEMO_MODE` | `false` | Seed demo data + demo accounts on an empty DB; login page lists them |
| `SESSION_HOURS` | `12` | Session lifetime |
| `COOKIE_SECURE` | auto (`true` in production) | `Secure` flag on the session cookie |
| `CORS_ORIGINS` | dev: localhost list; prod: empty | Only needed if the frontend is served from another origin |
| `DOCS_ENABLED` | auto (`true` in development) | Serve `/api/docs` + `/api/openapi.json` |
| `UPI_ID` / `UPI_PAYEE` | empty / hospital name | Show a UPI QR in the payment sheet |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | empty | Enable verified online payments |
| `LOG_LEVEL` | `info` | |

Demo accounts (created by `DEMO_MODE` and `python -m app.db.seed --demo`): `admin / Admin@123`,
`reception / Reception@123`, `doctor / Doctor@123` (Cardiology).

## Security headers (every response)

`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy:
strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`,
`Strict-Transport-Security` (only when `cookie_secure`), and on HTML:
`Content-Security-Policy: default-src 'self'; script-src 'self' https://checkout.razorpay.com;
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self';
connect-src 'self' https://*.razorpay.com; frame-src https://*.razorpay.com; object-src 'none';
base-uri 'self'; form-action 'self'; frame-ancestors 'none'`.
(The Swagger page `/api/docs` — development only by default — is served without the CSP because it
loads its assets from a CDN.) The frontend therefore has **no inline scripts, no inline event handlers, and self-hosted fonts**.
