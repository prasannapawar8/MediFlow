# MediFlow waiting-time model

This is a `RandomForestRegressor` (100 trees, `min_samples_leaf=2`, `random_state=42`) that predicts
how long a patient will wait, in minutes. It takes four inputs, always in this order (the same order as
`backend/app/core/constants.py` `MODEL_FEATURES`):

| feature             | meaning                         | training range |
|---------------------|---------------------------------|----------------|
| `queue_size`        | patients ahead in the queue     | 0 – 40         |
| `avg_service_time`  | average consultation, minutes   | 5 – 30         |
| `hour_of_day`       | clock hour                      | 8 – 20         |
| `doctors_available` | doctors serving the queue       | 1 – 6          |

Load rule: `queue_size <= min(40, 12*doctors_available)`, which means at most 12 patients
waiting per doctor.

The backend loads `models/waiting_time_model.pkl` with joblib and serves
`models/model_meta.json` at `GET /api/model/info`. Besides the per-feature ranges, the metadata
includes the `load_rule`. An input outside the ranges, or one that breaks the load rule, should
be flagged `in_training_range: false`.

**The training data are synthetic.** The metrics below show that the pipeline works and that the
model learns the formula it was given. They say nothing about accuracy in a real hospital.

## Retrain

```bash
cd ml
python dataset.py        # optional: only write data/waiting_time_synthetic.csv
python train_model.py    # generate data, train, evaluate, save model + metadata
python evaluate.py       # write the figures to reports/
```

`evaluate.py` needs matplotlib, which is a development dependency (`backend/requirements-dev.txt`);
it is not installed in the Docker image, which only loads the saved model.

`train_model.py` options are `--samples 600 --seed 42 --test-size 0.25 --trees 100 --from-csv`
(plus `--db PATH --min-real 50`, below).
Paths are resolved from the script's own location, so the scripts run from any folder. The
same seed always gives the same data, split and model.

## Retraining on real hospital data (`--db`)

Every registration stores the estimate printed on the ticket together with the four model inputs
used for it (`est_queue_size`, `est_avg_service_time`, `est_hour`, `est_doctors_available` in the
`patients` table). Once a patient is called, the real wait is known (`called_at − registered_at`),
so each called patient becomes one real training row: features = the stored inputs, target = the
actual wait. The dashboard already compares the two live (`GET /api/model/info` → `live`, last
30 days).

```bash
# Copy the database first (Admin → Download backup), then:
python train_model.py --db path/to/mediflow-backup.db             # needs ≥ 50 real visits
python train_model.py --db path/to/mediflow-backup.db --min-real 200
python evaluate.py
```

* The database is opened read-only. Rows with a negative or > 360 min wait are dropped.
* With fewer than `--min-real` usable visits (default 50) the script stops and leaves the model
  untouched.
* Otherwise the model trains on **all synthetic rows + 75 % of the real rows**. The other 25 % of
  the real rows are the test set, so MAE / RMSE / R² describe **real visits only**. The CV figure
  is still on the (mostly synthetic) training set.
* `model_meta.json` records `"dataset": "synthetic-queueing-v2 + 137 hospital visits"` and
  `"real_samples": 137`, and the dashboard shows that label. The real rows (inputs + wait, no
  personal data) are written to `data/hospital_visits.csv` so `evaluate.py` rebuilds the same
  split.
* Restart the backend to load the new model. Without `--db` nothing changes: the committed model
  (MAE 10.25 / R² 0.938 on synthetic data) is reproduced exactly.

## Dataset (`synthetic-queueing-v2`)

```
base         = queue_size × avg_service_time / doctors_available
congestion   = 1 + 0.20·exp(−(h−11)²/2·1.2²)    morning peak
                 + 0.08·exp(−(h−15)²/2·1.0²)    small afternoon bump
                 − 0.10·exp(−(h−20)²/2·1.5²)    quieter evening
waiting_time = clip((base × congestion + 2 min setup) × LogNormal(0, 0.10), 0, 360)
```

**Why the queue is tied to the number of doctors.** An outpatient desk does not let 40
patients pile up in front of one doctor. Patients get moved to other doctors or sent away long
before that point. The generator therefore draws `queue_size` uniformly from
0–`min(40, 12 × doctors)`: 1 doctor has at most 12 waiting, 2 doctors at most 24, 3 doctors at
most 36, and 4 or more doctors at most 40. In 35 % of rows the draw is limited to 0–12, so
short queues get extra weight. The overall queue range is still 0–40, which keeps the fix for
the old flat-above-10 problem. The model is simply never trained on impossible combinations.

The other inputs are drawn as follows:

* service time: uniform on 5–30 min
* hour: uniform on 8–20
* doctors: 1–6, with weights 22/22/18/14/12/12 %

The data has 600 rows, split 75/25 into 450 training and 150 test rows (`random_state=42`).
Generated waits run from 1.6 to 360 min, with a mean of 86 min and a median of 62 min. 95 % of
waits are under 268 min. Only 5 of the 600 rows reach the 360-min clip.

## Results (run of 2026-12-03)

| metric                        | value              |
|-------------------------------|--------------------|
| MAE (test, 150 rows)          | **10.25 min**      |
| RMSE (test)                   | **16.86 min**      |
| R² (test)                     | **0.938**          |
| 5-fold CV MAE (training set)  | 14.98 ± 1.05 min   |

Feature importance:

| feature            | importance |
|--------------------|-----------:|
| queue_size         | 0.463      |
| avg_service_time   | 0.344      |
| doctors_available  | 0.173      |
| hour_of_day        | 0.020      |

The CV MAE (about 15 min) is the more cautious figure. This particular 150-row test split
happens to be a bit easier than average. A perfect model would still have some error, because
the data contain random noise. For comparison, the noise-free formula itself scores an MAE of
5.6 min on this test set, where the mean wait is 74 min.

Predicted wait at a service time of 15 min and 11:00. The noise-free formula value is in
brackets. "–" means the combination breaks the load rule.

| queue | 1 doctor      | 2 doctors     | 3 doctors    | 4 doctors     |
|------:|--------------:|--------------:|-------------:|--------------:|
| 5     | 72.3 (92.0)   | 52.0 (47.0)   | 32.7 (32.0)  | 27.0 (24.5)   |
| 10    | 178.9 (182.0) | 89.8 (92.0)   | 68.6 (62.0)  | 51.2 (47.0)   |
| 20    | –             | 141.7 (182.0) | 98.1 (122.0) | 90.4 (92.0)   |
| 40    | –             | –             | –            | 121.7 (182.0) |

The model file is about 470 KB. Predicting one row takes about 3.4 ms. The model is saved with
`n_jobs=1`, because starting a thread pool for every single-row request only adds delay.

## Before / after

|                     | v2.1 (old)                      | v3.0 (this model)                                     |
|---------------------|---------------------------------|-------------------------------------------------------|
| training data       | 30 hand-made rows               | 600 rows from a documented formula                    |
| coverage            | queue 1–10, doctors 1–2         | queue 0–40 (≤ 12 per doctor), service 5–30, hours 8–20, doctors 1–6 |
| test set            | 8 rows                          | 150 rows, plus 5-fold CV                              |
| MAE / RMSE / R²     | 15.85 / 19.84 / 0.767           | 10.25 / 16.86 / 0.938 (CV MAE 14.98 ± 1.05)          |
| queue > 10          | same prediction for every value | wait keeps rising with queue size                     |

The two sets of numbers come from different data, so the comparison is rough. Even so, the new
model has a lower error on an 18× larger test set. Its CV error is also below the old model's
figure, and the old figure came from only 8 test rows.

## Limitations

* **Synthetic data.** The model copies the formula it was trained on. It has not learned from
  real hospital behaviour. Retraining on logged arrival and consultation times is the way to get
  real accuracy.
* **Waits are too low near the load limit.** This is the biggest weakness. Trees average
  neighbouring cases, and near the limit those neighbours are mostly lighter-loaded rows with
  more doctors. Data there is also sparse. As a result, predictions level off below the formula
  at long queues:
  * 2 doctors at queue 20: 142 min (formula 182 min)
  * 4 doctors at queue 40: 122 min (formula 182 min)
  * 3 doctors from queue 27 to 36: about 125–130 min (formula rises to 218 min)

  More data helps only partly. With 2,400 rows, 3 doctors at queue 36 rises from 129 to 174 min
  (formula 218 min). Wait estimates for very long queues should be read as lower bounds.
* **Step-shaped, mostly monotonic.** Random forests predict in steps. Across a grid of valid
  inputs, 62 of 5,760 steps from one queue size to the next dropped by more than 1 min. The
  largest drop was 4.6 min. Adding a doctor never raised a prediction by more than 0.6 min.
* **Outside the training ranges or the load rule, predictions stay flat at the nearest learned
  value**, because trees cannot extrapolate. The API should flag these inputs.
* **The time-of-day effect is small by design** (importance of hour: 0.020).
* The data do not include walk-ins, no-shows, emergencies jumping the queue, or doctor breaks.
