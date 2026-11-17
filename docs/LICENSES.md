# Лицензии прямых зависимостей

Проверено 2026-10-20 по метаданным пакетов (PyPI / npm) и файлам LICENSE репозиториев (GitHub API). Правило проекта:
разрешены MIT, Apache-2.0, BSD, ISC, PostgreSQL License, Unlicense/CC0; MPL-2.0 допустима; LGPL — только как внешняя
библиотека (отдельный процесс). Запрещены GPL, SSPL, BSL, Commons Clause и платные облака как обязательная зависимость.
AGPL запрещена для зависимостей платформы; согласованное исключение — неизменённый MinIO Community как отдельный S3-сервис.
Транзитивные зависимости проверяются выборочно (`pnpm licenses list --prod`, `uv pip` метаданные); при добавлении
прямой зависимости строка добавляется сюда (AGENTS.md, правило 13).

## Бэкенд (`apps/api`, Python)
| Пакет | Версия | Лицензия | Назначение |
|---|---|---|---|
| fastapi | 0.149.0 | MIT | веб-фреймворк, OpenAPI |
| uvicorn | 0.54.0 | BSD-3-Clause | ASGI-сервер |
| sqlalchemy | 2.1.5 | MIT | ORM (async) |
| asyncpg | 0.32.0 | Apache-2.0 | драйвер PostgreSQL |
| alembic | 1.20.0 | MIT | миграции |
| pydantic | 2.14.1 | MIT | схемы и валидация |
| pydantic-settings | 2.16.0 | MIT | настройки из окружения |
| email-validator | 2.3.0 | Unlicense (общественное достояние) | проверка почты |
| argon2-cffi | 25.1.0 | MIT | хеширование паролей (argon2id) |
| livekit-api | 1.2.2 | Apache-2.0 | токены, комнаты, egress, вебхуки |
| boto3 | 1.44.4 | Apache-2.0 | клиент S3 (RustFS и совместимые хранилища) |
| numpy | 2.5.4 | BSD-3-Clause | совмещение записей по звуку (БПФ, корреляция) |
| *группа `analysis` (необязательная, анализ записей):* mediapipe 1.1.1 (Apache-2.0), faster-whisper 1.2.1 (MIT), ctranslate2 4.8.3 (MIT), onnxruntime 1.31.0 (MIT), tokenizers 0.23.3 (Apache-2.0), huggingface-hub 2.2.0 (Apache-2.0), protobuf 7.36.2 (BSD-3-Clause), matplotlib 3.11.2 (PSF-подобная Matplotlib License), absl-py, attrs, flatbuffers, sounddevice, pyyaml, tqdm, filelock, fsspec, packaging — разрешительные лицензии (BSD/MIT/Apache-2.0/MPL-2.0 у tqdm, см. замечания) | | | |
| *dev:* pytest 9.1.1 (MIT), pytest-asyncio 1.4.0 (Apache-2.0), httpx 0.28.1 (BSD-3-Clause), ruff 0.17.1 (MIT), basedpyright 1.40.2 (MIT), livekit 1.1.21 (Apache-2.0, rtc-SDK для скрипта проверки) | | | |

## Фронтенд (`apps/web`, TypeScript)
| Пакет | Лицензия |
|---|---|
| next, react, react-dom, next-intl, radix-ui, react-hook-form, zod, @hookform/resolvers, @tanstack/react-query, sonner, clsx, tailwind-merge, tailwindcss, @tailwindcss/postcss, tw-animate-css | MIT |
| lucide-react | ISC |
| class-variance-authority, typescript, @playwright/test | Apache-2.0 |
| @biomejs/biome | MIT OR Apache-2.0 |
| vitest, @vitejs/plugin-react, jsdom, @hey-api/openapi-ts, @testing-library/{react,dom,jest-dom,user-event}, @types/* | MIT |
| livekit-client, @livekit/components-react | Apache-2.0 |
| js-yaml 4.3.2 (транзитивный YAML-парсер генератора API, закреплён для исправления уязвимостей) | MIT |
| shadcn (CLI; код компонентов копируется в репозиторий) | MIT |

## Инфраструктура (отдельные процессы / контейнеры)
| Компонент | Версия | Лицензия |
|---|---|---|
| LiveKit server | v1.13.10 | Apache-2.0 |
| LiveKit Egress | v1.15.0 | Apache-2.0 (в образе GStreamer — LGPL, отдельный контейнер, нашего кода не линкуем) |
| FFmpeg (внешняя программа) | 8.1.3 | LGPL-2.1-or-later; сборка без GPL/nonfree и внешних библиотек |
| Valkey | 9.0.6 | BSD-3-Clause |
| PostgreSQL | 18.6 | PostgreSQL License |
| RustFS | 1.0.4 | Apache-2.0 |
| MinIO Community (допустимый отдельный неизменённый сервис, сейчас не используется) | — | AGPL-3.0; исключение по правилу 13 AGENTS.md |
| *не используем:* Redis ≥ 7.4 (RSALv2/SSPLv1, Redis 8 — ещё и AGPLv3), Janus (GPLv3), Garage (AGPLv3), Dragonfly (BSL) | | |

## Документация и инструменты презентации
Marp CLI (`@marp-team/marp-cli`) — MIT, запускается через `npx`, в зависимости проекта не входит.

## Замечания
- `email-validator` под Unlicense — это отказ от авторских прав, ограничений на коммерческое использование нет.
- Egress-образ использует GStreamer (LGPL) и Chromium; мы запускаем образ как есть, модификаций не вносим.
- **FFmpeg обязателен в контейнере.** API и экспериментальный обработчик используют сборку 8.1.3 из официальных исходников
  с проверкой SHA-256, `--disable-gpl --disable-nonfree --disable-autodetect`. FFmpeg вызывается отдельным процессом;
  зависимости Debian со включёнными GPL-кодеками не устанавливаются. Лицензия и архив исходников сохраняются в образе
  в `/opt/ffmpeg/share/`. `ffmpeg`, `ffprobe` и лицензия проверяются при сборке. Программа готовит WebM к перемотке,
  определяет длительность, читает звук и кадры для синхронизации и экспериментальной обработки.
- Запись на устройстве в браузере использует встроенные `MediaRecorder` и IndexedDB: новых npm-зависимостей нет.
- **Экспериментальный прототип анализа (`analysis`)** — набор доступных модулей для проверки интеграции; не готовый пайплайн и не подтверждённый способ оценки состояния. Необязательная группа зависимостей (`uv sync --extra analysis`), в образ `processing` ставится при `INSTALL_ANALYSIS=true`.
  Лицензии проверены по метаданным пакетов 2026-10-21; транзитивные пакеты (`uv pip list`) просмотрены выборочно.
  * **PyAV (`av`) и `opencv-contrib-python` не ставятся.** faster-whisper тянет `av`, чьи колёса несут libx264/libx265 (GPL); MediaPipe тянет OpenCV,
    нужный ему только для рисования. Мы читаем звук и кадры сами через внешний ffmpeg, поэтому оба пакета исключены через `override-dependencies`
    в `pyproject.toml`, а при импорте подставляются заглушки (`apps/processing/src/viadook_processing/experimental/optional.py`): любой вызов через заглушку падает с понятной ошибкой.
  * **Веса моделей лежат вне репозитория** (`PROCESSING_MODELS_DIR`, скрипт `scripts/download_analysis_models.py`).
    `faster-whisper-small` (Systran, конвертация OpenAI Whisper) — MIT. Silero VAD идёт внутри пакета faster-whisper — MIT.
    **`face_landmarker.task` (Google MediaPipe) — лицензия весов и состав обучающих данных не подтверждены**: код MediaPipe под Apache-2.0, но карточки
    моделей входящих в пакет детектора лица, сетки лица и модели blendshapes надо прочитать отдельно (ссылки в
    [руководстве Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker)). Пока это не сделано, анализ лица считайте
    допустимым только для пилота; без файла весов модуль «лицо» пропускается, остальной анализ работает.
  * Определение состояния человека по лицу и голосу регулируется (Регламент ЕС об ИИ 2024/1689) — см. `ANALYSIS_FORMAT.md` §6–§7: нужны решение владельца
    продукта, юриста и отдельное согласие респондента.

## Общие контракты и обработчик

`packages/contracts` — собственные модели протокола, без зависимостей от БД интервью.
Сборка Python-пакетов: `uv_build 0.12.24` (MIT/Apache-2.0; [LICENSE](https://github.com/astral-sh/uv/blob/0.12.24/LICENSE-MIT)).
Обработчик использует уже перечисленные FastAPI, asyncpg, boto3, numpy и необязательную группу `analysis`;
HTTP-клиент API — httpx 0.28.1 (BSD-3-Clause). Нового брокера сообщений нет.
