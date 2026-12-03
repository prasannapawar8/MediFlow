# MediFlow — single-container image (FastAPI API + static frontend + ML model).
#
#   docker build -t mediflow .
#   docker run -d -p 8000:8000 -v mediflow-data:/data --name mediflow mediflow
#
# The SQLite database lives in /data (mount a volume there). See docs/DEPLOYMENT.md.

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Runtime dependencies only (tests and plotting live in requirements-dev.txt).
COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

# Application code. ml/: only the saved model and the training scripts (no dataset, no figures).
COPY backend/app backend/app
COPY frontend frontend
COPY ml/models ml/models
COPY ml/dataset.py ml/train_model.py ml/

# The model was pickled with a specific scikit-learn version. If it does not load cleanly with the
# version installed here, retrain it (deterministic: seed 42, a few seconds).
RUN python -W error::UserWarning -c "import joblib; joblib.load('ml/models/waiting_time_model.pkl')" \
    || python ml/train_model.py

# Non-root user that owns the data directory.
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin mediflow \
    && mkdir -p /data \
    && chown -R mediflow:mediflow /data

# Timestamps, "today" and the hourly chart use local time: set TZ to the hospital's zone.
ENV MEDIFLOW_ENV=production \
    MEDIFLOW_DB_PATH=/data/hospital.db \
    TZ=Asia/Kolkata \
    PORT=8000

VOLUME ["/data"]
# Runs as the unprivileged "mediflow" user. Escape hatch for hosts that mount a root-owned disk
# at /data: build with --build-arg APP_USER=root (see docs/DEPLOYMENT.md, troubleshooting).
ARG APP_USER=mediflow
USER ${APP_USER}
WORKDIR /app/backend
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["python", "-c", "import os, sys, urllib.request; r = urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT', '8000'), timeout=4); sys.exit(0 if r.status == 200 else 1)"]

# Shell form so $PORT (set by Render and other PaaS hosts) is honoured; exec keeps uvicorn as PID 1.
# Behind a reverse proxy (Caddy, Render) X-Forwarded-* is trusted so the real client IP reaches the
# login throttle. When the port is exposed directly (LAN), set FORWARDED_ALLOW_IPS=127.0.0.1 so
# clients cannot spoof it - docker-compose.yml does this.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --log-level ${MEDIFLOW_LOG_LEVEL:-info} --proxy-headers --forwarded-allow-ips=\"${FORWARDED_ALLOW_IPS:-*}\""]
