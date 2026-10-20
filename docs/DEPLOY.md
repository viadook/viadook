# Запуск на сервере

Весь сервис поднимается одной командой через `docker-compose.prod.yml`: база, Valkey, LiveKit с записью (Egress), API, сайт и
прокси Caddy с автоматическим HTTPS.

## Что нужно
* Сервер Linux с Docker (Compose v2) — от 2 ядер и 4 ГБ памяти; места — под записи (≈ 1 ГБ на час интервью с тремя дорожками, ориентир).
* Два доменных имени с A-записями на IP сервера: сайт (`interviews.example.com`) и сигнализация LiveKit (`rtc.example.com`).
* Открытые порты: **80, 443** (сайт и сертификаты), **7881/tcp** и **7882/udp** (медиа WebRTC). Без UDP работает запасной путь по TCP,
  но качество хуже.
* Камера и экран в браузере работают только по HTTPS — поэтому домен обязателен (Caddy выпускает сертификаты сам).

## Первый запуск
```bash
git clone https://github.com/viadook/viadook.git && cd viadook
cp .env.prod.example .env
nano .env        # домены, пароль базы, ключи LiveKit, почта первого администратора
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```
Ключи можно сгенерировать так: `openssl rand -hex 24` (пароль базы), `openssl rand -hex 16` (`LIVEKIT_API_KEY`),
`openssl rand -hex 32` (`LIVEKIT_API_SECRET`).

Через минуту откройте `https://<APP_DOMAIN>` и войдите почтой и паролем из `ADMIN_EMAIL` / `ADMIN_PASSWORD`. Пароль временный:
сервис сразу попросит задать свой. Дальше в разделе «Администрирование» заведите клиентов и интервьюеров.
Администратор создаётся один раз, пока в базе нет пользователей; позже эти переменные можно удалить из `.env`.

## Повседневное
| Что | Команда |
|---|---|
| Состояние | `docker compose -f docker-compose.prod.yml ps` |
| Логи | `docker compose -f docker-compose.prod.yml logs -f --tail 100 api` (также `web`, `livekit`, `egress`, `caddy`) |
| Остановить / запустить | `… stop` / `… start` |
| Обновить версию | `git pull && docker compose -f docker-compose.prod.yml --env-file .env up -d --build` (миграции база применяет сама при старте API) |
| Остановить и убрать контейнеры (данные остаются в томах) | `… down` |

## Данные и резервные копии
Всё важное лежит в двух томах Docker: `pgdata` (база) и `recordings` (файлы дорожек).
```bash
# база
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U ux ux | gzip > ux-$(date +%F).sql.gz
# записи
docker run --rm -v viadook_recordings:/data -v "$PWD":/backup alpine tar czf /backup/recordings-$(date +%F).tgz -C /data .
```
Восстановление — обратной командой (`gunzip | psql`, распаковка `tar` в том). Файлы дорожек после записи не меняются, поэтому их
достаточно копировать «как есть». `docker compose … down -v` **удаляет тома вместе с данными** — не запускайте без копии.

## Если что-то не работает
* **Сайт не открывается / нет сертификата.** Проверьте, что оба домена указывают на сервер и порты 80/443 открыты: `docker compose … logs caddy`.
* **Респондент или интервьюер подключается, но видео нет.** Откройте 7881/tcp и 7882/udp на сервере и в облачном файрволе; в `logs livekit` должен быть
  внешний IP. За NAT задайте адрес в настройках LiveKit (`rtc.node_ip` в `LIVEKIT_CONFIG`).
* **Запись не появляется в результатах.** Смотрите `logs egress` и `logs api`; том `recordings` должен быть общим у `egress` и `api`.
* **Файлы есть, но не открываются.** Проверьте права тома: API читает файлы, которые пишет Egress (`docker compose … exec api ls -l /data/recordings`).
* **API не стартует.** Чаще всего пустой `POSTGRES_PASSWORD` или ключи LiveKit: Compose сообщит, какая переменная не задана.

## Что в этой настройке не включено
Один экземпляр сервера без кластера; хранение файлов на диске сервера (подключение S3-хранилища — через интерфейс `StorageBackend`);
письма пользователям не отправляются (временный пароль админ передаёт сам). Безопасность по умолчанию: наружу открыты только прокси и
порты медиа, база и Valkey доступны лишь внутри сети Compose, cookie сессии — только по HTTPS.
