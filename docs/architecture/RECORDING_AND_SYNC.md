# Запись и синхронизация

## 1. Что записываем
Каждый **включённый источник каждого устройства** — отдельный файл (камера, микрофон, экран). Сервер записывает то, что
дошло до него по WebRTC, (LiveKit track egress): видео **без перекодирования** (VP8/VP9 → WebM, H.264 → MP4); звук Egress всегда декодирует и пересобирает в стерео Opus (Ogg) — это единственное перекодирование, на лицо респондента оно не влияет.
Файлы после записи не меняются (BR-26).

**Сколько файлов в интервью.** Для профиля «Компьютер»: 3 файла респондента (камера, микрофон, экран) + 2 файла
интервьюера (камера, микрофон) + по одному дополнительному на каждый обрыв/возврат источника (сегмент) + `manifest.json` +
`marks.csv`. Страница результатов показывает точное число и таблицу: устройство · источник · сегмент · длительность · размер.

## 2. Сегменты
Дорожка, пропавшая и вернувшаяся (пауза, обрыв, переподключение), даёт **новый сегмент-файл**: `segment_no` растёт на 1.
Между сегментами остаётся реальный разрыв, он описан в `manifest.json` (`pauses` и разница `start_ms`). Склеивает/заполняет
пропуски потребитель (плеер или блок анализа) по манифесту; файлы мы не переписываем.

Путь файла (ключ в хранилище): `interviews/<interview_id>/<device>-<source>-<segment_no>.<ext>`.
Сервер сам задаёт `filepath` для egress, поэтому имя предсказуемо.

## 3. Время
- **Единые часы — серверные** (UTC, миллисекунды Unix-эпохи). Часы устройств не используются.
- Метка интервьюера получает `now()` сервера в момент прихода запроса (BR-23). Сетевая задержка метки (десятки мс) —
  известная погрешность, фиксируем в манифесте как `marks_latency_note`.
- Начало сегмента: время `started_at` из EgressInfo (вебхук `egress_started`; сервер LiveKit, пересчёт в наши
  серверные часы тем же хостом). Конец — `ended_at` из `egress_ended`.
- `offset_ms` сегмента = `start_ms − interview.started_at_ms`. Всё на шкале интервью считается от `started_at`.
- **Известная неточность** уровня «серверные часы»: между моментом `started_at` задачи egress и первым кадром файла может
  быть сдвиг (десятки–сотни мс), у разных дорожек разный. Его убирает сигнал-метка (P1, ниже). Тест на 30 минут измеряет
  остаточное расхождение; цель — ≤ 100 мс (Вопрос 7).

## 4. Сигнал-метка (P1)
В начале записи и после каждого возврата дорожки сервер/клиент подмешивает короткий бип в звук респондента и/или
вспышку в картинку; событие `sync_beep` с серверным временем попадает в `manifest.json.sync.beeps`. Потребитель находит
бип в файлах и вычисляет точное смещение между дорожками. Как именно — решается в спайке (ADR 0009); MVP без бипа
использует только серверные часы и честно пишет `sync.method = "server_clock"`, `estimated_error_ms = null`.

## 5. `manifest.json` (контракт для плеера и анализа)
Формируется из базы по запросу, поле `schema_version` растёт при несовместимых изменениях.
```json
{
  "schema_version": 1,
  "clock": {"source": "server", "unit": "ms", "epoch": "unix_utc"},
  "interview": {"id": "…", "title": "…", "client": "…", "project": "…", "status": "finished",
                "opened_at_ms": 0, "started_at_ms": 0, "ended_at_ms": 0, "duration_ms": 0},
  "device_profile": {"profile": "computer", "devices": [{"device": "computer", "sources": ["camera","microphone","screen"]}]},
  "tracks": [{
    "id": "…", "device": "computer", "role": "respondent", "source": "camera", "kind": "video",
    "segment_no": 1, "file": "computer-camera-1.webm", "mime_type": "video/webm", "codec": "vp8",
    "start_ms": 0, "end_ms": 0, "offset_ms": 0, "duration_ms": 0, "size_bytes": 0
  }],
  "pauses": [{"start_ms": 0, "end_ms": 0, "offset_ms": 0, "device": "computer", "source": "screen", "reason": "user_stopped"}],
  "marks": [{"id": "…", "kind": "interval", "stage": "Задача 1 / Шаг 2", "label": null, "comment": "…",
             "start_ms": 0, "end_ms": 0, "offset_ms": 0}],
  "events": [{"seq": 1, "at_ms": 0, "offset_ms": 0, "type": "interview_started", "payload": {}}],
  "sync": {"method": "server_clock", "beeps": [], "estimated_error_ms": null}
}
```
Для локальной записи (P2, ADR 0010) в `tracks[]` добавляется источник `origin: "client_local"`; запись с сервера имеет
`origin: "server_egress"`. Поэтому (b)/(c) подключаются без переделки манифеста и интерфейса хранилища.

`marks.csv`: `id,kind,stage,label,comment,start_ms,end_ms,offset_ms,duration_ms` (UTF-8 с BOM, разделитель `,`).

## 6. Выдача файлов
`GET /interviews/{id}/files/{file_id}` — потоково с `Accept-Ranges: bytes` и ответами `206` на `Range` (перемотка в плеере),
права проверяются сервисом результатов. `LocalStorage` читает файл с диска блоками, `S3Storage` (позже) проксирует
Range или выдаёт короткую подписанную ссылку. Интерфейс:
```python
class StorageBackend(Protocol):
    async def stat(self, key: str) -> StoredObject: ...      # размер, mime
    async def open_range(self, key: str, start: int, end: int | None) -> AsyncIterator[bytes]: ...
    async def put(self, key: str, data: AsyncIterator[bytes], mime_type: str) -> StoredObject: ...  # для локальной записи (P2)
    def egress_output(self, key: str) -> EgressOutput: ...   # куда LiveKit пишет сам: файл или S3
```

## 7. Качество лица респондента
Публикация камеры респондента: без simulcast, высокий битрейт (≈ 4–6 Мбит/с при 720p/30), приоритет разрешения над FPS,
звук без DTX. Подробно — ADR 0010. Это снижает, но не отменяет деградацию при слабой сети: серверная запись видит ровно
то, что дошло. Поэтому параллельная локальная запись с догрузкой (P2) — рекомендованное развитие.

## 8. Тест синхронизации (P1)
Запись 30 минут, 3 дорожки респондента + интервьюер, один намеренный обрыв. По бипу в начале и в конце считаем смещение;
результат — в `docs/architecture/SYNC_TEST.md` (если успеем) и решение по ADR 0009 (подтверждаем LiveKit или идём к
запасным Janus/mediasoup).
