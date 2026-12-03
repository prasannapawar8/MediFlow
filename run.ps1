<#
  MediFlow one-command start (Windows PowerShell).
    .\run.ps1            start the server (trains the model / creates the DB if missing)
    .\run.ps1 -Demo      reset the database with demo data + demo staff accounts, then start
    .\run.ps1 -Install   install Python dependencies first (runtime + tests + plotting)
    .\run.ps1 -Test      run the backend test suite instead of starting
    .\run.ps1 -Port 8080 use another port
#>
param([switch]$Demo, [switch]$Install, [switch]$Test, [int]$Port = 8000)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

if ($Install) { python -m pip install -r "$root\backend\requirements-dev.txt" }

if (-not (Test-Path "$root\ml\models\waiting_time_model.pkl")) {
    Write-Host 'Training waiting-time model...' -ForegroundColor Cyan
    Push-Location "$root\ml"; try { python train_model.py } finally { Pop-Location }
}

Push-Location "$root\backend"
try {
    if ($Test) { python -m pytest -q; exit $LASTEXITCODE }
    if ($Demo) {
        python -m app.db.seed --demo --reset
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        Write-Host ''
        Write-Host 'Demo logins:  admin / Admin@123   reception / Reception@123   doctor / Doctor@123' -ForegroundColor Yellow
    }
    Write-Host ''
    Write-Host "MediFlow running at http://127.0.0.1:$Port" -ForegroundColor Green
    Write-Host "  Display board: http://127.0.0.1:$Port/#/display    API docs: http://127.0.0.1:$Port/api/docs"
    python -m uvicorn app.main:app --port $Port
} finally { Pop-Location }
