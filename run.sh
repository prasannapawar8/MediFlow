#!/usr/bin/env sh
# MediFlow one-command start (macOS / Linux / Git Bash).
#   ./run.sh            start the server (trains the model / creates the DB if missing)
#   ./run.sh --demo     reset the database with realistic demo data, then start
#   ./run.sh --install  install Python dependencies first
#   ./run.sh --test     run the backend test suite instead of starting
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
PY="${PYTHON:-python}"
PORT="${PORT:-8000}"

for arg in "$@"; do
  case "$arg" in
    --install) "$PY" -m pip install -r "$ROOT/backend/requirements.txt" ;;
  esac
done

if [ ! -f "$ROOT/ml/models/waiting_time_model.pkl" ]; then
  echo "Training waiting-time model..."
  (cd "$ROOT/ml" && "$PY" train_model.py)
fi

cd "$ROOT/backend"
for arg in "$@"; do
  case "$arg" in
    --test) exec "$PY" -m pytest -q ;;
    --demo) "$PY" -m app.db.seed --demo --reset ;;
  esac
done

echo "MediFlow running at http://127.0.0.1:$PORT  (API docs: /docs)"
exec "$PY" -m uvicorn app.main:app --port "$PORT"
