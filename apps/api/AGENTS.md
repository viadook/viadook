# apps/api — специфика бэкенда

Общие правила — корневой `AGENTS.md`. Здесь только то, что относится к API.

- Python 3.13, менеджер `uv` (`uv sync`, `uv run`), версии закреплены в `uv.lock`.
- Слои: `routers` (тонкие) → `services` (логика и права) → `models` (SQLAlchemy 2 async). Схемы Pydantic v2 в `schemas`.
  Роутер не содержит бизнес-логики и проверок прав.
- Сервис получает `Principal(user_id, workspace_id, role)` из сессии; чужое → `NotFoundError` (404), нехватка роли → `ForbiddenError` (403).
- Все ошибки — наследники `AppError(code, status, title)`; обработчик отдаёт `application/problem+json`.
- Состояние интервью меняется только через `services/interview_state.py` (под `SELECT … FOR UPDATE` строки интервью,
  событие `interview_events` с `seq`). Не обновляй `interviews.status` напрямую в других местах.
- Медиасервер — только через интерфейс `media.MediaServer`; в тестах `FakeMediaServer`. Файлы — только через `storage.StorageBackend`.
- Время: `utcnow()` из `core/clock.py` (подменяется в тестах). Naive datetime запрещены.
- Тесты: `pytest` + `pytest-asyncio`, тестовая БД `ux_test_*` (миграции прогоняются на ней); `tests/test_isolation.py`,
  `tests/test_permissions.py` — обязательны для каждого ресурса. Метка `-m livekit` — интеграция с настоящим LiveKit.
- Миграции Alembic: одна миграция на изменение схемы, имя с номером; обновить `docs/architecture/DOMAIN_MODEL.md`.
- OpenAPI: `make api-client` из корня после любого изменения контракта.
- Линтеры: `uv run ruff check`, `ruff format --check`, `basedpyright`.

- Обработка запускается через durable outbox и HTTP в `apps/processing`; API хранит проекцию прогресса.
  Не выполняй расчёт в API и не передавай обработчику доступ к БД интервью.
- События браузера `/analysis/events` проходят те же проверки доступа, что и обычный статус.
  Соединение SSE не должно держать транзакцию запроса открытой.
