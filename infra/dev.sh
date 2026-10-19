#!/bin/sh
# Запускает API и веб на хосте; Ctrl+C останавливает оба.
set -e
cd "$(dirname "$0")/.."
(cd apps/api && uv run uvicorn app.main:app --reload --host 0.0.0.0 --port "${API_PORT:-8000}") &
API_PID=$!
(cd apps/web && PORT="${WEB_PORT:-3000}" pnpm dev) &
WEB_PID=$!
trap 'kill $API_PID $WEB_PID 2>/dev/null' INT TERM EXIT
echo "API: http://localhost:${API_PORT:-8000}/docs   Веб: http://localhost:${WEB_PORT:-3000}"
wait
