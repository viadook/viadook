# Лицензии прямых зависимостей

Проверено 2026-10-20 по метаданным пакетов (PyPI / npm) и файлам LICENSE репозиториев (GitHub API). Правило проекта:
разрешены MIT, Apache-2.0, BSD, ISC, PostgreSQL License, Unlicense/CC0; MPL-2.0 допустима; LGPL — только как внешняя
библиотека (отдельный процесс). Запрещены AGPL, GPL, SSPL, BSL, Commons Clause и платные облака как обязательная зависимость.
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
| numpy | 2.5.4 | BSD-3-Clause | совмещение записей по звуку (БПФ, корреляция) |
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
| shadcn (CLI; код компонентов копируется в репозиторий) | MIT |

## Инфраструктура (отдельные процессы / контейнеры)
| Компонент | Версия | Лицензия |
|---|---|---|
| LiveKit server | v1.13.10 | Apache-2.0 |
| LiveKit Egress | v1.15.0 | Apache-2.0 (в образе GStreamer — LGPL, отдельный контейнер, нашего кода не линкуем) |
| ffmpeg (внешняя программа, см. замечание) | пакет ОС | LGPL-2.1+ или GPL-2.0+ — зависит от сборки |
| Valkey | 9.0.6 | BSD-3-Clause |
| PostgreSQL | 18.6 | PostgreSQL License |
| *не используем:* Redis ≥ 7.4 (RSALv2/SSPLv1, Redis 8 — ещё и AGPLv3), MinIO (AGPLv3), Janus (GPLv3), Garage (AGPLv3), Dragonfly (BSL) | | |

## Документация и инструменты презентации
Marp CLI (`@marp-team/marp-cli`) — MIT, запускается через `npx`, в зависимости проекта не входит.

## Замечания
- `email-validator` под Unlicense — это отказ от авторских прав, ограничений на коммерческое использование нет.
- Egress-образ использует GStreamer (LGPL) и Chromium; мы запускаем образ как есть, модификаций не вносим.
- **ffmpeg — решение владельца продукта.** Запись с устройства (`LOCAL_RECORDING.md`) использует ffmpeg как отдельный процесс (`subprocess`, в наш
  код не линкуется): переписывает контейнер WebM без перекодирования, определяет длительность и расшифровывает звук для совмещения со шкалой.
  Правило проекта допускает LGPL только как внешнюю программу и запрещает GPL. Пакет ffmpeg в Debian/Ubuntu собран с включёнными GPL-частями;
  собранная «LGPL-only» версия (`--disable-gpl`) для наших операций достаточна. Пока не выбрано, образ API ставит пакет ОС (`INSTALL_FFMPEG=true`);
  чтобы не ставить, соберите образ с `--build-arg INSTALL_FFMPEG=false`: тогда куски по-прежнему принимаются и склеиваются, но файлы остаются
  без длительности и индекса перемотки, а совмещение по звуку не выполняется. Заменить ffmpeg встроенным кодом можно (разбор WebM + Opus),
  это отдельная задача.
- Запись на устройстве в браузере использует встроенные `MediaRecorder` и IndexedDB: новых npm-зависимостей нет.
- Astryx (MIT) оценён в `04-ui-kit.md`, но не используется.
