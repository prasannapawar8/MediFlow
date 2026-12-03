# MediFlow — Hospital Pilot Proposal

**A 4-week, low-risk trial of digital front-desk registration, token queues and wait-time estimates
in one outpatient department (OPD).**

## The problem

In a busy OPD, patients queue first to register and again to see the doctor. They do not know how
long they will wait, so they crowd the desk to ask. Reception copies details into registers, calls
tokens by voice, and has no figures on average waiting time or peak hours. Management cannot tell
whether adding a doctor at 11:00 would help.

## What MediFlow does

| For | MediFlow provides |
|---|---|
| Reception | One-screen registration (≈ 6 fields), automatic token number, printable token slip, cash / UPI / card payment with a receipt number, appointment booking |
| Doctors | Their department's queue: call next, start, complete. Emergency patients go to the top |
| Patients | A waiting-room TV showing *Now serving* and *Up next* per department — **token numbers only, no names** — plus an estimated wait on their slip |
| Management | Live dashboard: patients waiting, average wait today, registrations per hour, revenue, doctors on duty, and an audit trail of who did what |
| Accuracy | Every slip's estimate is compared with the real wait; MediFlow reports the live error (MAE) and the model can be retrained on the hospital's own visits |

It is open-source web software. Staff use any browser; nothing is installed on the desk PCs.

## What the hospital needs

| Item | Notes | Indicative cost* |
|---|---|---|
| 1 server: an existing PC or a mini-PC (4 GB RAM+, SSD) | Runs MediFlow; stays on during OPD hours | ₹0 (existing) – ₹35,000 |
| Existing reception / doctor PCs | Any modern browser | ₹0 |
| A TV in the waiting room | Smart-TV browser, or any old PC / ₹3,000–5,000 stick PC on HDMI | ₹0 – ₹5,000 |
| Thermal receipt printer (optional) | 80 mm USB, prints the token slip from the browser | ₹3,000 – ₹8,000 |
| UPS for the server (recommended) | Avoids corruption during power cuts | ₹3,000 – ₹6,000 |
| Hospital LAN / Wi-Fi | Already present; staff network, not guest Wi-Fi | ₹0 |

**Setup takes one afternoon:** install Docker, `docker compose up -d`, create the admin account in
the browser, add staff and doctors, put the display URL on the TV, train reception for 30 minutes.
Step-by-step: [DEPLOYMENT.md](DEPLOYMENT.md#a-hospital-lan-one-pc-or-mini-server).

## 4-week pilot plan

| Week | Activities | Output |
|---|---|---|
| **0 (before go-live)** | Measure the current process by hand for 2–3 OPD sessions: registration time (stopwatch, 20 patients), wait from registration to doctor (token slips with times), patients per hour. Agree the consent notice and data-retention decision ([SECURITY.md](SECURITY.md#dpdp-act-2023--what-a-pilot-hospital-should-put-in-place)). | Baseline sheet, signed-off notice |
| **1** | Install, create accounts, train staff. Run MediFlow **in one department**, in parallel with the paper register. Daily 10-minute check-in with the front desk. | Staff comfortable, issues list |
| **2** | Go paper-light in the pilot department. Turn on the waiting-room display. Daily backups checked. | First full week of real data |
| **3** | Retrain the wait-time model on the hospital's own completed visits; compare live error before and after. Optionally add a second department. | Model tuned to this OPD |
| **4** | Collect metrics, short staff and patient feedback (5 questions), review with management. | Pilot report + go / extend / stop decision |

### Success metrics

| Metric | Source | Target (to agree with the hospital) |
|---|---|---|
| Average wait, registration → called | Dashboard: *avg wait today* (from timestamps) | Visible daily; trend down or flat at higher load |
| Patients served per hour | Dashboard: registrations per hour; completed today | No drop vs baseline |
| Time to register a patient | Stopwatch sample, week 0 vs week 3 | ≤ baseline, target under 90 s |
| Wait-estimate error (MAE) | Live accuracy from `GET /api/model/info` (`live.mae_min`, last 30 days) | Known and improving after retraining; e.g. within ±15 min |
| "When will I be seen?" questions at the desk | Reception tally for one session, week 0 vs week 3 | Fewer |
| Staff satisfaction | 5-question survey | Majority would keep using it |
| Data safety | Backup log, audit trail review | Zero lost records, zero unexplained access |

## Costs

MediFlow is **open source** — no licence fee. The only costs are hardware above and, if wanted,
hosting:

| Hosting option | Indicative monthly cost* | When |
|---|---|---|
| **On-premises (LAN)** | ₹0 (+ electricity) | Recommended for the pilot — data stays in the hospital |
| Indian VPS (1–2 GB) + domain + HTTPS | ₹400 – ₹1,500 + ~₹1,000/year domain | Access from outside the building or several branches |
| Render (managed) with persistent disk | ~₹600 – ₹900 | Managed hosting, no server to maintain |

\* *Estimates as of late 2026, for planning only; actual prices vary by vendor and change over time.*

Support during the pilot is provided by the project team on a best-effort basis.

## Risks and how we handle them

| Risk | Mitigation |
|---|---|
| Server PC fails | Twice-daily backups, copy kept off the machine; restore on any PC in under 30 minutes; paper register as fallback |
| Power cut | UPS on the server; data is saved on every action |
| Staff resistance | Parallel run in week 1, 30-minute training, desk feedback acted on daily |
| Wrong wait estimates | Shown as *estimates*; live error is measured and the model is retrained on local data |
| Privacy | Individual staff logins and roles, tokens-only display, data on premises, consent notice ([SECURITY.md](SECURITY.md)) |

## Roadmap after the pilot

| Next | Why |
|---|---|
| SMS / WhatsApp token alerts ("you are 3rd in line") | Patients can wait outside or in the canteen |
| ABDM / ABHA integration (scan-and-share registration) | Faster registration, aligned with the national digital health stack |
| Consent capture and data-retention tools | DPDP Act compliance built in |
| Multi-branch, PostgreSQL | Several OPDs / sites on one system, high availability |
| Two-factor login for admins | Stronger account security |

Each step is decided only after the pilot shows value.

## Ask

One department, four weeks, one contact person at the front desk and one in administration, and
permission to use an existing PC and the waiting-room TV. We set it up, train the staff, and deliver
a written pilot report with the numbers above.
