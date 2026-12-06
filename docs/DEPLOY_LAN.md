# Запуск в локальной сети (IP, самоподписанный сертификат)

Вариант для сервера без публичного DNS: доступ по IP из подсети или VPN, без Let's Encrypt и без внешних
DNS-сервисов. Всё остальное — как в серверном Compose: один сервер, отдельные API, обработчик, веб, Postgres,
RustFS и LiveKit.

## Что получится

| Адрес | Что |
|---|---|
| `https://LAN_IP` | сайт и API (порт 443) |
| `wss://LAN_IP:7883` | сигнализация LiveKit |
| `https://LAN_IP:7884` | S3 для браузера (подписанные ссылки) |
| `LAN_IP:7881/tcp`, `LAN_IP:7882/udp` | медиа LiveKit напрямую |

Сертификат выпускает собственный CA; на клиентах он должен быть в доверенных, иначе браузер не даст ни камеру,
ни WebSocket. Ниже `LAN_IP` — адрес сервера (в примерах `10.10.1.254`), `CERTS_DIR` — каталог с сертификатами
вне репозитория.

## 1. Правки в репозитории

Без них сборка и запуск контейнеров не проходят:

- **`apps/api/docker-entrypoint.sh` должен быть исполняемым.** В git файл может лежать с режимом `100644`;
  тогда контейнер API падает с `permission denied`.
  ```bash
  chmod +x apps/api/docker-entrypoint.sh
  git add --chmod=+x apps/api/docker-entrypoint.sh
  ```
- **`apps/web/.dockerignore` не должен скрывать `playwright.config.ts`,** пока `next build` проверяет типы:
  конфиг импортирует `e2e/support/fake-media`, а каталог `e2e` исключён из контекста сборки. Добавьте строку:
  ```
  playwright.config.ts
  ```

Для разработки (не для серверного запуска) дополнительно: `up` в `Makefile`/`infra/dev.ps1` ждёт только
долгоживущие сервисы и запускает `processing-db-init` отдельно — `docker compose up --wait` считает ошибкой
завершение одноразового контейнера с кодом 0; `allowedDevOrigins` в `apps/web/next.config.ts` берётся из
`WEB_ALLOWED_DEV_ORIGINS`.

## 2. Сертификаты

Создаются один раз. CA — 10 лет, серверный сертификат — 825 дней; продлевается повторной подписью тем же CA.

```bash
export LAN_IP=10.10.1.254
export CERTS_DIR="$HOME/viadook-certs"
mkdir -p "$CERTS_DIR" && cd "$CERTS_DIR"
umask 077

openssl ecparam -name prime256v1 -genkey -noout -out ca.key
openssl req -x509 -new -key ca.key -sha256 -days 3650 -out ca.crt -subj "/CN=Viadook Local CA"

openssl ecparam -name prime256v1 -genkey -noout -out server.key
openssl req -new -key server.key -out server.csr -subj "/CN=$LAN_IP"
cat > server.ext <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:$LAN_IP
EOF
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -out server.crt -days 825 -sha256 -extfile server.ext
rm -f server.csr server.ext ca.srl
chmod 600 ca.key server.key
```

Клиентам раздаётся только `ca.crt`; `ca.key` и `server.key` не покидают сервер.

## 3. Переменные окружения

Скопируйте шаблон и заполните домены, ключи и пароли:

```bash
cp .env.prod.example .env
```

Отличия от публичного варианта:

```dotenv
LAN_IP=10.10.1.254
APP_DOMAIN=10.10.1.254
LIVEKIT_DOMAIN=10.10.1.254:7883
STORAGE_DOMAIN=10.10.1.254:7884
S3_PUBLIC_ENDPOINT_URL=https://10.10.1.254:7884
CERTS_DIR=/home/<пользователь>/viadook-certs
```

Остальные значения — как в `.env.prod.example`. Секреты генерируются случайно, например:

```bash
openssl rand -hex 24   # POSTGRES_PASSWORD, PROCESSING_DB_PASSWORD
openssl rand -hex 32   # S3_SECRET_KEY, PROCESSING_API_TOKEN, LIVEKIT_API_SECRET
openssl rand -hex 16   # S3_ACCESS_KEY, LIVEKIT_API_KEY
openssl rand -hex 8    # ADMIN_PASSWORD (временный, не короче 10 символов)
```

`INSTALL_ANALYSIS=false` оставляет обработчик без тяжёлых моделей. Для машины на 4 ГБ RAM разумно
`ANALYSIS_CPUS=1.0`, `ANALYSIS_CPU_THREADS=1`, `ANALYSIS_MEMORY=1g`.

`.env` в git не попадает; сертификаты и ключи тоже не коммитятся. `LAN_IP` — вспомогательная переменная для
команд из этой инструкции, Compose её не использует.

## 4. Caddyfile и Compose override

Создайте `deploy/Caddyfile.local` — те же маршруты, что в серверном Caddyfile, но с файловым сертификатом и
`default_sni`: браузер не передаёт SNI для IP-адреса, без этого TLS-рукопожатие не проходит. Замените
`10.10.1.254` на адрес сервера (он же в `default_sni`, `node_ip` и `.env`).

```caddyfile
{
	default_sni 10.10.1.254
}

https://10.10.1.254 {
	encode zstd gzip
	handle /api/v1/* {
		reverse_proxy api:8000
	}
	handle {
		reverse_proxy web:3000
	}
	tls /certs/server.crt /certs/server.key
}

https://10.10.1.254:7883 {
	tls /certs/server.crt /certs/server.key
	reverse_proxy livekit:7880
}

https://10.10.1.254:7884 {
	tls /certs/server.crt /certs/server.key
	reverse_proxy rustfs:9000
}
```

Создайте `docker-compose.local.yml`: он подключает этот Caddyfile, дополнительные порты и адрес LiveKit для
медиа.

```yaml
services:
  caddy:
    ports:
      - "7883:7883"
      - "7884:7884"
    volumes:
      - ./deploy/Caddyfile.local:/etc/caddy/Caddyfile:ro
      - ${CERTS_DIR}:/certs:ro
  livekit:
    environment:
      LIVEKIT_CONFIG: |
        port: 7880
        log_level: info
        rtc:
          tcp_port: 7881
          udp_port: 7882
          use_external_ip: false
          node_ip: 10.10.1.254
        redis:
          address: valkey:6379
        webhook:
          api_key: ${LIVEKIT_API_KEY}
          urls:
            - http://api:8000/api/v1/webhooks/livekit
```

`node_ip` обязателен: без него LiveKit объявит клиентам адрес контейнера, и медиа не пойдёт.

## 5. Запуск

Если на машине поднималась dev-инфраструктура, сначала освободите порты 7881/7882 (данные dev-томов
сохраняются):

```bash
docker compose -f infra/docker-compose.yml down
```

Сборка и запуск:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.local.yml --env-file .env build
docker compose -f docker-compose.prod.yml -f docker-compose.local.yml --env-file .env up -d
docker compose -f docker-compose.prod.yml -f docker-compose.local.yml --env-file .env ps
```

`up --wait` не использовать: Compose считает ошибкой завершение одноразовых `storage-init` и
`processing-db-init` (они выходят с кодом 0). Ориентир — `ps`: `api`, `processing`, `web`, `postgres`,
`rustfs`, `valkey` должны быть `healthy`, а init-контейнеры — `exited (0)`.

При первом старте API применяет миграции и создаёт администратора из `ADMIN_EMAIL`/`ADMIN_PASSWORD`; при первом
входе пароль нужно сменить.

## 6. Проверка

```bash
export LAN_IP=10.10.1.254
curl --cacert "$CERTS_DIR/ca.crt" -o /dev/null -w '%{http_code}\n' https://$LAN_IP/
curl --cacert "$CERTS_DIR/ca.crt" -o /dev/null -w '%{http_code}\n' https://$LAN_IP/api/v1/health
curl --cacert "$CERTS_DIR/ca.crt" -o /dev/null -w '%{http_code}\n' https://$LAN_IP:7883/
curl --cacert "$CERTS_DIR/ca.crt" -o /dev/null -w '%{http_code}\n' https://$LAN_IP:7884/
```

Ожидается `200`, `200`, `200` и `403` (корень S3 без авторизации). `http://` редиректит на `https://`.

## 7. Клиенты: доверие CA

Сертификат нужно один раз установить на каждом компьютере, с которого идёт работа. Для Firefox это делается
в самом браузере, а не только в системе:

1. Настройки → Приватность и защита → Сертификаты → «Просмотреть сертификаты…».
2. Вкладка «Центры сертификации» → «Импортировать…» → `ca.crt`.
3. «Доверять этому CA для идентификации веб-сайтов».
4. Перезапустить Firefox.

**Почему без этого не работает камера.** Предупреждение страницы можно принять, но LiveKit подключается по
`wss://LAN_IP:7883` — это отдельное TLS-соединение, и для WebSocket браузер не показывает окно с исключением.
Оно молча падает, комната не подключается, кнопка «Включить» ничего не делает. После установки CA проверьте,
что `https://LAN_IP:7883` открывается без предупреждения.

Для Chrome/Edge CA ставится в системное хранилище: Windows — «Доверенные корневые центры сертификации»,
macOS — «Связка ключей», Linux — `/usr/local/share/ca-certificates/` + `update-ca-certificates` или NSS.

## 8. Эксплуатация

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.local.yml --env-file .env logs -f api caddy
docker compose -f docker-compose.prod.yml -f docker-compose.local.yml --env-file .env down
```

`down` данные сохраняет; `down -v` удаляет тома. Метаданные — в томе `pgdata`, записи и результаты — в
`objects`/`recordings`, сертификаты Caddy — в `caddy_data`.

## 9. Ограничения варианта

- IP зашит в сертификат, `default_sni` и `node_ip`. При смене адреса сервера нужно перевыпустить серверный
  сертификат, поправить `.env`, Caddyfile и override.
- Наружу должны быть доступны из подсети `443/tcp`, `7881/tcp`, `7882/udp`, `7883/tcp`, `7884/tcp`;
  `80/tcp` нужен только для редиректа.
- Публичного DNS и Let's Encrypt нет: сертификат доверенный только там, где установлен `ca.crt`.
- Запись камеры, микрофона и экрана требует HTTPS (secure context); по `http://` работает только `localhost`.
