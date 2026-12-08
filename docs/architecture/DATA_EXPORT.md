# Данные интервью для анализа (нейросети, конвейеры)

Итог интервью — папка/ZIP из **файлов дорожек** и двух описаний: `manifest.json` (всё разом, для программ) и `marks.csv` (метки, для людей и таблиц).
Формат предназначен для подключения будущих конвейеров. Существующий обработчик — экспериментальный набросок
доступных модулей для проверки интеграции, а не готовый и проверенный пайплайн анализа эмоций.

## Что внутри
| Файл | Содержимое |
|---|---|
| `respondent-<устройство>-camera-<n>.webm` | серверная запись лица респондента (то, что дошло по сети; не перекодируется после записи) |
| `respondent-<устройство>-camera-local-<n>.webm` | запись лица с устройства респондента (качество источника; такие же `-local-` файлы у микрофона, экрана и у интервьюера) |
| `respondent-<устройство>-microphone-<n>.ogg` | голос респондента (Opus) |
| `respondent-<устройство>-screen-<n>.webm` | экран респондента |
| `interviewer-<устройство>-camera|microphone-<n>…` | камера и голос интервьюера |
| `manifest.json` | описание, контракт — `manifest.schema.json` (JSON Schema, версия 3) |
| `marks.csv` | метки интервьюера: этап, название, комментарий, время |
| `analysis/` | результаты экспериментального обработчика и место для будущего пайплайна (`ANALYSIS_FORMAT.md`) |

`<n>` — номер сегмента: после обрыва связи или остановки показа экрана дорожка продолжается новым файлом.
Файлы после записи не меняются.

## Одна шкала времени
* Все времена — миллисекунды по **серверным часам** (UTC). Поля `*_ms` — Unix-время; `offset_ms` — смещение от начала интервью
  (`interview.started_at_ms`). Для совмещения дорожек, меток и пауз используйте только `offset_ms`.
* Позиция внутри файла сегмента = `t_ms − track.offset_ms` (в пределах `duration_ms`). Разрывы между сегментами одной дорожки — это пауза
  или обрыв: данных в это время нет.
* Читайте только дорожки с `primary: true`: это запись с устройства, а там, где её нет, серверная. Остальные файлы — запасные копии.
* Способ привязки начала файла к шкале указан в `tracks[].sync`: `server_clock`, `client_clock` или `audio_xcorr`.
  Для `client_clock` величина RTT/2 относится к оценке часов. Для `audio_xcorr` поле `error_ms` описывает точность
  совмещения с опорным звуком. Сводка находится в разделе `sync`. Подробности в `RECORDING_AND_SYNC.md`.

## Устройство manifest.json (версия 3)
| Раздел | Что это |
|---|---|
| `interview` | идентификатор, названия клиента/проекта, статус, начало и конец (мс и ISO), длительность |
| `device_profile` | какие источники с какого устройства были обязательны |
| `respondents` | устройства респондентов, время и версия согласия на запись |
| `stages` | сценарий: этапы и подэтапы с `path` (`["Введение","Знакомство"]`) |
| `tracks` | файлы: роль, устройство, источник, вид (`video`/`audio`), `origin` (`server_egress`/`client_local`), `primary`, `sync`, имя файла, смещение, длительность |
| `stage_timeline` | когда шёл каждый этап/подэтап (интервалы) |
| `marks` | метки и комментарии с привязкой к этапу (`stage_id`, `stage_path`) |
| `pauses` | паузы: время и что пропало (`lost`) |
| `events` | журнал событий интервью по порядку (`seq`) |
| `timeline` | **единая хронология** всего перечисленного по возрастанию времени — удобно читать потоком |
| `sync` | сводка: лучший способ совмещения основных дорожек, наибольшая ошибка, дрейф |
| `analysis` | где лежат результаты анализа: `outputs_dir`, `assessment_file` |

Версионирование: поля добавляются без удаления; несовместимое изменение — новый `schema_version`. Схема строгая: лишних полей нет.
Файл схемы проверяется тестом и пересобирается командой `cd apps/api && uv run python -m app.schemas.manifest`.

## Пример: что говорил и что происходило в момент t
```python
import json, pathlib

root = pathlib.Path("interview")            # распакованный ZIP
m = json.loads((root / "manifest.json").read_text(encoding="utf-8"))

def stage_at(t_ms):
    """Самый глубокий этап, который шёл в момент t (offset_ms от начала интервью)."""
    best = None
    for s in m["stage_timeline"]:
        end = s["end_offset_ms"] if s["end_offset_ms"] is not None else m["interview"]["duration_ms"]
        if s["offset_ms"] <= t_ms < end and (best is None or len(s["path"]) > len(best["path"])):
            best = s
    return best["path"] if best else None

def paused_at(t_ms):
    return any(p["offset_ms"] <= t_ms < (p["end_offset_ms"] or float("inf")) for p in m["pauses"])

def segment_at(role, source, t_ms):
    """Файл и позиция в нём для дорожки в момент t или None, если записи нет."""
    for tr in m["tracks"]:
        if tr["role"] == role and tr["source"] == source and tr["offset_ms"] <= t_ms < tr["end_offset_ms"]:
            return root / tr["file"], (t_ms - tr["offset_ms"]) / 1000
    return None

# пример: кадр лица респондента каждые 500 мс с подписью этапа
for t in range(0, m["interview"]["duration_ms"], 500):
    if paused_at(t):
        continue
    hit = segment_at("respondent", "camera", t)
    if hit:
        path, seconds = hit            # дальше — ffmpeg/OpenCV: прочитать кадр на `seconds`
        label = stage_at(t)
```

## Куда складывать результаты анализа
Каждый запуск модели пишет `analysis/<имя-модели>.jsonl` (окна сигналов), итоговая оценка — `analysis/assessment.json`. Время — тот же `offset_ms`, `track_id` —
`tracks[].id` из манифеста. Форматы строгие и описаны JSON Schema (`analysis-signals.schema.json`, `analysis-assessment.schema.json`); словарь сигналов,
шкалы, правила качества, алгоритм сборки оценки и осторожные формулировки — `ANALYSIS_FORMAT.md`.
