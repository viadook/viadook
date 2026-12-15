# API

Источник правды контракта — OpenAPI: `http://localhost:8000/openapi.json` (интерактивно `/docs`), копия схемы для генерации
клиента — `apps/api/openapi.json`. Ниже — карта эндпоинтов. Префикс `/api/v1`, формат JSON, время ISO-8601 UTC.
Ошибки — `application/problem+json` с полем `code`. Изменяющие запросы интервьюера требуют `X-CSRF-Token`.

## Аутентификация интервьюера
| Метод и путь | Назначение |
|---|---|
| `POST /auth/login` | вход (почта, пароль) → cookie `ux_session`, ответ как `/auth/me` |
| `POST /auth/logout` | выход, сессия отзывается |
| `GET /auth/me` | пользователь, пространство, роль, `csrf_token` |
| `GET /auth/invites/{token}` | проверка приглашения (имя пространства, роль) |
| `POST /auth/accept-invite` | создать аккаунт по приглашению и войти |
| `POST /auth/change-password` | смена своего пароля `{current_password, new_password ≥ 10}` → 204; 409 `wrong_password` / `same_password`; до смены временного пароля — единственное, что работает, кроме `/auth/me` и `/auth/logout` |

## Пространство (admin)
`GET /workspace/members` (с клиентами человека) · `POST /workspace/members` (`{email, display_name, role, client_ids}` → 201, в ответе `temporary_password`, виден один раз; 409 `email_taken`, 404 `client_not_found`) · `POST /workspace/members/{user_id}/reset-password` (новый временный пароль, сессии человека завершаются; себе нельзя — 409 `cannot_reset_self`) · `PATCH /workspace/members/{user_id}` (`{role}`; последнего админа понизить нельзя — 409 `last_admin`) ·
`DELETE /workspace/members/{user_id}` (мягко, сессии участника в пространстве отзываются; себя убрать нельзя — 409
`cannot_remove_self`) · `GET/POST /workspace/invites` (POST `{role}` → `token` и `url` `{web_base_url}/invite/{token}`,
показываются только в этом ответе; в списке статус `pending|accepted|expired`, отозванные не выдаются) ·
`DELETE /workspace/invites/{id}` (отозвать; принятое — 409 `invalid_state`).

## Клиенты, проекты, интервью
| Ресурс | Эндпоинты |
|---|---|
| Клиенты | `GET /clients`, `POST /clients` (admin), `GET/PATCH /clients/{id}`, `POST /clients/{id}/archive` и `/unarchive` (admin); интервьюер видит только клиентов своей команды |
| Команда клиента (admin) | `GET/PUT /clients/{id}/members` (`PUT {user_ids}` заменяет состав; только интервьюеры пространства) |
| Проекты | `GET/POST /projects`, `GET/PATCH /projects/{id}` (шаблон сценария в `script_template`), `archive`/`unarchive` |
| Интервью | `GET/POST /interviews`, `GET/PATCH /interviews/{id}` (PATCH — только `planned`), `archive`/`unarchive` |
| Профили | `GET /device-profiles` (каталог) |
| Ссылка респондента | `POST /interviews/{id}/respondent-link` (выпуск/перевыпуск), `DELETE …` (отзыв) |

Списки (клиенты, проекты, интервью) возвращают `{items, next_cursor}`: `?limit=` (1…200, по умолчанию 50), `?cursor=`
(порядок: новые первыми), `?include_archived=` (по умолчанию нет: архивные записи и записи архивных родителей скрыты, но
читаются по id). Фильтры: проекты — `client_id`; интервью — `project_id`, `client_id`, `status`.

Правила (подробнее в BUSINESS_RULES.md):
- Название клиента уникально среди неархивных в пространстве, проекта — в клиенте, без учёта регистра: 409 `name_taken`.
- Правка архивной записи, проект в архивном клиенте, интервью в архивном проекте, ссылка для архивного/завершённого
  интервью, возврат из архива под архивным родителем — 409 `invalid_state`.
- Архив клиента, проекта или интервью с идущим интервью (`waiting|running|paused`) — 409 `interview_in_progress`.
- `POST /interviews` `{project_id, title, device_profile_key}`: недоступный/неизвестный профиль — 422 `profile_unavailable`;
  ответ — детали интервью (снимок `required_sources`, этапы деревом `stages`, `respondent_link` без токена или `null`).
  Копия сценария берётся из `projects.script_template` (`[{title, children: [{title}]}]`, до 50 этапов и 50 подэтапов).
- `PATCH /interviews/{id}` `{title?, stages?}` — только `planned` (`stages` целиком заменяют копию), иначе 409 `invalid_state`.
- `POST /interviews/{id}/respondent-link` → `{token, url, expires_at}` (`url` = `{web_base_url}/r/{token}`); повторный
  вызов отзывает прежнюю ссылку. `DELETE` отзывает.
- `GET /device-profiles` → `[{key, title, available, devices: [{device, sources}]}]`.
- `GET /interviews/summary` → `{active, planned, finished}` — счётчики для вкладок списка (`active` = `waiting|running|paused`);
  без архивных записей и записей архивных родителей, интервьюеру — только по клиентам своей команды.

## Комната интервьюера (ведущий)
| Эндпоинт | Назначение |
|---|---|
| `POST /interviews/{id}/open` | открыть комнату: `planned → waiting`, пользователь становится ведущим |
| `POST /interviews/{id}/room-token` | токен LiveKit интервьюера + URL сервера; `?observe=true` — токен наблюдателя другого интервьюера (только просмотр, скрытый участник; P1) |
| `POST /interviews/{id}/start` | `waiting → running` (только когда все источники live, иначе 409 `source_missing`) |
| `POST /interviews/{id}/finish` | завершить, остановить запись |
| `GET /interviews/{id}/state?after=<seq>` | статус, ведущий, источники (state, reason), пауза, события после `seq` |
| `POST /interviews/{id}/media-state` | записать LiveKit Mute/Unmute микрофона участника в `interview_events`; не меняет состояние обязательных источников |
| `GET/POST /interviews/{id}/marks` | метки (`kind`: `point` · `interval`; `stage_id?`, `label?`, `comment?`) |
| `POST /marks/{id}/end`, `PATCH /marks/{id}` | закрыть интервал; изменить комментарий/название |

## Респондент (без аккаунта; префикс `/respondent`)
| Эндпоинт | Назначение |
|---|---|
| `GET /respondent/links/{token}` | название интервью, статус, профиль (какие шаги), текст согласия |
| `POST /respondent/links/{token}/sessions` | согласие + устройство → токен сессии респондента (Bearer) |
| `POST /respondent/room-token` | токен LiveKit респондента (если интервью ещё не завершено) |
| `GET /respondent/state?after=` | урезанное состояние: статус, какие источники live, причина паузы |
| `POST /respondent/source-reports` | сообщение клиента о причине (`user_stopped`, `device_error`…) — подсказка, решает сервер |

## Запись на устройстве (подробно — LOCAL_RECORDING.md)
Респондент — с префиксом `/respondent` (Bearer-токен сессии); интервьюер — те же маршруты под `/interviews/{id}` (cookie и CSRF).
| Эндпоинт | Назначение |
|---|---|
| `POST /respondent/recordings` | создать запись источника: формат, время старта по серверным часам, сдвиг часов и его точность |
| `PUT /respondent/recordings/{id}/chunks/{index}` | принять кусок (байты, `X-Content-SHA256`); повтор безопасен |
| `POST /respondent/recordings/{id}/complete` | закрыть запись: число кусков, размер, длительность; склейка и ремукс |
| `GET /respondent/recordings` | свои записи: статус, принятые отрезки номеров |
| `POST·PUT·POST·GET /interviews/{id}/recordings…` | то же для интервьюера (камера и микрофон) |

## Результаты
| Эндпоинт | Назначение |
|---|---|
| `GET /interviews/{id}/results` | список файлов (устройство, источник, происхождение, основной ли, способ совмещения и ошибка, сегмент, длительность, размер), число файлов, метки, паузы |
| `GET /interviews/{id}/files/{file_id}` | файл, `Range`/`206` |
| `GET /interviews/{id}/manifest.json` | манифест (DATA_EXPORT.md, RECORDING_AND_SYNC.md §4) |
| `GET /interviews/{id}/marks.csv` | метки в CSV |
| `GET /interviews/{id}/archive.zip` (P1) | все файлы дорожек, `manifest.json` и `marks.csv` одним архивом (без сжатия) |

## Анализ записей
Запускается только кнопкой после завершения интервью. API фиксирует вход и доставляет его отдельному
сервису обработки по HTTP; очередь и события принадлежат обработчику. Текущий набор модулей экспериментальный,
качество оценки эмоций не подтверждено. Контракт — [PROCESSING.md](PROCESSING.md), формат — ANALYSIS_FORMAT.md §7.

| Эндпоинт | Назначение |
|---|---|
| `GET /interviews/{id}/analysis` | состояние: что умеет сервер (`capabilities`: ffmpeg, расшифровка, лицо), можно ли запустить (`can_start`, `cannot_start_reason`), последний запуск (статус, фаза, доля), запуск, чей отчёт показывается (`report_run_id`) |
| `POST /interviews/{id}/analysis` | поставить в очередь `{confirm_consent, transcript, face}` → 202. 422 `consent_required` (без отметки, что респондент согласен на анализ); 409 `interview_not_finished`, `no_tracks`, `analysis_in_progress` |
| `GET /interviews/{id}/analysis/events` | cookie-авторизованный SSE: `event: changed` предлагает перечитать статус; начальное событие при подключении восстанавливает состояние, периодического опроса нет |
| `GET /interviews/{id}/analysis/report` | `report.json`: индекс затруднений по этапам, моменты, ход разговора, ряды для графика; 404 `analysis_not_found` |
| `GET /interviews/{id}/analysis/signals/voice` | секундные окна `speech.active` для обеих аудиодорожек; пустой список, если сигналов нет |
| `GET /interviews/{id}/analysis/transcript` | расшифровка с подсветкой; 404 `transcript_not_found` |
| `POST /interviews/{id}/analysis/{run_id}/archive` | убрать запуск из показа и архива (только администратор) |

Видеть, получать события и запускать может тот, кто видит интервью. Проверка доступа выполняется до открытия
SSE, соединение не удерживает транзакцию запроса. Файлы анализа попадают в `manifest.json` (раздел `analysis`) и в `archive.zip`.

## Служебное
`GET /health` · `GET /clock` (серверное время в мс для оценки сдвига часов устройства, без авторизации) · `POST /webhooks/livekit` (подпись JWT от LiveKit, без cookie).

## Коды ошибок (основные)
`unauthorized` 401 · `forbidden` 403 · `not_found` 404 · `validation_error` 422 · `too_many_attempts` 429 ·
`invalid_credentials` 401 · `invite_invalid` 404 · `source_missing` 409 · `invalid_state` 409 · `interview_in_progress` 409 ·
`name_taken` 409 · `last_admin` 409 · `cannot_remove_self` 409 · `invalid_cursor` 422 ·
`not_lead` 403 · `link_expired` 410 · `consent_required` 422 · `profile_unavailable` 422 · `unsupported_device` 422.
Запись на устройстве: `local_recording_disabled` 409 · `source_not_allowed` 422 · `unsupported_format` 422 · `clock_invalid` 422 ·
`interview_not_started` 409 · `upload_window_closed` 410 · `chunk_index_invalid` 422 · `chunk_size_invalid` 422 · `checksum_mismatch` 422 ·
`chunk_conflict` 409 · `recording_closed` 409 · `recording_too_large` 422 · `chunks_missing` 409 · `chunk_count_mismatch` 409.
Доступ: `password_change_required` 403 (сначала сменить пароль) · `csrf_origin` 403 (чужой `Origin`) · `csrf_invalid` 403
(нет или неверный CSRF-токен) · `webhook_signature` 401 (неверная подпись `POST /webhooks/livekit`).
Респондент: `link_invalid` 404 · `interview_finished` 410 · `room_not_open` 409 (ведущий ещё не открыл комнату) ·
`session_superseded` 401 (сессию заменила более новая).
Метки: `stage_already_open` 409 · `stage_not_found` 404 · `stage_required` 409 (интервалу нужен этап) ·
`label_required` 409 (свободной метке нужна подпись).
Прочее: `user_not_found` 404 (`PUT /clients/{id}/members`: не интервьюер пространства) · `file_not_found` 404
(`GET /interviews/{id}/files/{file_id}`).


### Недоступность объектного хранилища

Файловые операции могут вернуть 503 `storage_unavailable` в `application/problem+json`. Доступ проверяется
до обращения к объектам. В режиме S3 выдача отдельной дорожки после проверки прав возвращает 307 на временную
подписанную ссылку; перемотку Range обслуживает S3. Ссылка действует до своего срока независимо от последующих
изменений сессии, по умолчанию один час. API чтения результатов и постановки задания анализа сохраняется.
