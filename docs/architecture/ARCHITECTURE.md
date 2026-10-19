# Архитектура

Версия после отзыва преподавателя 2026-10-19. Исходные схемы — `docs/history/2026-10-13/png/*.png` (до отзыва);
изменения относительно них — в разделе «Что изменилось».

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
    FS[("Хранилище файлов<br/>StorageBackend: диск / S3")]
  end
  subgraph Media["Медиа (LiveKit)"]
    LK["LiveKit server (SFU)"]
    EG["LiveKit Egress<br/>track egress"]
    VK[("Valkey")]
  end
  AN["Блок анализа (позже, Python)"]:::later

  RW -- "HTTPS: сессия-cookie" --> API
  PW -- "HTTPS: токен ссылки" --> API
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
3. **Состояние**: API — единственный источник правды (ADR 0008). Входы: вебхуки LiveKit (мгновенно), сверка `ListParticipants`
   раз в 2 секунды для живых интервью (ловит mute — вебхука на него нет), сообщения клиентов о причине. Клиенты узнают
   состояние опросом `GET /interviews/{id}/state?after=<seq>` (ADR 0014).
4. **Запись**: API при публикации обязательной дорожки в статусах `running`/`paused` запускает track egress; файл
   пишется в хранилище; вебхук `egress_ended` фиксирует длительность и размер (RECORDING_AND_SYNC.md).
5. **Результаты**: API отдаёт файлы с HTTP Range, `manifest.json` и `marks.csv` формирует из базы.

## 2. Модули API (apps/api)

```
app/
  core/        конфиг, БД, сессии, ошибки (problem+json), время (UTC), безопасность
  models/      SQLAlchemy 2 (async)
  schemas/     Pydantic v2 (контракт OpenAPI)
  services/    бизнес-логика и права (единственное место проверок): workspaces, clients, projects, interviews,
               marks, respondent, interview_state (машина состояний), recording, results, manifest
  media/       интерфейс MediaServer + LiveKitMediaServer + FakeMediaServer (для тестов)
  storage/     интерфейс StorageBackend + LocalStorage (+ S3 позже)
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

## 5. Что изменилось после отзыва

| Было (13.10) | Стало |
|---|---|
| Участник сам выбирает, что включить | Профиль устройств задаёт интервьюер; пошаговая проверка; не пускает без обязательного |
| — | Пауза при потере обязательного источника, видна обеим сторонам, пишется на таймлайн |
| Интервью без иерархии | Пространство → клиенты → проекты → интервью, статусы, «идёт» = открыта сессия |
| Результат — файлы в хранилище | Страница результатов: список файлов, синхронный просмотр, скачивание, `manifest.json`, `marks.csv` |
| Запись = качество потока | Лицо респондента без simulcast, высокий битрейт; параллельная локальная запись — P2 (ADR 0010) |
| Аккаунт только у интервьюера | Аккаунты исследователей + пространство, роли admin/researcher, приглашение ссылкой |

Правки `.drawio` не вносились: схемы 4 и 5 (экраны) и 1 (архитектура) нужно перерисовать под профили устройств, паузу и
иерархию клиент → проект → интервью (отмечено в отчёте). Актуальные схемы — Mermaid выше.

## 6. Место под анализ эмоций
Блок анализа читает `manifest.json`, файлы и `marks.csv` (пишет только в свои таблицы/хранилище), в процесс интервью
не вмешивается. Контракт — `manifest.json` (RECORDING_AND_SYNC.md), версионируется полем `schema_version`.
