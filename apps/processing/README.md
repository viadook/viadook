# Обработка записей

Самостоятельный компонент: принимает задания по HTTP, ведёт очередь и попытки в собственной базе PostgreSQL,
читает входы и пишет результаты в S3, передаёт прогресс сохранёнными событиями SSE.
Код API интервью, его таблицы и запущенный сайт для разработки расчёта не нужны.

Сейчас `experimental/` — набросок из доступных модулей для проверки интеграции. Это не реальный валидированный
пайплайн эмоций; качество индексов и выводов на интервью не установлено.

## С чего начать разработчику пайплайна

1. Прочитайте [`handler.process`](src/viadook_processing/handler.py). Это точка замены алгоритма.
2. На вход приходят `manifest` (шкала времени, этапы, метки, дорожки), `paths` (id дорожки → локальный файл),
   `options`, каталог `output_dir`, подтверждение согласия и callback `progress`.
   В обработчике алгоритма не нужны S3-клиент, очередь, HTTP или БД: загрузку и публикацию делает инфраструктура.
3. В `output_dir` создайте `report.json`, соответствующий `viadook_contracts.analysis_report.InsightReport`.
   Необязательны `transcript.json` и JSONL сигналов. Исходные файлы не изменяйте.
   Перед публикацией проверяются схема отчёта, расшифровки и соответствие `interview_id` заданию.
4. Сообщайте ход работы: `progress({"event": "progress", "phase": "audio", "fraction": 0.25})`.
   Доля 0…1 относится ко всему заданию; названия фаз короткие (до 24 символов).
   Новый формат результатов требует отдельной версии контракта и поддержки в потребителе сайта.
5. Запускайте локальные примеры и тесты без интервью. Сервис и контейнер нужны только для проверки доставки.

## Автономный пример без платформы, S3 и БД

Нужны uv, Python 3.13 и FFmpeg в PATH. Выполняйте из `apps/processing`:

```bash
uv sync
uv run python examples/fixture.py /tmp/viadook-processing-example
uv run viadook-process /tmp/viadook-processing-example/job.json
# Результат: /tmp/viadook-processing-example/output/report.json
uv run pytest -q
```

Можно подставить собственный `job.json`: пример содержит все поля локального входа.
Пути в нём относятся к машине разработчика; межсервисный запрос использует ссылки S3, а не локальные пути.
Ошибки пишутся строкой JSON с `event: error`, стабильным `code` и кодом выхода 1.

## Самостоятельный HTTP-сервис

```bash
cp .env.example .env
# make setup из корня создаёт роль/базу processing и настраивает локальный RustFS
uv run uvicorn viadook_processing.main:app --host 127.0.0.1 --port 8090
```

Секрет в `PROCESSING_API_TOKEN` должен совпадать с `UX_PROCESSING_TOKEN` у API интервью.
Dev-значения шаблона предназначены для localhost. На сервере — отдельные случайные секреты.
`GET /health` проверяет базу и фоновые задачи. `/v1/*` требует `Authorization: Bearer <token>`.
Запуск в серверном Compose: сервис `processing`, отдельный Dockerfile, образ и ограничения CPU/RAM.

Полный [протокол](../../docs/architecture/PROCESSING.md):

- `POST /v1/jobs` → 202 только после сохранения задания. Повтор одинакового `job_id` и тела безопасен,
  другое тело с тем же id → 409 `job_payload_conflict`.
- `GET /v1/jobs/{id}` — снимок состояния; `GET /v1/capabilities` — реальные доступные модули этого сервиса.
- `GET /v1/events?after=N` — SSE `event: job`, `id: N`, JSON `JobEvent`; после обрыва есть воспроизведение событий.

Очередь FIFO среди доступных зафиксированных заданий, одна вычислительная задача на процесс сервиса.
Реплики используют `SKIP LOCKED`. Уведомления PostgreSQL будят ожидание; сами задания и события — в таблицах.
Lease обновляется и при загрузке/публикации. Прерванная попытка возвращается в очередь, максимум
`PROCESSING_MAX_ATTEMPTS` (3). Истёкшая попытка не может опубликовать статус новой.
Обычная ошибка алгоритма завершает задание ошибкой; повтор пользователь запускает кнопкой.
Общий лимит — `PROCESSING_JOB_TIMEOUT_SECONDS` (7200). При остановке убивается также дочерний FFmpeg.

Схема создаётся идемпотентно из `src/viadook_processing/bootstrap.sql` под блокировкой. `migrations/001_initial.sql`
— копия исходной версии; автоматического исполнителя последовательных миграций пока нет.
При изменении схемы добавьте миграцию и обеспечьте её применение до запуска рабочего процесса.
Обработчик не подключается к базе `ux`; роль `processing` должна владеть только своей базой.

## Необязательные модели

```bash
uv sync --extra analysis
uv run python scripts/download_analysis_models.py models
```

`PROCESSING_MODELS_DIR` указывает на каталог весов. Контейнер собирается с `INSTALL_ANALYSIS=true`, затем:

```bash
docker compose -f docker-compose.prod.yml --env-file .env exec processing python scripts/download_analysis_models.py /data/models
```

Команда Compose выполняется из корня репозитория. Веса загружаются отдельно, в git не попадают.
Лицензии и исключение GPL-библиотек — [LICENSES.md](../../docs/LICENSES.md).

## Проверки инфраструктуры

```bash
uv run ruff check .
uv run ruff format --check .
uv run basedpyright
PROCESSING_TEST_DATABASE_URL=postgresql://processing:processing_dev_password@localhost:55442/processing uv run pytest -q
PROCESSING_TEST_S3_ENDPOINT_URL=http://localhost:59000 uv run pytest -q -m s3
```

Тесты PostgreSQL создают и удаляют только собственные временные схемы, S3 — собственные тестовые корзины.
Без переменных соответствующие интеграционные тесты пропускаются. Проверяются повторная доставка, порядок,
восстановление lease, защита старых попыток, replay SSE и целостность объектов.
