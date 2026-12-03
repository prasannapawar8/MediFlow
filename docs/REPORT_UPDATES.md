# Report & presentation updates for v3.0

The code in this repository is v3.0. The capstone report and slides describe v2.1. Update the
items below so the documents match what will be demonstrated. Numbers come from
`ml/models/model_meta.json` and `python -m pytest -q` — re-copy them if you retrain.

## 1. Inconsistencies already present in the submitted documents

| Item | Report | Presentation (slide 10) | Synopsis |
|---|---|---|---|
| Train/test split | 75 / 25 (22 / 8) | **80 / 20** | 75 / 25 |
| MAE | 15.85 min | **5.2 min** | "MAE only" |
| RMSE | 19.84 min | **7.1 min** | not computed |
| R² | 0.767 | **0.85** | not computed |
| API testing | 23 cases, 14 of 20 endpoints | **"10 endpoints"** | — |
| Project guide | "Prof. ____" (blank) | — | Dr. Srinivas Ambala |

Slide 10 does not match the report. Replace both with the v3.0 numbers below.

## 2. Numbers to use for v3.0

| What | v2.1 (report) | v3.0 |
|---|---|---|
| REST endpoints | 20 | **22** (`GET /` removed; `/api/activity`, `/api/model/info`, `/api/display` added; all under `/api`) |
| Database tables | 3 | **4** (+ `activity_log`) |
| Screens | 7 | **8** (+ Queue Display Board) |
| Automated tests | 23 scripted API cases | **94 pytest tests** (all 23 report cases included), isolated temp DB |
| Dataset | 30 hand-made samples | **600 synthetic samples** (queueing formula, queue 0–40, doctors 1–6, hours 8–20, load rule queue ≤ 12 × doctors) |
| Split | 22 / 8 | **450 / 150** (75 / 25, random_state 42) |
| MAE | 15.85 min | **10.25 min** (5-fold CV MAE 14.98 ± 1.05) |
| RMSE | 19.84 min | **16.86 min** |
| R² | 0.767 | **0.938** |
| Feature importance | queue 0.766, doctors 0.129, service 0.090, hour 0.014 | **queue 0.463, service 0.344, doctors 0.173, hour 0.020** |
| Beyond queue 10 | flat (81.25 min for any queue ≥ 10) | keeps rising (e.g. 4 doctors: queue 20 → 90 min, queue 40 → 122 min) |

New figures for Chapter 5 are in `ml/reports/` (parity plot, feature importance, wait vs queue,
residuals). Take new screenshots after `.\run.ps1 -Demo`.

## 3. Report sections to revise

* **§3.5 Database / Table 3.4** – add `activity_log` (id, type, message, token, created_at);
  `patients` gains `priority`.
* **§3.6 REST API / Table 3.5** – the 22 endpoints from `docs/API_CONTRACT.md` (also listed at `/docs`).
* **§4.2 Queue** – Emergency priority: Emergency patients are called first, then first-come, first-served.
* **§4.6 ML pipeline / Table 4.2** – new dataset description, ranges and load rule; keep the RF settings
  (100 trees, random_state 42) and add `min_samples_leaf = 2`.
* **§4.6.3 Use in the application** – the live queue now calls the model for every waiting patient
  (queue position, department service time, current hour, available doctors), in one batched call.
* **§5.6 Testing** – pytest suite replaces the manual script; mention the 409 / 404 / 400 / 422 cases and
  the migration test for old database files.
* **§5.7 Model evaluation** – new metrics; state honestly that long-queue estimates are on the low side,
  because few training rows sit near the load limit (see `ml/README.md`).
* **§7.2 Limitations** – remove the items v3.0 fixes: prediction not linked to the queue, flat beyond 10,
  no emergency priority, fixed API address, CORS open to all origins.
  Keep: synthetic data, no login/roles, demo payments, SQLite single-server, not tested with real users.
* **§7.3 Future scope** – remove "feed the live queue to the model" (done) and add "a load-per-doctor feature"
  and "real-time push (WebSocket) instead of polling".
