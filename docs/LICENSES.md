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
| Valkey | 9.0.6 | BSD-3-Clause |
| PostgreSQL | 18.6 | PostgreSQL License |
| *не используем:* Redis ≥ 7.4 (RSALv2/SSPLv1, Redis 8 — ещё и AGPLv3), MinIO (AGPLv3), Janus (GPLv3), Garage (AGPLv3), Dragonfly (BSL) | | |

## Документация и инструменты презентации
Marp CLI (`@marp-team/marp-cli`) — MIT, запускается через `npx`, в зависимости проекта не входит.

## Замечания
- `email-validator` под Unlicense — это отказ от авторских прав, ограничений на коммерческое использование нет.
- Egress-образ использует GStreamer (LGPL) и Chromium; мы запускаем образ как есть, модификаций не вносим.
- Astryx (MIT) оценён в `04-ui-kit.md`, но не используется.
