# Модель данных

PostgreSQL. Идентификаторы — UUID. Все времена — `timestamptz` в UTC (серверные часы). Таблицы, принадлежащие
пространству, содержат `workspace_id` (защита в глубину). Жёсткого удаления нет: `archived_at` / `revoked_at`.
Изменил схему → миграция Alembic + модель + этот файл.

```mermaid
erDiagram
  workspaces ||--o{ memberships : has
  users ||--o{ memberships : in
  workspaces ||--o{ workspace_invites : issues
  users ||--o{ auth_sessions : owns
  workspaces ||--o{ clients : owns
  clients ||--o{ projects : has
  projects ||--o{ interviews : has
  interviews ||--o{ interview_stages : "script copy"
  interviews ||--o{ respondent_links : "invite"
  interviews ||--o{ respondent_sessions : "devices"
  interviews ||--o{ interview_sources : "required sources"
  interviews ||--o{ interview_events : "timeline"
  interviews ||--o{ marks : "marks"
  interviews ||--o{ recording_segments : "files"
  interview_stages ||--o{ marks : "optional"
```

## Таблицы

| Таблица | Назначение | Ключевые поля |
|---|---|---|
| `workspaces` | пространство (арендатор) | name, archived_at |
| `users` | интервьюеры и администраторы | email (уникален, нижний регистр), password_hash (argon2id), display_name, must_change_password (временный пароль), disabled_at |
| `memberships` | роль пользователя в пространстве | workspace_id, user_id, role (`admin`/`researcher`), removed_at |
| `workspace_invites` | ссылка-приглашение коллеги | token_hash, role, expires_at, revoked_at, accepted_at/by, created_by |
| `auth_sessions` | серверные сессии | token_hash, user_id, workspace_id, csrf_token, expires_at, revoked_at, user_agent |
| `login_attempts` | лимит попыток входа | email, ip, at, success |
| `clients` | клиент (организация-заказчик) | name, description, created_by, archived_at |
| `client_members` | команда клиента: какие интервьюеры его видят  | workspace_id, client_id, user_id; уникальна пара (client_id, user_id) |
| `projects` | проект клиента | client_id, name, description, `script_template` (jsonb: этапы и подэтапы), created_by, archived_at |
| `interviews` | интервью | project_id, title, **status**, device_profile_key, `required_sources` (jsonb, снимок профиля), lead_user_id, livekit_room, opened_at, started_at, ended_at, event_seq, created_by, archived_at |
| `interview_stages` | копия сценария интервью | interview_id, parent_id, position, title |
| `respondent_links` | ссылка респондента | interview_id, token_hash, expires_at, revoked_at, created_by |
| `respondent_sessions` | устройство респондента | link_id, device_key (`computer`/`phone`), consent_at, consent_version, token_hash, superseded_at, user_agent, last_seen_at |
| `interview_sources` | обязательные источники и их состояние | device_key, source (`camera`/`microphone`/`screen`), state (`absent`/`live`/`lost`), reason, track_sid (текущая дорожка), missing_checks (сколько сверок подряд источник не виден — гашение дребезга), updated_at |
| `interview_events` | таймлайн событий (источник правды о ходе) | seq (1,2,3… в рамках интервью), at, type, actor, payload (jsonb) |
| `marks` | метки интервьюера | kind (`interval`/`point`), stage_id?, label?, comment?, started_at, ended_at?, created_by |
| `recording_segments` | файлы дорожек | role (`respondent`/`interviewer`), device_key, source, kind, segment_no, origin (`server_egress`/`client_local`), track_sid, egress_id, storage_key, mime_type, codec, status (`recording`/`completed`/`failed`), started_at, ended_at, duration_ms, size_bytes, error |
| `local_recordings` | запись на устройстве участника: приём кусков и результат совмещения (`LOCAL_RECORDING.md`) | segment_id (уникален; сегмент `client_local`), respondent_session_id? / user_id? (кто пишет), status (`uploading`/`ready`/`incomplete`/`failed`), mime_type, has_sync_audio, client_started_ms, clock_offset_ms, clock_rtt_ms, chunk_count?, received_chunks, received_bytes, sha256?, sync_method (`client_clock`/`audio_xcorr`), sync_offset_ms, sync_drift_ppm, sync_error_ms, sync_confidence, sync_details (jsonb), sync_attempts, sync_checked_at, completed_at, chunks_cleaned_at (временные объекты чанков очищены после фиксации готовой записи) |
| `local_recording_chunks` | квитанции принятых кусков (сохраняются для идемпотентной докачки; сами временные объекты удаляются фоново) | recording_id, idx (вместе — ключ), size_bytes, sha256 |
| `analysis_runs` | запуск анализа записей (ANALYSIS_FORMAT.md §7); результаты — файлы `interviews/<id>/analysis/<запуск>/` | interview_id, status (`queued`/`running`/`done`/`failed`), phase, progress, options (jsonb: язык, расшифровка, лицо), requested_by, consent_confirmed_at (исследователь подтвердил согласие респондента), attempts, error_code, error_detail, modules (jsonb), files (jsonb: name, key, size_bytes), pipeline_version, processor_event_id (последнее применённое событие), created_at, started_at, heartbeat_at (устаревшее поле прежнего воркера), finished_at, archived_at |

| `processing_submissions` | outbox надёжной доставки снимка обработчику | run_id (PK/FK analysis_runs), bundle (JSON снимок), request (JSON JobRequest), attempts (попытки HTTP), retry_at, submitted_at, last_error |
| `processing_cursors` | позиция проекции сохранённого журнала событий обработчика | name (PK, `events`), event_id; обновляется в одной транзакции с analysis_runs |

### Отдельная база processing

Эти таблицы принадлежат компоненту `apps/processing` и его роли PostgreSQL, не базе интервью:

| Таблица | Поля и назначение |
|---|---|
| `processing_jobs` | job_id (PK), queue_order (identity), request/snapshot (jsonb), status, attempts, attempt_id, lease_until, created_at; очередь FIFO и защита действующей попытки |
| `processing_events` | id (bigserial), job_id (FK), snapshot (jsonb), created_at; сохранённые события SSE в порядке коммита |

Версия первоначальной схемы — `apps/processing/src/viadook_processing/bootstrap.sql`.
API не читает эти таблицы; обработчик не читает таблицы интервью. Обмен — [PROCESSING.md](PROCESSING.md).

### Статусы интервью (`interviews.status`)
`planned` · `waiting` · `running` · `paused` · `finished`. «Идёт» = `waiting|running|paused` (BR-10).

### Типы событий (`interview_events.type`)
`interview_opened`, `interview_started`, `interview_finished`, `respondent_joined`, `respondent_left`,
`respondent_dropped` (обрыв), `interviewer_joined`, `interviewer_left`, `source_live`, `source_lost`
(payload: device, source, reason), `interview_paused`, `interview_resumed`, `recording_started`,
`recording_stopped`, `sync_beep` (зарезервирован, не используется), `mark_created`, `mark_updated`.
Каждое событие: `seq` растёт на 1 под блокировкой строки интервью, поэтому клиент запрашивает «всё после seq N» и
не теряет события.

### Причины потери источника (`reason`)
`user_stopped` (респондент остановил показ/камеру), `muted`, `device_error`, `disconnected` (обрыв), `left`,
`permission_revoked`. Причины от клиента — подсказка, решающее слово у сервера (данные медиасервера).

### Профиль устройств (`required_sources`)
Каталог профилей — в коде (`device_profiles`), интервью хранит снимок на момент создания (смена каталога прошлое не ломает):
```json
{"profile": "computer", "devices": [{"device": "computer", "sources": ["camera", "microphone", "screen"]}]}
```

## Индексы и ограничения
Уникальны: `users.email`, `*_token_hash`, `(interview_id, seq)` в событиях, `(interview_id, device_key, source)` в источниках,
`(interview_id, device_key, role, source, origin, segment_no)` в сегментах (серверные и с устройства нумеруются отдельно). Составной ключ интервью `(workspace_id, id)` используется
во внешних ключах дочерних таблиц, чтобы строка не могла указать на интервью другого пространства.
