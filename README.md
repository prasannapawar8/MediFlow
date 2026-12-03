# MediFlow — Hospital Intelligence Dashboard

Patient registration with tokens, department-wise queues with emergency priority, appointment
booking, doctor and department management, and a Random Forest waiting-time estimate that runs on
the live queue. Everything runs from one FastAPI process.

> Capstone project · B.Tech MDM Computer Programming · E&TC, PCCOE · 2026–27

```
Browser (HTML · CSS · ES-module JS)  ──fetch /api──►  FastAPI  ──►  SQLite (WAL)
                                                          └──►  RandomForestRegressor (joblib)
```

## Quick start

Requirements: Python 3.11+ (tested with 3.15). There is no Node or build step.

```powershell
# Windows PowerShell, from this folder
.\run.ps1 -Install -Demo      # first time: install deps, load demo data, start
.\run.ps1                     # later runs
.\run.ps1 -Test               # run the test suite
```

```sh
./run.sh --install --demo     # macOS / Linux / Git Bash
```

Then open **http://127.0.0.1:8000**. The interactive API docs are at **http://127.0.0.1:8000/docs**.
The queue display board for a waiting-room TV is at **http://127.0.0.1:8000/#/display**.

<details><summary>Manual commands</summary>

```sh
python -m pip install -r backend/requirements.txt
cd ml && python train_model.py && python evaluate.py && cd ..   # model + report figures
cd backend
python -m app.db.seed --demo --reset                            # optional demo data
python -m uvicorn app.main:app --port 8000
python -m pytest -q
```
</details>

## Features

| Screen | What it does |
|---|---|
| **Dashboard** | Live counts, average wait, revenue, doctors on duty, department load, registrations per hour, server-side activity log |
| **Register Patient** | Validated form, live visit summary with estimated wait, demo payment, printable token slip |
| **Queue** | Per-department Waiting → Called → In Consultation → Completed board, emergency-first ordering, live estimated wait per patient, token status lookup |
| **Appointments** | Book with a doctor (or auto-assign), pay now or later, filter by date/status, complete or cancel |
| **AI Prediction** | What-if inputs, a training-range check, a wait-vs-queue curve, model metrics and feature importance |
| **Doctors** | Filter, search, availability switch, add doctor |
| **Departments** | Fees, staffing, load and estimated wait for each department, with shortcuts |
| **Display Board** | Full-screen "Now serving" board with optional voice announcements |

Plus: light/dark theme, a patient drawer from anywhere (press `/` or `Ctrl+K` and type a token), and
layouts for both desktop and mobile.

## Project structure

```
mediflow/
├── backend/        FastAPI app — routes (HTTP) → services (rules) → SQLite; pytest suite
├── ml/             dataset generator, training, evaluation, saved model + metadata, figures
├── frontend/       index.html shell, design-system CSS, core JS modules, one module per screen
├── docs/           ARCHITECTURE · API_CONTRACT · UI_SPEC · REPORT_UPDATES
├── run.ps1 / run.sh
└── README.md
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and domain rules,
[docs/API_CONTRACT.md](docs/API_CONTRACT.md) for all 22 endpoints, and [ml/README.md](ml/README.md)
for the model.

## Waiting-time model

`RandomForestRegressor` with 100 trees, `random_state = 42`. Inputs: queue size, average service time,
hour of day, doctors available. It is trained on **600 synthetic samples** generated from a queueing
formula, split 75/25.

| MAE | RMSE | R² | 5-fold CV MAE |
|---|---|---|---|
| 10.25 min | 16.86 min | 0.938 | 14.98 ± 1.05 min |

The data are synthetic. These numbers show that the pipeline works; they do not measure accuracy in
a real hospital. The API flags inputs outside the training range.

## Configuration

| Variable | Default |
|---|---|
| `MEDIFLOW_DB_PATH` | `backend/data/hospital.db` |
| `MEDIFLOW_MODEL_PATH` | `ml/models/waiting_time_model.pkl` |
| `MEDIFLOW_MODEL_META_PATH` | `ml/models/model_meta.json` |
| `MEDIFLOW_CORS_ORIGINS` | local origins only (`127.0.0.1/localhost` on ports 8000 and 5500) |
| `MEDIFLOW_FRONTEND_DIR` | `frontend/` |

Payments run in **demo mode** (no money is charged). To use Razorpay test mode, set `RAZORPAY_KEY`
in `frontend/js/config.js`.

## Scope and limitations

This is an academic prototype. It has no login or user roles, payments are simulated, the model is
trained on synthetic data, and SQLite is meant for a single server. See §7 of the report for future work.
