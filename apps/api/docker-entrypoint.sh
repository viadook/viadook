#!/bin/sh
# Запуск API в контейнере: миграции → первый администратор (если задан) → сервер.
set -e
alembic upgrade head
python -m app.bootstrap
exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips='*'
