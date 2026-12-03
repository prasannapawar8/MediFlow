# MediFlow API Contract (v3.0)

Source of truth for backend and frontend. All endpoints are under the prefix **`/api`**.
JSON in, JSON out. Timestamps are local time ISO strings without timezone, seconds precision:
`"2026-12-03T10:15:42"`. Dates `"YYYY-MM-DD"`, times `"HH:MM"`. Money is integer rupees.

## Error format

FastAPI default shape `{"detail": "..."}`.

| Status | When |
|--------|------|
| 400 | Business rule broken (invalid appointment status, doctor not in department, past date, unknown department) |
| 404 | Unknown token / id, or no waiting patient on call-next |
| 409 | Invalid patient status transition |
| 422 | Pydantic validation failed (shape/range) |

## Shared objects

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
  "payment_id": "DEMO_1733200000_ab12", "amount_paid": 600,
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
  "payment_id": null, "amount_paid": null, "created_at": "2026-12-03T09:02:10" }
```
`status`: `Scheduled | Confirmed | Completed | Cancelled`.

---

## System

### `GET /api/health`
`{"status": "ok", "version": "3.0.0", "model_loaded": true, "server_time": "2026-12-03T10:15:42"}`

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
of today. `revenue_today` = sum of `amount_paid` of patients registered today + appointments created today.

### `GET /api/activity?limit=20`
Newest first. `limit` 1–100, default 20.
```json
[{ "id": 31, "type": "patient_registered", "message": "T009 Riya Sharma registered — Cardiology",
   "token": "T009", "created_at": "2026-12-03T10:15:42" }]
```
`type` ∈ `patient_registered, patient_called, consultation_started, consultation_completed,
payment_confirmed, appointment_booked, appointment_status, doctor_added, doctor_availability`.

---

## Patients

### `POST /api/patients/register` → **201** Patient
```json
{ "name": "Riya Sharma", "age": 34, "gender": "Female", "mobile": "+91 98765-43210",
  "place": "Pune", "department": "Cardiology", "priority": "Normal",
  "payment_id": "DEMO_...", "amount_paid": 600 }
```
Validation: `name` 2–100 chars (trimmed); `age` int 0–120; `gender` enum; `mobile` → strip spaces,
hyphens, brackets, then must match `^\+?\d{10,15}$`; `place` 2–100; `department` must be a configured
department (else **400**); `priority` default `Normal`; `payment_id` optional ≤100 chars;
`amount_paid` optional int ≥ 0. The stored mobile is the cleaned value.

### `GET /api/patients?department=&status=&limit=50`
Array of Patient, newest first. `limit` 1–500.

### `GET /api/patients/{token}` → Patient (404 if unknown). Token lookup is case-insensitive.

### `POST /api/patients/{token}/confirm-payment`
Body `{"payment_id": "pay_xyz", "amount": 600}` → Patient.

### `POST /api/patients/{token}/start`  — `Called → In Consultation`, else 409. → Patient
### `POST /api/patients/{token}/complete` — `In Consultation → Completed`, else 409. → Patient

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

### `GET /api/display`
Waiting-room board, all departments:
```json
{ "server_time": "...", "departments": [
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
  "payment_id": null, "amount_paid": null }
```
`doctor_id` optional — if null the first *available* doctor of the department is assigned (any doctor
of the department if none available), preferring a doctor who is free at that slot. Doctor must belong
to the department (400). Date must not be in the past, and a time earlier today is refused (400).
A doctor cannot hold two live (non-cancelled) appointments at the same date and time (400). `time` `HH:MM` 24h. `reason` optional ≤200. `fee` = appointment fee of department.
If `payment_id` is given the appointment is created `Confirmed`, otherwise `Scheduled`.

### `GET /api/appointments?department=&date=&status=` → [Appointment] ordered by date, time.
### `PUT /api/appointments/{id}/status` → Appointment
`{"status": "Completed"}`; unknown status → **400**; unknown id → 404.
### `POST /api/appointments/{id}/confirm-payment` → Appointment (status `Confirmed`)
Body `{"payment_id": "...", "amount": 1200}`.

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
  "note": "Synthetic data; metrics show the pipeline works, not real-hospital accuracy." }
```
If not loaded: `{"loaded": false}` plus nulls.
