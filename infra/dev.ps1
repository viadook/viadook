# Единая точка входа для Windows. Использование: powershell -ExecutionPolicy Bypass -File infra\dev.ps1 <команда>
# Команды: setup | up | down | dev | migrate | seed | reset-db | demo-data | test | e2e | lint | api-client | logs
param([Parameter(Position = 0)][string]$Cmd = "help")
# Ошибки нативных команд ловим по коду выхода (Invoke-In), а не по stderr: pnpm/uv пишут прогресс в stderr
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$compose = Join-Path $root "infra\docker-compose.yml"
# Локальные адреса никогда не ходят через прокси; "кривые" прокси-переменные без схемы ломают клиент LiveKit
$env:NO_PROXY = "localhost,127.0.0.1,::1"
function Invoke-In($dir, [scriptblock]$block) { Push-Location (Join-Path $root $dir); try { & $block; if ($LASTEXITCODE -ne 0) { throw "Команда завершилась с кодом $LASTEXITCODE" } } finally { Pop-Location } }
function Copy-IfMissing($from, $to) { if (-not (Test-Path (Join-Path $root $to))) { Copy-Item (Join-Path $root $from) (Join-Path $root $to) } }

switch ($Cmd) {
  "setup" {
    Copy-IfMissing "apps\api\.env.example" "apps\api\.env"
    Copy-IfMissing "apps\web\.env.example" "apps\web\.env.local"
    Copy-IfMissing "apps\processing\.env.example" "apps\processing\.env"
    New-Item -ItemType Directory -Force (Join-Path $root "infra\data\recordings") | Out-Null
    docker compose -f $compose up -d --wait postgres valkey rustfs
    docker compose -f $compose run --rm processing-db-init
    Invoke-In "apps\api" { uv sync; uv run python -m app.storage.bootstrap; uv run alembic upgrade head; uv run python -m app.seed }
    Invoke-In "apps\processing" { uv sync }
    Invoke-In "apps\web" { corepack pnpm install --frozen-lockfile }
  }
  "up" {
    New-Item -ItemType Directory -Force (Join-Path $root "infra\data\recordings") | Out-Null
    # Only long-running services: --wait fails on the one-shot processing-db-init (exit 0)
    docker compose -f $compose up -d --wait postgres valkey rustfs livekit egress
    docker compose -f $compose run --rm processing-db-init
  }
  "down" { docker compose -f $compose down }
  "dev" {
    & $PSCommandPath up
    Invoke-In "apps\api" { uv run python -m app.storage.bootstrap }
    $api = Start-Process uv -ArgumentList "run", "uvicorn", "app.main:app", "--reload", "--host", "0.0.0.0", "--port", "8000" -WorkingDirectory (Join-Path $root "apps\api") -PassThru -NoNewWindow
    $analysis = Start-Process uv -ArgumentList "run", "uvicorn", "viadook_processing.main:app", "--reload", "--host", "127.0.0.1", "--port", "8090" -WorkingDirectory (Join-Path $root "apps\processing") -PassThru -NoNewWindow
    $env:PORT = "3000"
    $web = Start-Process cmd.exe -ArgumentList "/c", "corepack pnpm dev" -WorkingDirectory (Join-Path $root "apps\web") -PassThru -NoNewWindow
    Write-Host "API: http://localhost:8000/docs   Веб: http://localhost:3000   (Ctrl+C — остановить)"
    try { Wait-Process -Id $api.Id, $analysis.Id, $web.Id } finally { Stop-Process -Id $api.Id -Force -ErrorAction SilentlyContinue; taskkill /PID $analysis.Id /T /F | Out-Null; taskkill /PID $web.Id /T /F | Out-Null }
  }
  "migrate" { Invoke-In "apps\api" { uv run alembic upgrade head } }
  "seed" { Invoke-In "apps\api" { uv run python -m app.seed } }
  "reset-db" {
    docker compose -f $compose exec -T postgres psql -U ux -d postgres -c "DROP DATABASE IF EXISTS ux WITH (FORCE)" -c "CREATE DATABASE ux"
    Invoke-In "apps\api" { uv run alembic upgrade head; uv run python -m app.seed }
  }
  "demo-data" { Invoke-In "apps\api" { uv run python scripts/livekit_flow.py } }
  "test" { Invoke-In "apps\api" { uv run pytest -q }; Invoke-In "apps\processing" { uv run pytest -q }; Invoke-In "apps\web" { corepack pnpm test } }
  "e2e" { & $PSCommandPath up; Invoke-In "apps\web" { corepack pnpm e2e } }
  "lint" {
    Invoke-In "apps\api" { uv run ruff check .; uv run ruff format --check .; uv run basedpyright }
    Invoke-In "apps\processing" { uv run ruff check .; uv run ruff format --check .; uv run basedpyright }
    Invoke-In "apps\web" { corepack pnpm lint; corepack pnpm typecheck }
  }
  "api-client" { Invoke-In "apps\api" { uv run python -m app.export_openapi }; Invoke-In "apps\web" { corepack pnpm api-client } }
  "logs" { docker compose -f $compose logs -f --tail 50 }
  default { Write-Host "Команды: setup | up | down | dev | migrate | seed | reset-db | demo-data | test | e2e | lint | api-client | logs" }
}
