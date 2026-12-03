# MediFlow — Hospital front desk & queue management with AI wait estimates

MediFlow runs an outpatient front desk from one browser tab: register a patient in under a minute,
hand over a token, show the queue on the waiting-room TV, and tell each patient roughly how long they
will wait. Staff sign in with their own role-based accounts. One small server (or one PC on the
hospital network) runs everything.

```
Browser (desk PCs · doctors · waiting-room TV) ──/api──► FastAPI ──► SQLite (one file)
                                                             └─────► RandomForest wait-time model
```

[Quick start](#quick-start) · [Deployment](docs/DEPLOYMENT.md) · [Security & privacy](docs/SECURITY.md) ·
[Pilot proposal](docs/PILOT_PLAN.md) · [API](docs/API_CONTRACT.md) · [Architecture](docs/ARCHITECTURE.md)

## Screenshots

Screenshots live in [`docs/screenshots/`](docs/screenshots/) (to be added). Capture, in demo mode
at 1440 × 900, light theme unless noted:

| File | Screen |
|---|---|
| `dashboard.png` | Dashboard with the demo data |
| `register.png` | Register Patient with the token slip open |
| `queue.png` | Queue board for Cardiology (waiting / called / in consultation) |
| `display.png` | Waiting-room display board, full screen (dark) |
| `appointments.png` | Appointments list with a booking drawer |
| `prediction.png` | AI Prediction screen (what-if + metrics) |
| `login.png`, `users.png` | Sign-in page and the admin Users screen |
| `mobile.png` | Any screen on a phone-width viewport |

## Features

**Front desk**
- Validated registration form (name, age, gender, mobile, place, department, priority) with a live
  visit summary and estimated wait
- Automatic tokens (`T001`, `T002`…), printable token slip sized for 80 mm thermal printers
- Patient lookup from anywhere: press `/` or `Ctrl+K` and type a token

**Queue & display board**
- Per-department board: Waiting → Called → In Consultation → Completed, emergency patients first
- Live estimated wait for every waiting patient
- Full-screen waiting-room board (`/#/display`) with optional voice announcements — **tokens only,
  no names**, and no login needed for the TV

**Appointments**
- Book with a chosen doctor or auto-assign a free one; double-booking a slot is refused
- Pay now or later; filter by date and status; complete or cancel

**Staff & roles**
- First-run setup creates the admin in the browser (or `MEDIFLOW_ADMIN_PASSWORD` for automated deploys)
- Roles `admin`, `reception`, `doctor`; staff self-signup with admin approval
- Server-side sessions (HttpOnly cookie), scrypt password hashing, login throttling, audit trail of
  who did what, admin backup download

**Payments & receipts**
- Counter payments (cash / UPI / card) with sequential receipt numbers `RCPT-YYYYMMDD-NNNN`
- Optional UPI QR, and optional Razorpay online payments verified on the server (HMAC signature);
  the server always decides the amount
- Revenue today on the dashboard

**AI wait-time estimates with live accuracy**
- Random Forest model on queue size, service time, hour and doctors available; flags inputs outside
  its training range and falls back to a simple formula if the model is missing
- Stores the estimate printed on each slip and compares it with the real wait: live MAE over the last
  30 days (`GET /api/model/info`)
- What-if screen, wait-vs-queue curve, feature importance

Plus light/dark theme and layouts for desktop and mobile.

## Quick start

**Local (Python 3.11+, no Node, no build step):**

```powershell
.\run.ps1 -Install -Demo      # Windows: install deps, load demo data + demo logins, start
./run.sh --install --demo     # macOS / Linux / Git Bash
```

**Docker (one command):**

```sh
docker compose up -d --build  # then open http://localhost:8000 and create the admin account
```

Open **http://127.0.0.1:8000**. Display board: **/#/display**. API docs (development only): **/api/docs**.

Demo accounts (local `-Demo` / `--demo`, or `MEDIFLOW_DEMO_MODE=true`):

| Username | Password | Role |
|---|---|---|
| `admin` | `Admin@123` | admin |
| `reception` | `Reception@123` | reception |
| `doctor` | `Doctor@123` | doctor (Cardiology) |

What the demo contains, generated fresh each time so "today" is always today:

- **A week of OPD history**: about 120 visits a day across 7 departments. Each one is run through the real services: registration, payment, call, consultation and completion. Arrivals follow morning and evening peaks, doctors start at 09:15 and break for lunch, and emergencies are seen first.
- **A live queue right now**: about 20 patients waiting, some being called or in consultation, and the oldest waiting about 40 minutes. One cardiologist is off duty, so Cardiology has the longest wait. If you seed outside OPD hours, the queue still looks live.
- **About 60 appointments** from 6 days ago to 6 days ahead (completed, cancelled, confirmed and scheduled), plus counter payments by cash, UPI and card with sequential receipts.
- **11 doctors and 11 staff accounts**, including 2 sign-up requests waiting for approval and 1 disabled account. The activity log is attributed to real staff names.
- The ML model's estimate is stored with each visit, so **AI Prediction → live accuracy** has hundreds of real comparisons.

<details><summary>Manual commands</summary>

```sh
python -m pip install -r backend/requirements-dev.txt     # runtime + pytest + matplotlib
cd ml && python train_model.py && python evaluate.py && cd ..   # model + report figures
cd backend
python -m app.db.seed --demo --reset                       # optional demo data + accounts
python -m uvicorn app.main:app --port 8000
```
</details>

## Deployment

| Path | Summary |
|---|---|
| **Hospital LAN** | One PC runs `docker compose up -d`; desks and the TV open `http://<server-ip>:8000` |
| **VPS + domain** | `docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d` — Caddy adds automatic HTTPS |
| **Render** | Blueprint in `render.yaml` (Docker, health check, disk at `/data`); free plan = demo mode only |

Full step-by-step guide, first-run setup, updates, backups/restore and troubleshooting:
**[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**. Backups: `sh deploy/backup.sh` (cron-ready) or
*Download backup* in the admin UI.

## Configuration

Environment variables with the prefix `MEDIFLOW_`; every one is documented in
[`.env.example`](.env.example).

| Variable | Default | Purpose |
|---|---|---|
| `MEDIFLOW_ENV` | `development` (`production` in Docker) | Secure cookies, API docs off, no CORS |
| `MEDIFLOW_DB_PATH` | `backend/data/hospital.db` (`/data/hospital.db` in Docker) | SQLite file |
| `MEDIFLOW_HOSPITAL_NAME` | `MediFlow Hospital` | Name on screens and slips |
| `MEDIFLOW_ADMIN_PASSWORD` | empty | Create the first admin at startup |
| `MEDIFLOW_DEMO_MODE` | `false` | Demo data + demo logins on an empty DB |
| `MEDIFLOW_COOKIE_SECURE` | auto | Turn off for plain-http LAN use |
| `MEDIFLOW_UPI_ID`, `MEDIFLOW_RAZORPAY_KEY_ID` / `_SECRET` | empty | UPI QR; verified online payments |

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.12, FastAPI, Pydantic v2, uvicorn |
| Database | SQLite (WAL), additive migrations at startup |
| ML | scikit-learn `RandomForestRegressor`, pandas, joblib |
| Frontend | HTML, CSS design system, vanilla ES-module JavaScript — no framework, no build |
| Ops | Docker (non-root, health check), Docker Compose, Caddy (HTTPS), Render Blueprint, GitHub Actions |
| Tests | pytest + FastAPI TestClient against a temporary database |

## Project structure

```
mediflow/
├── backend/
│   ├── app/                  FastAPI: api/routes (HTTP) → services (rules) → db (SQLite); core (config, security, permissions)
│   ├── tests/                pytest suite
│   ├── requirements.txt      runtime dependencies (Docker image)
│   └── requirements-dev.txt  + pytest, httpx, matplotlib
├── frontend/                 index.html, CSS design system, core JS modules, one module per screen
├── ml/                       dataset generator, training, evaluation, saved model + metadata, figures
├── deploy/
│   ├── docker-compose.prod.yml   Caddy HTTPS overlay
│   ├── Caddyfile                 reverse proxy for {$DOMAIN}
│   └── backup.sh                 timestamped SQLite backups, keeps the last N
├── docs/
│   ├── DEPLOYMENT.md · SECURITY.md · PILOT_PLAN.md
│   ├── API_CONTRACT.md · ARCHITECTURE.md · UI_SPEC.md · REPORT_UPDATES.md
│   └── screenshots/
├── .github/workflows/ci.yml  tests + Docker build on every push / PR
├── Dockerfile · .dockerignore · docker-compose.yml · render.yaml · .env.example
├── run.ps1 · run.sh          one-command local start
├── LICENSE
└── README.md
```

## Testing

```sh
.\run.ps1 -Test               # or ./run.sh --test, or: cd backend && python -m pytest -q
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the suite on Python 3.12 and builds
the Docker image (with a `/api/health` smoke test) on every push and pull request.

## Model card (summary)

| | |
|---|---|
| Model | `RandomForestRegressor`, 100 trees, `min_samples_leaf=2`, `random_state=42` |
| Inputs | queue size, average service time, hour of day, doctors available |
| Training data | 600 **synthetic** samples from a documented queueing formula, 75/25 split |
| Test metrics | **MAE 10.25 min · RMSE 16.86 min · R² 0.938** (5-fold CV MAE 14.98 ± 1.05) |
| In production | Estimate on every slip is stored and compared with the real wait (live MAE, 30 days) |
| Retraining | Adds the hospital's own visits (≥ 50 called patients): `python ml/train_model.py --db <hospital.db>`; metrics then come from held-out real visits |
| Limitations | Synthetic data; underestimates near the load limit; cannot extrapolate beyond training ranges (flagged) |

The metrics show the pipeline works; they do not measure accuracy in a real hospital — that is what
the live MAE and retraining on real visits are for. Details: [ml/README.md](ml/README.md).

## License

[MIT](LICENSE) © MediFlow contributors.

---

*Capstone project — B.Tech MDM Computer Programming, E&TC, PCCOE, 2026–27.*
