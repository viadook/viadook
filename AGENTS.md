# AGENTS.md — правила для разработчиков и ИИ-ассистентов

## Что за проект
Сервис для проведения и записи UX-интервью. Интервьюер (аккаунт) ведёт интервью, респондент (без аккаунта, по ссылке)
включает камеру, микрофон и экран; каждая дорожка пишется отдельным файлом на сервере, метки интервьюера привязаны к
серверному времени. Результаты можно смотреть и скачивать. Готового анализа эмоций нет; существующий набор
модулей обработки — экспериментальный прототип для проверки взаимодействия компонентов.
Иерархия: пространство → клиенты → проекты → интервью. Язык документов и интерфейса — русский.

## Структура
```
apps/api    Python 3.13, FastAPI, SQLAlchemy 2 async, Alembic, pytest   (см. apps/api/AGENTS.md)
apps/web    Next.js (App Router), TypeScript, Tailwind, shadcn/ui       (см. apps/web/AGENTS.md)
infra       docker compose (Postgres, Valkey, LiveKit, Egress), скрипты, конфиги LiveKit
docs        product/ architecture/ DEPLOY.md LICENSES.md
brand       логотип viadook: SVG и PNG-варианты (см. brand/README.md)
docker-compose.prod.yml, deploy/   запуск на сервере (docs/DEPLOY.md)
```

## Команды
```
make setup        зависимости, .env, миграции, демо-данные (Windows: infra\dev.ps1 setup)
make dev          инфраструктура + API :8000 + веб :3000 (Windows: infra\dev.ps1 dev)
make test         все тесты (api: pytest, web: vitest)    make e2e   Playwright (нужен Docker)
make lint         ruff, basedpyright, biome, tsc          make api-client   перегенерировать TS-клиент из OpenAPI
make migrate      Alembic upgrade head                     make seed  демо-данные
```

## Что читать под задачу
| Задача | Читай |
|---|---|
| Право, роль, изоляция, команды клиентов | docs/architecture/ACCESS.md |
| Сущности, схема БД | docs/architecture/DOMAIN_MODEL.md |
| Статусы, пауза, события, таймеры этапов | docs/architecture/ARCHITECTURE.md §3, docs/product/BUSINESS_RULES.md |
| Запись, синхронизация времени, файлы, манифест | docs/architecture/RECORDING_AND_SYNC.md, docs/architecture/DATA_EXPORT.md |
| Запись на устройстве участника (куски, склейка) | docs/architecture/LOCAL_RECORDING.md |
| Результаты анализа (сигналы, оценка, эпизоды) | docs/architecture/ANALYSIS_FORMAT.md |
| API, ошибки | docs/architecture/API.md |
| Интерфейс | DESIGN.md, apps/web/AGENTS.md |
| Логотип и фирменный цвет | brand/README.md |
| Запуск на сервере | docs/DEPLOY.md |
| Продуктовое правило не ясно | docs/product/BUSINESS_RULES.md (не выдумывай: спроси владельца продукта) |

## Жёсткие правила
1. **Права проверяются только в сервисном слое** (`apps/api/app/services`), не в роутерах; фронтенд лишь прячет кнопки.
2. **Чужое → 404.** `workspace_id` берётся только из сессии, никогда из запроса. Выборки всегда с `workspace_id`.
3. **Жёсткого удаления нет**: `archived_at` / `revoked_at`. Архивирует только администратор.
4. **Одна транзакция на запрос.** Изменения состояния интервью — под блокировкой строки интервью, событие с новым `seq`.
5. **Изменил API → перегенерировал клиент** (`make api-client`) и закоммитил сгенерированное.
6. **Изменил схему → миграция + модель + `docs/architecture/DOMAIN_MODEL.md`.**
7. **Тексты интерфейса — через файлы переводов** (`apps/web/messages/*.json`), не в JSX. Коды ошибок API → тексты на фронтенде.
8. **Время — UTC** (в БД `timestamptz`, в API ISO-8601 `Z`, в манифесте Unix-мс). Метки получают время сервера.
9. **Ошибки API — `application/problem+json`** со стабильным английским `code`.
10. **Тесты на права и изоляцию пространств обязательны** для каждого нового ресурса (чужое → 404, роль → 403, без входа → 401).
11. Файлы дорожек после записи не изменяются. Путь файла берётся только из записи в БД, не из запроса.
12. Секретов в репозитории нет; настройки через переменные окружения (`.env.example` — шаблон).
13. Только свободные лицензии (MIT/Apache-2.0/BSD/ISC/PostgreSQL; MPL-2.0 допустима). Перед новой зависимостью проверь
    LICENSE и добавь строку в `docs/LICENSES.md`. Версии закрепляй точно.
    Исключение: MinIO Community под AGPL-3.0 допускается как отдельный неизменённый сервис объектного хранения.
    Используем сервер через S3 API; его код не включаем в код платформы. Сохраняем лицензию и уведомления поставляемого образа.
14. Знания о библиотеках устаревают: сверяйся с актуальной документацией (в `node_modules/<пакет>`, офсайт).

## Навыки для интерфейса (необязательно, локально)
Рекомендации по React и интерфейсам ставятся командой `npx skills add vercel-labs/agent-skills -s vercel-react-best-practices -s vercel-composition-patterns -s web-design-guidelines`
(в локальную папку навыков ассистента, в git не попадают). Перед сдачей интерфейса сверяйте код с Web Interface Guidelines (`web-design-guidelines`) и `DESIGN.md`.

## Стиль кода
Модули по смыслу, ясные имена, короткие комментарии «почему», без магии. Не добавляй функции, о которых не договорились с владельцем продукта.
Коммиты — на английском, conventional commits (`feat(api): …`); для решений в теле строка `Why: …`.
Перед коммитом зелёное: api — `ruff check`, `ruff format --check`, `basedpyright`, `pytest`; web — `pnpm lint`, `typecheck`, `test`, `build`.
