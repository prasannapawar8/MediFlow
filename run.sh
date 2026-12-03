#!/usr/bin/env sh
# MediFlow one-command start (macOS / Linux / Git Bash).
#   ./run.sh            start the server (trains the model / creates the DB if missing)
#   ./run.sh --demo     reset the database with demo data + demo staff accounts, then start
#   ./run.sh --install  install Python dependencies first (runtime + tests + plotting)
#   ./run.sh --test     run the backend test suite instead of starting
#   PORT=8080 ./run.sh  use another port
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
PY="${PYTHON:-python}"
PORT="${PORT:-8000}"

for arg in "$@"; do
  case "$arg" in
    --install) "$PY" -m pip install -r "$ROOT/backend/requirements-dev.txt" ;;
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
    --demo)
      "$PY" -m app.db.seed --demo --reset
      echo ""
      echo "Demo logins:  admin / Admin@123   reception / Reception@123   doctor / Doctor@123"
      ;;
  esac
done

echo ""
echo "MediFlow running at http://127.0.0.1:$PORT"
echo "  Display board: http://127.0.0.1:$PORT/#/display    API docs: http://127.0.0.1:$PORT/api/docs"
exec "$PY" -m uvicorn app.main:app --port "$PORT"
