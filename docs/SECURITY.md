# MediFlow — Security & Privacy Overview

An honest summary of what MediFlow protects, how, and what a pilot hospital still has to do itself.
MediFlow is a capstone project, not a certified medical-records product. Report security issues
privately to the maintainers (GitHub → Security → *Report a vulnerability*), not in public issues.

## What data MediFlow holds

| Data | Fields | Notes |
|---|---|---|
| Patients (walk-in) | name, age, gender, mobile, place, department, priority, token, visit timestamps, payment record | No diagnosis, prescriptions or clinical notes |
| Appointments | patient name, mobile, department, doctor, date/time, optional **reason** (≤ 200 chars), payment record | "Reason" may contain health information; train staff to keep it brief |
| Staff accounts | username, full name, role, department, scrypt password hash, last login | |
| Audit trail | who did what, when (activity log) | |
| Model inputs | queue size, service time, hour, doctors available, the estimate shown, the real wait | No personal data |

All of it lives in **one SQLite file** (`/data/hospital.db` in Docker) on the server the hospital
chooses. Nothing is sent to third parties, except payment data to Razorpay when online payments are
configured. There is no telemetry or analytics.

## Controls in the application

| Area | What is implemented |
|---|---|
| **Authentication** | Username + password for every staff member. Public without login: health, config, the display board, first-run setup (only while no user exists), login, signup, logout. |
| **Sessions** | Random 256-bit token in an `HttpOnly`, `SameSite=Lax` cookie (`mediflow_session`), `Secure` when served over HTTPS. Only a SHA-256 hash of the token is stored server-side, so logout, password reset and deactivation revoke sessions immediately. Default lifetime 12 h (one shift, `MEDIFLOW_SESSION_HOURS`). |
| **Passwords** | 8–128 characters with at least one letter and one digit. Hashed with **scrypt** (n = 2¹⁴, r = 8, p = 1, 16-byte random salt), compared in constant time. Unknown usernames take the same time as wrong passwords. Admin-created and admin-reset passwords must be changed at first login. |
| **Brute force** | 5 failed logins per username + client IP in 15 min → HTTP 429 with `Retry-After`. Behind a proxy, uvicorn's `--proxy-headers` supplies the real client IP (the LAN compose file ignores client-supplied `X-Forwarded-For`). |
| <a id="roles"></a>**Roles** | `admin` (everything, incl. users, settings, backups), `reception` (registration, payments, appointments, queue, doctor availability), `doctor` (queue actions, appointment status, predictions; read-only elsewhere). One permission table in `app/core/permissions.py`; a test checks that every route is either public or listed. Self-signup creates **pending** accounts that an admin must approve, and can never create an admin. The last active admin cannot be demoted or disabled. |
| **CSRF** | Every state-changing request must send `X-Requested-With: MediFlow`. Browsers cannot add that header cross-site without a CORS preflight, and production allows no cross-origin callers. Combined with `SameSite=Lax` cookies. |
| **Browser hardening** | On every response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera, microphone, geolocation off), `Strict-Transport-Security` when cookies are Secure. HTML gets a strict **Content-Security-Policy** (`default-src 'self'`, scripts only from self and Razorpay checkout, `frame-ancestors 'none'`, `object-src 'none'`). The frontend has no inline scripts or event handlers and self-hosts its fonts. |
| **Production defaults** | `MEDIFLOW_ENV=production` (set in the Docker image): Secure cookies, interactive API docs off, empty CORS list. |
| **Payments** | The server decides every amount. Online payments are verified with Razorpay's HMAC-SHA256 signature against an order the server created for the same amount, and an order can be used only once. The Razorpay secret never reaches the browser. Card details are entered on Razorpay's page, never in MediFlow. |
| **Audit trail** | Registrations, calls, consultations, payments, appointment changes, doctor changes, signups, user changes, settings changes and backup downloads are logged with the acting staff member's name and a timestamp. |
| **Display board** | The public waiting-room screen shows **token numbers only** (per department, with counts and the estimated wait) — no names or other patient details. |
| **Input validation** | Every request body is validated (types, lengths, ranges, enums); user-supplied values always reach SQLite as bound parameters, never as SQL text. |
| **Container** | Runs as an unprivileged user (uid 10001), slim base image, no build tools or test dependencies in the runtime image. |

## Data residency & backups

* **LAN deployment:** patient data never leaves the hospital building. This is the simplest
  position for a pilot.
* **VPS / Render:** data sits with the hosting provider in the region you choose (Render blueprint:
  Singapore; for India-only storage pick a VPS in an Indian data centre).
* **Backups** (`deploy/backup.sh`, or the admin's *Download backup*) are full copies of the database.
  Treat them like the database: encrypted drive or encrypted storage, limited access, deleted on
  schedule. Test a restore at least once ([DEPLOYMENT.md](DEPLOYMENT.md#backups--restore)).

## DPDP Act 2023 — what a pilot hospital should put in place

India's **Digital Personal Data Protection Act, 2023** (with the DPDP Rules, 2025, being phased in)
makes the hospital the **Data Fiduciary** for patient data it collects with MediFlow. The list below is
a practical checklist for a pilot, **not legal advice** — the hospital should confirm current
obligations and timelines with its legal counsel.

| Obligation | What it means for a MediFlow pilot | Supported by MediFlow today? |
|---|---|---|
| **Notice & consent** | Tell patients at registration what is collected (name, age, mobile, place, visit times), why (queue, appointments, billing, wait estimates) and whom to contact. A printed notice at the desk plus verbal consent is a reasonable start; parental consent for minors. | Not built in — use a desk notice / consent register. A consent checkbox at registration is a sensible next feature. |
| **Purpose limitation** | Use the data only for the visit, queue, billing and service-improvement purposes stated. Do not reuse mobile numbers for marketing. | Yes — MediFlow has no marketing or export features. |
| **Data minimisation** | Collect only what is needed. | The form is short (no address, ID numbers or clinical data). Keep the appointment "reason" brief. |
| **Security safeguards** | Reasonable technical and organisational measures. | Partly — see controls above. The hospital adds: individual accounts (no shared logins), screen locks on desk PCs, a locked server, encrypted disk, off-site encrypted backups. |
| **Retention & erasure** | Delete personal data when the purpose is served (subject to medical-records and accounting retention rules). Decide a period, e.g. pilot data deleted or anonymised at the end of the pilot. | No automatic retention or patient-deletion feature yet. Plan a manual process (database reset after the pilot, or a scripted purge). |
| **Data principal rights** | Patients can ask for access, correction or erasure and must have a grievance contact. | Staff can look up a patient by token; corrections/erasure are a manual admin task today. Name a grievance officer and log requests. |
| **Breach response** | On a personal-data breach, inform the Data Protection Board and affected patients without delay (the Rules prescribe the format and timeline, including a detailed report within 72 hours); cyber incidents may also need reporting to CERT-In within 6 hours. | Audit trail and backups help the investigation. Write a one-page incident plan before go-live: who decides, who calls whom, how to take the server offline, how to restore. |
| **Processors** | Hosting providers and Razorpay process data on the hospital's behalf — have terms in place. | LAN deployment avoids a hosting processor entirely. |

## Known limitations

| Limitation | Impact | Mitigation / plan |
|---|---|---|
| **SQLite, single node** | One server; no high availability. A disk failure means restoring the last backup. | Backups twice a day + off-site copy; PostgreSQL is on the roadmap for multi-branch use. |
| **No two-factor authentication** | A stolen password gives that role's access. | Strong unique passwords, short sessions, disable accounts promptly when staff leave. 2FA is on the roadmap. |
| **No encryption at rest by MediFlow** | Anyone with the server disk or a backup file can read the data. | Use OS disk encryption (BitLocker / LUKS), encrypt backups, physically secure the server. |
| **Plain http on the LAN** | Traffic on the hospital network is not encrypted; Secure cookies must be off. | Use a trusted, segmented staff network (not guest Wi-Fi); for internet access always use HTTPS (Caddy or Render). |
| **In-memory login throttle** | Lockouts reset when the container restarts. | Acceptable for a single-site pilot. |
| **No per-patient deletion / retention tooling** | Erasure requests and retention are manual. | Manual procedure during the pilot; tooling on the roadmap. |
| **Wait-time model trained on synthetic data** | Estimates may be off in a real hospital. | The app tracks live accuracy (MAE of printed estimate vs real wait) and the model can be retrained on real visits. Estimates are labelled as estimates. |
| **Academic project** | No external security audit or penetration test has been done. | Run one before handling data beyond a supervised pilot. |
