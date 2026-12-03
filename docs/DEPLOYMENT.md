# Deploying MediFlow

MediFlow is **one container**: FastAPI serves the API (`/api`), the web app (`/`) and the
waiting-room board (`/#/display`), and keeps everything in one SQLite file at `/data/hospital.db`.
Back up `/data` and you have backed up the whole system.

| Path | Best for | HTTPS | Cost |
|---|---|---|---|
| [A. Hospital LAN](#a-hospital-lan-one-pc-or-mini-server) | A pilot inside one hospital; data never leaves the building | No (plain http on the LAN) | A PC you already have |
| [B. VPS + domain + Caddy](#b-vps-with-a-domain-and-automatic-https) | Access from several sites / phones over the internet | Yes, automatic | VPS + domain |
| [C. Render](#c-render-paas) | A shareable demo or a small managed deployment | Yes, automatic | Free (demo, no disk) or paid |

Everything below is copy-pasteable. Commands run from the repository folder.

---

## A. Hospital LAN (one PC or mini-server)

One machine runs MediFlow. Reception desks, doctors' PCs and the waiting-room TV open it in a browser.

### 1. Prepare the server PC

| | Windows 10/11 | Linux (Ubuntu/Debian) |
|---|---|---|
| Install Docker | [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/) (WSL 2 backend). In Settings → General, tick **Start Docker Desktop when you sign in**. | `curl -fsSL https://get.docker.com \| sh` then `sudo usermod -aG docker $USER` and log out/in |
| Get the code | `git clone https://github.com/prasannapawar8/MediFlow.git` | same |
| Keep it awake | Power settings → Sleep: **Never** | usually nothing to do |

**Give the server a fixed IP address** so the other desks always find it — either a DHCP
reservation on the hospital router (preferred) or a static IP in the network settings. Example below:
`192.168.1.50`.

### 2. Configure and start

```sh
cd MediFlow
cp .env.example .env            # Windows PowerShell: Copy-Item .env.example .env
# edit .env: at least MEDIFLOW_HOSPITAL_NAME; leave the rest commented for now
docker compose up -d --build
docker compose ps               # STATUS should become "healthy" within ~30 s
```

The container restarts automatically after a reboot or crash (`restart: unless-stopped`).
`docker-compose.yml` already sets `MEDIFLOW_COOKIE_SECURE=false`, which plain-http LAN logins need.

### 3. Open the firewall (port 8000)

| Windows (PowerShell as Administrator) | Linux (ufw) |
|---|---|
| `New-NetFirewallRule -DisplayName "MediFlow 8000" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private` | `sudo ufw allow from 192.168.1.0/24 to any port 8000 proto tcp` |

Make sure the Windows network is set to **Private**, not Public. Do **not** forward port 8000 on the
router: the LAN setup is meant to stay inside the hospital.

### 4. Use it from every desk

| Who | Opens |
|---|---|
| Server PC itself | `http://localhost:8000` |
| Reception / doctors' PCs | `http://192.168.1.50:8000` (bookmark it) |
| Waiting-room TV (smart-TV browser, a stick PC, or any PC on HDMI) | `http://192.168.1.50:8000/#/display` → full-screen (F11) |

The display board is public and shows **tokens only**, no names. Do the [first-run setup](#first-run-setup)
on any desk.

> Prefer not to use Docker? `.\run.ps1 -Install` (Windows) or `./run.sh --install` starts the same app
> with Python 3.11+, but in development mode and bound to `127.0.0.1` only. Docker is the supported
> way to serve other desks.

---

## B. VPS with a domain and automatic HTTPS

Any Linux VPS with 1 vCPU / 1 GB RAM is enough. Caddy obtains and renews a Let's Encrypt certificate
automatically.

1. **DNS:** create an `A` record, e.g. `mediflow.example.org → <VPS public IP>`. Wait until
   `ping mediflow.example.org` shows that IP.
2. **Server:**
   ```sh
   curl -fsSL https://get.docker.com | sh
   sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
   sudo git clone https://github.com/prasannapawar8/MediFlow.git /opt/mediflow
   cd /opt/mediflow
   sudo cp .env.example .env
   sudo nano .env      # set DOMAIN=mediflow.example.org and MEDIFLOW_HOSPITAL_NAME=...
   ```
3. **Start app + Caddy:**
   ```sh
   sudo docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
   sudo docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml logs -f caddy
   ```
   Wait for `certificate obtained successfully`, then open `https://mediflow.example.org`.

The overlay (`deploy/docker-compose.prod.yml`) removes the public port 8000 (only Caddy can reach
the app), turns `Secure` cookies + HSTS on and trusts Caddy's `X-Forwarded-For`, so the login
throttle sees real client IPs. The Caddy config is in `deploy/Caddyfile`.

Tip: put `alias dc='sudo docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml'`
in `~/.bashrc`; the commands below then become `dc ps`, `dc logs -f app`, and so on.

---

## C. Render (PaaS)

`render.yaml` is a Render Blueprint: Docker runtime, health check on `/api/health`, a 1 GB persistent
disk at `/data`, Singapore region.

1. Push the repo to GitHub (already at `prasannapawar8/MediFlow`).
2. Render dashboard → **New → Blueprint** → select the repo → Render reads `render.yaml`.
3. Fill in the prompted values (`sync: false`): `MEDIFLOW_HOSPITAL_NAME`, and optionally
   `MEDIFLOW_ADMIN_PASSWORD`, `MEDIFLOW_UPI_ID`, Razorpay keys. Leave the admin password blank to
   create the admin in the browser instead. Nothing is auto-generated, so you always know the password.
4. **Apply.** The first build takes a few minutes; the app is then at `https://mediflow-xxxx.onrender.com`.

| Plan | Disk | Use it for |
|---|---|---|
| Free | **None** — files are wiped on every deploy/restart, and the service sleeps when idle | Throwaway demo: delete the `disk:` block from `render.yaml` and set `MEDIFLOW_DEMO_MODE=true` (demo data + demo logins reload on each start) |
| Starter or above | Persistent disk at `/data` | Real use; note a service with a disk runs as a single instance and redeploys with a short downtime |

Render terminates HTTPS and sets `$PORT`; the image listens on it and trusts Render's forwarded
headers. Production mode means `Secure` cookies are on, which is correct here.

---

## First-run setup

| Option | How | When |
|---|---|---|
| **In the browser** (recommended) | Open the app → the setup screen asks for hospital name, your name, admin username and password → you are signed in as admin | Any manual install |
| **From the environment** | Set `MEDIFLOW_ADMIN_PASSWORD` (and optionally `MEDIFLOW_ADMIN_USERNAME`, default `admin`) before the first start. If the database has no users, that admin is created at startup and setup is skipped. | Automated deploys (Render, scripts) |

The environment admin is only created on an **empty** database; changing the variable later does
nothing. Change that password after the first login and then remove it from `.env`.

Then, as admin: add staff accounts (they get a temporary password and must change it), or let staff
**sign up** and approve them (turn self-signup off in admin settings when everyone is in). Roles:
`admin`, `reception`, `doctor` — see [SECURITY.md](SECURITY.md#roles).

## Demo mode

`MEDIFLOW_DEMO_MODE=true` loads demo doctors, patients and appointments **on an empty database**, plus
these accounts (also listed on the login page):

| Username | Password | Role |
|---|---|---|
| `admin` | `Admin@123` | admin |
| `reception` | `Reception@123` | reception |
| `doctor` | `Doctor@123` | doctor (Cardiology) |

Locally, `.\run.ps1 -Demo` / `./run.sh --demo` resets the local database and loads the same data.
**Never enable demo mode on a deployment that holds real patients** — the passwords are public.

## Updating

```sh
git pull
docker compose up -d --build          # VPS: add  -f docker-compose.yml -f deploy/docker-compose.prod.yml
docker image prune -f                 # optional: remove the old image
```

The database lives in the `mediflow-data` volume, so it survives rebuilds; the schema is migrated
additively at startup. Take a backup before updating. Render redeploys automatically on every push
(`autoDeploy: true`).

## Backups & restore

**From the browser:** an admin can download a consistent snapshot any time
(`GET /api/admin/backup` → `mediflow-backup-YYYYMMDD-HHMM.db`). Fine for a weekly copy to a USB drive.

**Automatic (server):** `deploy/backup.sh` takes a snapshot with the SQLite online-backup API inside
the running container (safe during working hours), checks `PRAGMA integrity_check`, gzips it to
`./backups/` and keeps the newest 14.

```sh
sh deploy/backup.sh                              # one backup now
BACKUP_DIR=/srv/backups KEEP=30 sh deploy/backup.sh
crontab -e                                       # then add (twice a day):
30 13,23 * * *  cd /opt/mediflow && sh deploy/backup.sh >> backups/backup.log 2>&1
```

On Windows run it from **Git Bash** (`sh deploy/backup.sh`) and schedule it with Task Scheduler
(program `C:\Program Files\Git\bin\sh.exe`, arguments `deploy/backup.sh`, start in the repo folder).
Copy backups **off the machine** (USB drive, a second PC, encrypted cloud storage) — a backup on the
same disk does not survive a disk failure.

**Restore** (replaces the current database):

```sh
gunzip -k backups/mediflow-20261203-233000.db.gz
docker compose stop app
docker compose run --rm --no-deps -v "$PWD/backups:/restore" app \
  sh -c 'rm -f /data/hospital.db-wal /data/hospital.db-shm && cp /restore/mediflow-20261203-233000.db /data/hospital.db'
docker compose start app
```

A file downloaded from the admin UI restores the same way (put it in `backups/`, skip `gunzip`).
On Render, restore from one of the automatic daily disk snapshots (service → Disks), and keep
your own downloads from the admin UI as well.

## Retraining the wait-time model on real visits

Every registered patient stores the model inputs and the estimate printed on the slip; once called,
the real wait is known. With at least 50 called patients, `--db` trains on synthetic + real rows and
reports test metrics on held-out **real** visits only. Do it on a development machine from a backup,
then ship the new model:

```sh
gunzip -k backups/mediflow-20261203-233000.db.gz
python -m pip install -r backend/requirements-dev.txt
python ml/train_model.py --db backups/mediflow-20261203-233000.db   # writes ml/models/*.pkl + model_meta.json
git add ml/models && git commit -m "Retrain wait-time model on real visits" && git push
# on the server:
git pull && docker compose up -d --build
```

Compare the live MAE (`GET /api/model/info` → `live`) before and after.

## Logs & status

| What | Command |
|---|---|
| Container state / health | `docker compose ps` |
| Live app logs | `docker compose logs -f app` (add `--tail 200` for recent lines) |
| Caddy / certificate logs | `docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml logs -f caddy` |
| Health endpoint | `curl http://localhost:8000/api/health` |
| Shell in the container | `docker compose exec app sh` |
| Audit trail | Dashboard → activity feed (who registered, called, paid, changed users, downloaded backups) |

Logs are rotated (5 × 10 MB). Verbosity: `MEDIFLOW_LOG_LEVEL=debug|info|warning|error`.

## Configuration

All settings are environment variables with the prefix `MEDIFLOW_`, documented line by line in
[`.env.example`](../.env.example). The important ones:

| Variable | Default (Docker) | Notes |
|---|---|---|
| `MEDIFLOW_ENV` | `production` | Secure cookies, API docs hidden, no CORS |
| `MEDIFLOW_HOSPITAL_NAME` | `MediFlow Hospital` | Setup / admin settings override it |
| `MEDIFLOW_DB_PATH` | `/data/hospital.db` | Keep `/data` on a volume / disk |
| `MEDIFLOW_ADMIN_USERNAME` / `_PASSWORD` | `admin` / empty | Creates the first admin on an empty DB |
| `MEDIFLOW_DEMO_MODE` | `false` | Demo data + public demo logins |
| `MEDIFLOW_COOKIE_SECURE` | `true` (prod); compose LAN sets `false` | Must be `false` over plain http |
| `MEDIFLOW_UPI_ID`, `MEDIFLOW_RAZORPAY_KEY_ID` / `_SECRET` | empty | UPI QR; verified online payments |
| `TZ` | `Asia/Kolkata` | Local time for timestamps, "today", hourly chart |
| `HOST_PORT` (compose) | `8000` | Port on the server for the LAN setup |
| `DOMAIN` (compose prod) | — | Domain for Caddy HTTPS |
| `FORWARDED_ALLOW_IPS` | `*` (image), `127.0.0.1` (LAN compose) | Which proxies may set the client IP |

## Troubleshooting

| Symptom | Likely cause → fix |
|---|---|
| Other desks can't open `http://<ip>:8000` | Firewall rule missing / network set to Public (step A3); wrong IP (`ipconfig` / `ip a`); server asleep |
| Login "works" but you are immediately signed out (LAN) | `Secure` cookie over http. Keep `MEDIFLOW_COOKIE_SECURE=false` for the LAN, or use HTTPS (path B) |
| `docker compose ps` shows `unhealthy` | `docker compose logs app` — usually a bad value in `.env` (e.g. `MEDIFLOW_SESSION_HOURS=abc`, or `VAR=` left empty for a true/false setting) |
| `.env` change has no effect | Recreate the container: `docker compose up -d` (a `restart` does not reload `.env`) |
| Port 8000 already in use | Set `HOST_PORT=8080` in `.env`, then `docker compose up -d`, and use `:8080` |
| Times are off by 5½ hours | `TZ` overridden to UTC; set `TZ=Asia/Kolkata` (or the hospital's zone) |
| Caddy: `certificate obtain failed` | DNS not pointing at the server yet, or ports 80/443 blocked by the provider firewall |
| `unable to open database file` / permission denied on `/data` (some PaaS disks are root-owned) | Rebuild with `--build-arg APP_USER=root` (on Render add an env var `APP_USER=root`, which Render passes as a build arg) |
| Render free: data disappeared | Expected — the free plan has no disk. Use demo mode or a paid plan with the disk |
| Setup screen appears again after a redeploy | The database is not on persistent storage — check the volume / disk is mounted at `/data` |
| "Your account is waiting for admin approval" | An admin must approve the signup (Users screen) |
| Locked out after failed logins (429) | 5 failures per username + IP in 15 min. Wait for the `Retry-After` time; a container restart also clears lockouts |
| Forgot the only admin password | Restore a backup, or (data loss) stop the app and start with a fresh volume. Keep a second admin account to avoid this |
| Wait estimates say "heuristic" | The model file failed to load; check `docker compose logs app` and `/api/health` → `model_loaded` |
