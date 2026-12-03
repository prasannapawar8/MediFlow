"""Synthetic, queueing-inspired dataset for the MediFlow waiting-time model.

The data are SYNTHETIC. They are generated from a simple queueing formula, not
collected in a hospital. They let the pipeline (train -> evaluate -> serve) work
over a realistic range of inputs; they do not show real-hospital accuracy.

Features (order fixed; must match backend/app/core/constants.py MODEL_FEATURES):

    queue_size          int    0 - 40    patients ahead in the department queue
                                         (load rule: queue_size <= min(40, 12 * doctors_available))
    avg_service_time    float  5 - 30    average minutes per consultation
    hour_of_day         int    8 - 20    clock hour when the estimate is made
    doctors_available   int    1 - 6     doctors serving the queue

Target:

    waiting_time        float  minutes until the patient is seen

Generating formula
------------------
    base        = queue_size * avg_service_time / doctors_available
    congestion  = 1 + 0.20 * exp(-(h - 11)^2 / (2 * 1.2^2))     morning peak (~10-12)
                    + 0.08 * exp(-(h - 15)^2 / (2 * 1.0^2))     small afternoon bump
                    - 0.10 * exp(-(h - 20)^2 / (2 * 1.5^2))     quieter evening
    setup       = 2 minutes                                     registration / triage
    noise       ~ LogNormal(mean 0, sigma 0.10)                 about +-10 % multiplicative

    waiting_time = clip((base * congestion + setup) * noise, 0, 360)

Base wait is the classic "work ahead of you divided by servers" estimate: with
`doctors_available` parallel doctors, each patient ahead takes on average
`avg_service_time` minutes of one doctor's time.

Realistic load
--------------
An outpatient desk does not let one doctor accumulate 40 waiting patients;
patients are redistributed or turned away long before that. The generator
therefore caps the load per doctor:

    queue_size <= min(40, 12 * doctors_available)

(1 doctor -> at most 12 waiting, 2 -> 24, 3 -> 36, 4+ -> 40). The overall
queue range is still 0-40, so the model is no longer limited to queues <= 10,
but it is never trained on implausible combinations such as 40 patients for one
doctor. Waits therefore stay within roughly 0-300 min; the rare extreme
corner (12 patients per doctor at 30 min each during the morning peak) is clipped
at 360 min (6 h).

Sampling
--------
Features are sampled independently so the whole box is covered, with a bit more
mass where real departments usually are:

* doctors_available: 1-6 with weights 22/22/18/14/12/12 % (1-3 doctors most common)
* queue_size: given the doctors, 35 % uniform on 0-min(12, cap) (short queues),
  65 % uniform on 0-cap, where cap = min(40, 12 * doctors_available)
* avg_service_time: uniform on 5-30, rounded to 0.5 min
* hour_of_day: uniform integer 8-20

Run ``python dataset.py`` to write ``ml/data/waiting_time_synthetic.csv``.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

FEATURES: tuple[str, ...] = ("queue_size", "avg_service_time", "hour_of_day", "doctors_available")
TARGET = "waiting_time"
DATASET_NAME = "synthetic-queueing-v2"

QUEUE_RANGE = (0, 40)
SERVICE_RANGE = (5.0, 30.0)
HOUR_RANGE = (8, 20)
DOCTOR_VALUES = np.array([1, 2, 3, 4, 5, 6])
DOCTOR_WEIGHTS = np.array([0.22, 0.22, 0.18, 0.14, 0.12, 0.12])
PATIENTS_PER_DOCTOR_MAX = 12
LOAD_RULE = f"queue_size <= min({QUEUE_RANGE[1]}, {PATIENTS_PER_DOCTOR_MAX}*doctors_available)"

SETUP_MIN = 2.0
NOISE_SIGMA = 0.10
MAX_WAIT_MIN = 360.0

DATA_DIR = Path(__file__).resolve().parent / "data"
CSV_PATH = DATA_DIR / "waiting_time_synthetic.csv"


def congestion_factor(hour: np.ndarray | float) -> np.ndarray | float:
    """Mild time-of-day multiplier: morning peak, small afternoon bump, quiet evening."""
    h = np.asarray(hour, dtype=float)
    morning = 0.20 * np.exp(-((h - 11.0) ** 2) / (2 * 1.2**2))
    afternoon = 0.08 * np.exp(-((h - 15.0) ** 2) / (2 * 1.0**2))
    evening = 0.10 * np.exp(-((h - 20.0) ** 2) / (2 * 1.5**2))
    return 1.0 + morning + afternoon - evening


def max_queue(doctors_available):
    """Largest plausible queue for the given number of doctors (the load rule)."""
    return np.minimum(QUEUE_RANGE[1], PATIENTS_PER_DOCTOR_MAX * np.asarray(doctors_available, dtype=int))


def expected_wait(queue_size, avg_service_time, hour_of_day, doctors_available):
    """Noise-free waiting time in minutes (the formula above without the noise term)."""
    base = np.asarray(queue_size, float) * np.asarray(avg_service_time, float) / np.asarray(doctors_available, float)
    return np.clip(base * congestion_factor(hour_of_day) + SETUP_MIN, 0.0, MAX_WAIT_MIN)


def generate_dataset(n_samples: int = 600, seed: int = 42) -> pd.DataFrame:
    """Return a DataFrame with the four feature columns (in MODEL_FEATURES order) plus the target."""
    if n_samples <= 0:
        raise ValueError("n_samples must be positive")
    rng = np.random.default_rng(seed)

    doctors = rng.choice(DOCTOR_VALUES, size=n_samples, p=DOCTOR_WEIGHTS)
    cap = max_queue(doctors)
    short = rng.random(n_samples) < 0.35
    upper = np.where(short, np.minimum(12, cap), cap)
    queue = rng.integers(0, upper + 1)  # uniform on 0..upper, per row
    service = np.round(rng.uniform(*SERVICE_RANGE, n_samples) * 2) / 2
    hour = rng.integers(HOUR_RANGE[0], HOUR_RANGE[1] + 1, n_samples)

    noise = rng.lognormal(mean=0.0, sigma=NOISE_SIGMA, size=n_samples)
    raw = np.asarray(queue, float) * service / doctors * congestion_factor(hour) + SETUP_MIN
    wait = np.clip(raw * noise, 0.0, MAX_WAIT_MIN)

    df = pd.DataFrame(
        {
            "queue_size": queue.astype(int),
            "avg_service_time": service.astype(float),
            "hour_of_day": hour.astype(int),
            "doctors_available": doctors.astype(int),
            TARGET: np.round(wait, 1),
        }
    )
    return df[[*FEATURES, TARGET]]


def main() -> None:
    df = generate_dataset()
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    df.to_csv(CSV_PATH, index=False)
    print(f"Wrote {len(df)} rows to {CSV_PATH}")
    print(df.describe().round(2).to_string())


if __name__ == "__main__":
    main()
