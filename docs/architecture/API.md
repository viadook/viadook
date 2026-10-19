# API

Источник правды контракта — OpenAPI: `http://localhost:8000/openapi.json` (интерактивно `/docs`), копия схемы для генерации
клиента — `apps/api/openapi.json`. Ниже — карта эндпоинтов. Префикс `/api/v1`, формат JSON, время ISO-8601 UTC.
Ошибки — `application/problem+json` с полем `code` (ADR 0013). Изменяющие запросы исследователя требуют `X-CSRF-Token`.

## Аутентификация исследователя
| Метод и путь | Назначение |
|---|---|
| `POST /auth/login` | вход (почта, пароль) → cookie `ux_session`, ответ как `/auth/me` |
| `POST /auth/logout` | выход, сессия отзывается |
| `GET /auth/me` | пользователь, пространство, роль, `csrf_token` |
| `GET /auth/invites/{token}` | проверка приглашения (имя пространства, роль) |
| `POST /auth/accept-invite` | создать аккаунт по приглашению и войти |

## Пространство (admin)
`GET /workspace/members` · `PATCH /workspace/members/{user_id}` (роль) · `DELETE /workspace/members/{user_id}` (убрать) ·
`GET/POST /workspace/invites` · `DELETE /workspace/invites/{id}` (отозвать). Токен приглашения показывается один раз.

## Клиенты, проекты, интервью
| Ресурс | Эндпоинты |
|---|---|
| Клиенты | `GET/POST /clients`, `GET/PATCH /clients/{id}`, `POST /clients/{id}/archive` и `/unarchive` (admin) |
| Проекты | `GET/POST /projects`, `GET/PATCH /projects/{id}` (шаблон сценария в `script_template`), `archive`/`unarchive` |
| Интервью | `GET/POST /interviews`, `GET/PATCH /interviews/{id}` (PATCH — только `planned`), `archive`/`unarchive` |
| Профили | `GET /device-profiles` (каталог, ADR 0007) |
| Ссылка респондента | `POST /interviews/{id}/respondent-link` (выпуск/перевыпуск), `DELETE …` (отзыв) |

Списки: `?status=`, `?client_id=`, `?project_id=`, `?include_archived=`, курсорная пагинация.

## Комната интервьюера (ведущий)
| Эндпоинт | Назначение |
|---|---|
| `POST /interviews/{id}/open` | открыть комнату: `planned → waiting`, пользователь становится ведущим |
| `POST /interviews/{id}/room-token` | токен LiveKit интервьюера + URL сервера |
| `POST /interviews/{id}/start` | `waiting → running` (только когда все источники live, иначе 409 `source_missing`) |
| `POST /interviews/{id}/finish` | завершить, остановить запись |
| `GET /interviews/{id}/state?after=<seq>` | статус, ведущий, источники (state, reason), пауза, события после `seq` |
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

## Результаты
| Эндпоинт | Назначение |
|---|---|
| `GET /interviews/{id}/results` | список файлов (устройство, источник, сегмент, длительность, размер), число файлов, метки, паузы |
| `GET /interviews/{id}/files/{file_id}` | файл, `Range`/`206` |
| `GET /interviews/{id}/manifest.json` | манифест (RECORDING_AND_SYNC.md §5) |
| `GET /interviews/{id}/marks.csv` | метки в CSV |
| `GET /interviews/{id}/archive.zip` (P1) | всё одним архивом |

## Служебное
`GET /health` · `POST /webhooks/livekit` (подпись JWT от LiveKit, без cookie).

## Коды ошибок (основные)
`unauthorized` 401 · `forbidden` 403 · `not_found` 404 · `validation_error` 422 · `too_many_attempts` 429 ·
`invalid_credentials` 401 · `invite_invalid` 404 · `source_missing` 409 · `invalid_state` 409 · `interview_in_progress` 409 ·
`not_lead` 403 · `link_expired` 410 · `consent_required` 422 · `profile_unavailable` 422 · `unsupported_device` 422.
