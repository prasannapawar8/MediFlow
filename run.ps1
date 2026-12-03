<#
  MediFlow one-command start (Windows PowerShell).
    .\run.ps1            start the server (trains the model / creates the DB if missing)
    .\run.ps1 -Demo      reset the database with realistic demo data, then start
    .\run.ps1 -Install   install Python dependencies first
    .\run.ps1 -Test      run the backend test suite instead of starting
#>
param([switch]$Demo, [switch]$Install, [switch]$Test, [int]$Port = 8000)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

if ($Install) { python -m pip install -r "$root\backend\requirements.txt" }

if (-not (Test-Path "$root\ml\models\waiting_time_model.pkl")) {
    Write-Host 'Training waiting-time model...' -ForegroundColor Cyan
    Push-Location "$root\ml"; try { python train_model.py } finally { Pop-Location }
}

Push-Location "$root\backend"
try {
    if ($Test) { python -m pytest -q; exit $LASTEXITCODE }
    if ($Demo) { python -m app.db.seed --demo --reset }
    Write-Host "MediFlow running at http://127.0.0.1:$Port  (API docs: /docs)" -ForegroundColor Green
    python -m uvicorn app.main:app --port $Port
} finally { Pop-Location }
