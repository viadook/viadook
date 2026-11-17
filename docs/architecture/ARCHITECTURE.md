# Архитектура

## 1. Компоненты и информационные потоки

```mermaid
flowchart LR
  subgraph Browser["Браузеры"]
    RW["Интервьюер<br/>Next.js: список, комната, результаты"]
    PW["Респондент (без аккаунта)<br/>Next.js: согласие, проверка, комната"]
  end
  subgraph Server["Наш сервер"]
    API["API (FastAPI)<br/>аккаунты, интервью, метки, состояние,<br/>токены LiveKit, вебхуки, результаты"]
    REC["Сервис состояния и записи<br/>(внутри API): пауза, egress, manifest"]
    DB[("PostgreSQL<br/>метаданные, события")]
    FS[("Хранилище файлов<br/>StorageBackend: RustFS / S3")]
  end
  subgraph Media["Медиа (LiveKit)"]
    LK["LiveKit server (SFU)"]
    EG["LiveKit Egress<br/>track egress"]
    VK[("Valkey")]
  end
  AN["Будущий пайплайн анализа (Python)"]:::later

  RW -- "HTTPS: сессия-cookie,<br/>куски записи с устройства" --> API
  PW -- "HTTPS: токен ссылки,<br/>куски записи с устройства" --> API
  RW <-- "WebRTC: свои камера/микрофон,<br/>потоки респондента" --> LK
  PW <-- "WebRTC: камера, микрофон, экран" --> LK
  API -- "токены, список участников,<br/>старт/стоп egress" --> LK
  LK -- "вебхуки: участники, дорожки, egress" --> API
  LK <--> VK
  LK -- "дорожки" --> EG
  EG <--> VK
  EG -- "файл на дорожку" --> FS
  API <--> DB
  API -- "чтение, Range" --> FS
  FS -.-> AN
  DB -.-> AN
  classDef later stroke-dasharray: 5 5
```

Потоки:
1. **Управление** (HTTPS, JSON): интервьюер ↔ API. Cookie-сессия + CSRF-заголовок. Респондент ↔ API: токен ссылки, затем токен сессии респондента.
2. **Медиа** (WebRTC): браузеры ↔ LiveKit. Входной токен выдаёт только API, права минимальные (ACCESS.md).
3. **Состояние**: API — единственный источник правды. Входы: вебхуки LiveKit (мгновенно), сверка `ListParticipants`
   раз в 2 секунды для живых интервью (ловит mute — вебхука на него нет), сообщения клиентов о причине. Клиенты узнают
   состояние опросом `GET /interviews/{id}/state?after=<seq>`.
4. **Запись**: API при публикации обязательной дорожки в статусах `running`/`paused` запускает track egress; файл
   пишется в хранилище; вебхук `egress_ended` фиксирует длительность и размер (RECORDING_AND_SYNC.md).
5. **Запись на устройстве**: браузер участника ещё и пишет свои камеру, микрофон, экран и отправляет куски на API отдельными запросами
   (независимо от связи с комнатой); API складывает куски, склеивает файл и совмещает его со шкалой сервера по звуку
   (LOCAL_RECORDING.md, RECORDING_AND_SYNC.md). Серверная запись остаётся запасной.
6. **Результаты**: API отдаёт файлы с HTTP Range, `manifest.json` и `marks.csv` формирует из базы.

## 2. Модули API (apps/api)

```
app/
  core/        конфиг, БД, сессии, ошибки (problem+json), время (UTC), безопасность
  models/      SQLAlchemy 2 (async)
  schemas/     Pydantic v2 (контракт OpenAPI)
  services/    бизнес-логика и права (единственное место проверок): workspaces, clients, projects, interviews,
               marks, respondent, interview_state (машина состояний), recording, results, manifest
  media/       интерфейс MediaServer + LiveKitMediaServer + FakeMediaServer (для тестов)
  storage/     интерфейс StorageBackend, LocalStorage и S3Storage (RustFS в Compose)
  routers/     тонкие FastAPI-роутеры, без логики
  workers/     фоновые задачи: сверка состояний (reconciler)
migrations/    Alembic
tests/
```
Одна транзакция на запрос (зависимость `get_session`). Изменения состояния интервью — под `SELECT … FOR UPDATE` строки
интервью: события получают последовательные `seq`, гонки между вебхуком, сверкой и клиентом исключены.

## 3. Жизненный цикл интервью и паузы

```mermaid
stateDiagram-v2
  [*] --> planned: создано
  planned --> waiting: ведущий открыл комнату
  waiting --> running: «Начать»<br/>(все обязательные источники live)
  running --> paused: обязательный источник потерян<br/>(событие source_lost + причина)
  paused --> running: все источники live снова<br/>(событие interview_resumed)
  waiting --> finished: «Завершить» (админ/ведущий)
  running --> finished: «Завершить»
  paused --> finished: «Завершить»
  finished --> [*]
  note right of paused
    запись идёт (BR-14)
    обе стороны видят паузу и причину
    интервал паузы — в manifest.json
  end note
```
«Идёт» = `waiting`, `running`, `paused`. `archived_at` — отдельный флаг, не статус.
Поведение сервера:
- `waiting`: респондент проходит проверку; сервер считает `interview_sources.state`; запись не ведётся.
- `waiting → running` разрешён только при всех источниках `live`; при переходе запускаются egress на уже опубликованные дорожки.
- `running → paused`: сервер увидел потерю обязательного источника (вебхук, сверка или сообщение клиента, подтверждённое
  данными медиасервера). Событие + причина. Для респондента на экране: «Пауза: включите экран».
- `paused → running`: все обязательные источники снова live; возобновление автоматическое.
- Любая смена пишется в `interview_events`; клиенты получают её опросом.

## 4. Последовательность: запись

```mermaid
sequenceDiagram
  autonumber
  participant R as Респондент (браузер)
  participant LK as LiveKit
  participant API as API
  participant EG as Egress
  participant FS as Хранилище
  participant I as Интервьюер
  R->>API: ссылка + согласие
  API-->>R: токен LiveKit (публикация)
  R->>LK: публикует камеру, микрофон, экран
  LK->>API: вебхук track_published
  API->>API: source live (waiting — запись не ведётся)
  I->>API: «Начать»
  API->>API: waiting→running, started_at=now (UTC)
  loop для каждой опубликованной обязательной дорожки
    API->>LK: StartTrackEgress(track_id, файл)
    LK->>EG: задание
    EG->>FS: пишет файл (видео как есть, звук в Opus)
    LK->>API: вебхук egress_started (started_at)
  end
  Note over R,LK: респондент остановил показ экрана
  LK->>API: вебхук track_unpublished (screen)
  API->>API: running→paused, source_lost(screen)
  API->>LK: StopEgress (сегмент закрыт)
  R->>LK: снова публикует экран
  LK->>API: track_published
  API->>API: paused→running, новый сегмент: StartTrackEgress
  I->>API: «Завершить»
  API->>LK: StopEgress для всех
  LK->>API: egress_ended (длительность, размер)
  API->>API: finished; manifest и marks.csv — по запросу
```

## 4а. Как соединяются участники
Все медиапотоки идут через LiveKit (SFU): у каждого участника одно соединение с сервером, сервер раздаёт потоки другим участникам и
записывающему Egress. Прямого соединения «респондент ↔ интервьюер» нет: респондент отправляет каждый поток один раз, интервьюер получает копию
от сервера, а Egress берёт дорожку там же. Схема «треугольник» (респондент ↔ интервьюер напрямую, оба ↔ сервер) потребовала бы второй
отправки потока респондентом и не даёт того, что даёт запись на устройстве, поэтому не используется. Если прямой путь до сервера закрыт
(NAT, фаервол), клиент и LiveKit переключаются на UDP-ретрансляцию или TCP на порту 7881 (`DEPLOY.md`).

## 5. Место под анализ
Блок анализа (нейросети, конвейеры определения состояния человека) читает файлы дорожек, `manifest.json` и `marks.csv`,
пишет только в свою папку `analysis/` и в процесс интервью не вмешивается. Контракт — `manifest.json`
(JSON Schema `manifest.schema.json`, версия в поле `schema_version`), описание и пример чтения — `DATA_EXPORT.md`. Формат результатов анализа
(сигналы моделей, оценка, эпизоды, сводки) и эталонная сборка оценки — `ANALYSIS_FORMAT.md`; API ставит задание по кнопке, отдельный `analysis-worker` запускает экспериментальный набросок обработки. Это не готовый пайплайн анализа эмоций; проверяются очереди, прогресс, хранение и выдача результатов.


## Экспериментальный обработчик и S3

RustFS в Compose хранит дорожки, временные чанки и результаты. Egress выгружает серверные дорожки в S3;
API публикует собранные и подготовленные клиентские дорожки. Исходники не зависят от общего каталога
API и обработчика, но обоим нужны временные диски для сборки, экспорта и файловых инструментов.

`analysis-worker` запускается отдельно от API и берёт ручные задания из PostgreSQL (`analysis_runs`,
`FOR UPDATE SKIP LOCKED`). Heartbeat поддерживается во время загрузки и публикации, а ключи результатов
разделены по попыткам. У прототипа общая БД и пока общий код с API; для будущего независимого пайплайна
потребуется отдельный контракт готовности версии записей и результатов. Контейнеризация сама его не создаёт.
