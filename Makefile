# Единая точка входа (macOS / Linux). На Windows — infra\dev.ps1 с теми же командами.
.PHONY: setup dev up down migrate seed reset-db demo-data test e2e lint format api-client logs prod-up prod-down prod-logs

# Локальные адреса никогда не ходят через прокси
export NO_PROXY := localhost,127.0.0.1,::1
export no_proxy := $(NO_PROXY)

setup: ## зависимости, инфраструктура, миграции, демо-данные
	cp -n apps/api/.env.example apps/api/.env || true
	cp -n apps/web/.env.example apps/web/.env.local || true
	cp -n apps/processing/.env.example apps/processing/.env || true
	mkdir -p infra/data/recordings
	docker compose -f infra/docker-compose.yml up -d --wait postgres valkey rustfs
	docker compose -f infra/docker-compose.yml run --rm processing-db-init
	cd apps/api && uv sync && uv run python -m app.storage.bootstrap && uv run alembic upgrade head && uv run python -m app.seed
	cd apps/processing && uv sync
	cd apps/web && corepack pnpm install --frozen-lockfile

up: ## инфраструктура: Postgres, Valkey, LiveKit, Egress
	mkdir -p infra/data/recordings
	# Only long-running services: --wait fails on the one-shot processing-db-init (exit 0)
	docker compose -f infra/docker-compose.yml up -d --wait postgres valkey rustfs livekit egress
	docker compose -f infra/docker-compose.yml run --rm processing-db-init

down:
	docker compose -f infra/docker-compose.yml down

dev: up ## инфраструктура + API :8000 + веб :3000
	sh infra/dev.sh

migrate:
	cd apps/api && uv run alembic upgrade head

seed:
	cd apps/api && uv run python -m app.seed

reset-db: ## пересоздать базу разработки и демо-данные (стирает данные!)
	docker compose -f infra/docker-compose.yml exec -T postgres psql -U ux -d postgres -c 'DROP DATABASE IF EXISTS ux WITH (FORCE)' -c 'CREATE DATABASE ux'
	cd apps/api && uv run alembic upgrade head && uv run python -m app.seed

demo-data: ## записать настоящее демо-интервью с синтетическими дорожками (нужен запущенный make dev)
	cd apps/api && uv run python scripts/livekit_flow.py

test:
	cd apps/api && uv run pytest -q
	cd apps/processing && uv run pytest -q
	cd apps/web && corepack pnpm test

e2e: up ## сквозной сценарий в браузере (нужны запущенные API и веб: make dev)
	cd apps/web && corepack pnpm e2e

lint:
	cd apps/api && uv run ruff check . && uv run ruff format --check . && uv run basedpyright
	cd apps/processing && uv run ruff check . && uv run ruff format --check . && uv run basedpyright
	cd apps/web && corepack pnpm lint && corepack pnpm typecheck

format:
	cd apps/api && uv run ruff format .
	cd apps/processing && uv run ruff format .
	cd apps/web && corepack pnpm format

api-client: ## выгрузить OpenAPI из API и перегенерировать TypeScript-клиент
	cd apps/api && uv run python -m app.export_openapi
	cd apps/web && corepack pnpm api-client

logs:
	docker compose -f infra/docker-compose.yml logs -f --tail 50

# --- сервер (docker-compose.prod.yml, подробности в docs/DEPLOY.md) ---
prod-up: ## собрать и запустить всё на сервере (нужен .env из .env.prod.example)
	docker compose -f docker-compose.prod.yml --env-file .env up -d --build

prod-down:
	docker compose -f docker-compose.prod.yml down

prod-logs:
	docker compose -f docker-compose.prod.yml logs -f --tail 100

analysis-schemas: ## пересобрать JSON Schema результатов из общих моделей
	cd apps/processing && uv run python -m viadook_contracts.analysis_signals && uv run python -m viadook_contracts.analysis_report
	cp packages/contracts/src/viadook_contracts/schemas/*.json docs/architecture/
