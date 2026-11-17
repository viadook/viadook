# apps/web — специфика фронтенда

Общие правила — корневой `AGENTS.md`; внешний вид — `DESIGN.md`.

- Next.js App Router, TypeScript strict, pnpm. Версии закреплены точно (`pnpm-lock.yaml`). Перед работой с Next, LiveKit,
  next-intl, shadcn сверяйся с документацией в `node_modules/<пакет>` / офсайтом.
- Структура: `src/app` (маршруты: `(researcher)` — интервьюер, `(respondent)` — страницы по ссылке), `src/components`
  (UI shadcn в `ui/`, остальное по смыслу), `src/features/<область>` (interviews, room, results…), `src/api` (сгенерированный
  клиент — руками не править; `make api-client`), `src/lib`, `messages/ru.json` (тексты; `en.json` — заготовка).
- Тексты — только через `next-intl` (`useTranslations`), не в JSX. Ошибки API показывать по `code` (`errors.<code>` в переводах).
- Данные с сервера — TanStack Query; формы — react-hook-form + zod. Состояние интервью — опрос `GET /interviews/{id}/state?after=`.
- Стили — Tailwind с токенами из `DESIGN.md`. Никаких hex и произвольных значений. Компоненты — из shadcn/ui.
- Видео-комната: `livekit-client` + `@livekit/components-react`. Параметры публикации камеры респондента
  (`simulcast: false`, высокий битрейт). Токен комнаты берётся только из API.
- Права на фронтенде не проверяются — только скрываются кнопки; решает API.
- Проверки: `pnpm lint` (Biome), `pnpm typecheck`, `pnpm test` (Vitest), `pnpm build`; e2e — `pnpm e2e` (Playwright, фейковые устройства).

- Прогресс обработки получает `useAnalysis` через SSE `/analysis/events`, без refetchInterval. При уходе со страницы
  закрывай EventSource; начальное событие сервера восстанавливает статус после переподключения.
- Используй `corepack pnpm` из apps/web: версия pnpm закреплена в package.json; глобальная старая версия может не читать
  pnpm-workspace.yaml и lock-файл.
