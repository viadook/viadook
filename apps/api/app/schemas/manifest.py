"""Контракт `manifest.json` (schema_version 3) — вход для конвейеров анализа (модели, нейросети, скрипты).

Правила для читателя:
* все времена — миллисекунды; `*_ms` без `offset` — Unix UTC по серверным часам, `offset_ms` — от начала интервью
  (`interview.started_at_ms`); по `offset_ms` и сшиваются дорожки, метки и паузы;
* дорожка может состоять из нескольких файлов (новый сегмент после обрыва): ключ дорожки — `role + device + source`;
* схема строгая (лишние поля запрещены); JSON Schema лежит в `docs/architecture/manifest.schema.json`
  и пересобирается командой `uv run python -m app.schemas.manifest`.
"""

import json
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

MANIFEST_SCHEMA_PATH = Path(__file__).resolve().parents[4] / "docs" / "architecture" / "manifest.schema.json"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Clock(_Strict):
    source: Literal["server"]
    unit: Literal["ms"]
    epoch: Literal["unix_utc"]


class InterviewInfo(_Strict):
    id: str
    title: str
    client: str
    project: str
    status: str
    opened_at_ms: int | None
    started_at_ms: int | None
    ended_at_ms: int | None
    duration_ms: int | None
    started_at: str | None = Field(description="То же, что started_at_ms, в ISO 8601 (UTC).")
    ended_at: str | None


class Stage(_Strict):
    id: str
    parent_id: str | None
    position: int
    title: str
    path: list[str] = Field(description="Названия от группы до этапа: ['Введение', 'Знакомство'].")


class TrackSync(_Strict):
    """Как начало файла привязано к шкале сервера."""

    method: Literal["server_clock", "client_clock", "audio_xcorr"]
    error_ms: float | None = Field(description="Оценка разброса относительно звука сервера (только audio_xcorr).")
    drift_ppm: float | None = Field(description="Уход часов устройства относительно записи сервера, частей на миллион.")
    confidence: float | None
    clock_rtt_ms: float | None = Field(description="Круговая задержка обмена, давшего сдвиг часов устройства.")
    warnings: list[str]


class Track(_Strict):
    id: str
    role: Literal["respondent", "interviewer"]
    device: str
    source: Literal["camera", "microphone", "screen"]
    kind: Literal["video", "audio"]
    segment_no: int
    origin: Literal["server_egress", "client_local"] = Field(
        description="Кто записал: сервер из WebRTC-потока или устройство участника (качество источника)."
    )
    primary: bool = Field(
        description="Основная версия дорожки: для анализа и показа берите только такие (запись с устройства, а там, "
        "где её нет, серверную)."
    )
    sync: TrackSync
    file: str = Field(description="Имя файла рядом с manifest.json (в ZIP) и в скачивании.")
    mime_type: str | None
    codec: str | None
    start_ms: int | None
    end_ms: int | None
    offset_ms: int | None
    end_offset_ms: int | None
    duration_ms: int | None
    size_bytes: int | None


class StageInterval(_Strict):
    stage_id: str
    path: list[str]
    start_ms: int
    end_ms: int | None
    offset_ms: int | None
    end_offset_ms: int | None
    duration_ms: int | None


class Mark(_Strict):
    id: str
    kind: Literal["interval", "point"]
    stage_id: str | None
    stage: str | None = Field(description="Путь этапа строкой 'Группа / Подэтап' (для совместимости с версией 1).")
    stage_path: list[str]
    label: str | None
    comment: str | None
    start_ms: int
    end_ms: int | None
    offset_ms: int | None
    end_offset_ms: int | None
    duration_ms: int | None


class Pause(_Strict):
    start_ms: int
    end_ms: int | None
    offset_ms: int | None
    end_offset_ms: int | None
    duration_ms: int | None
    lost: list[dict[str, Any]] = Field(description="Что пропало: источник, устройство, причина.")


class Event(_Strict):
    seq: int
    at_ms: int
    offset_ms: int | None
    type: str
    payload: dict[str, Any]


class Respondent(_Strict):
    device: str
    consent_at_ms: int
    consent_version: str


class TimelineItem(_Strict):
    """Единая хронология для потоковой обработки: всё, что происходило, по возрастанию `offset_ms`."""

    offset_ms: int | None
    at_ms: int
    type: Literal["track_start", "track_end", "stage_start", "stage_end", "mark", "pause_start", "pause_end"]
    ref_id: str | None = Field(description="id дорожки, этапа или метки.")
    title: str | None = Field(description="Название этапа, метки или подпись дорожки.")
    stage_path: list[str] | None


class Sync(_Strict):
    """Сводка по совмещению основных дорожек. Подробности — в `tracks[].sync`, правила — в RECORDING_AND_SYNC.md."""

    method: Literal["server_clock", "client_clock", "audio_xcorr"] = Field(
        description="Лучший применённый способ: audio_xcorr — точное совмещение по общему звуку."
    )
    estimated_error_ms: float | None = Field(description="Наибольшая оценка ошибки среди совмещённых по звуку дорожек.")
    primary_tracks: int
    aligned_tracks: int
    max_abs_drift_ppm: float | None


class Analysis(_Strict):
    """Где лежат результаты анализа записей (формат — ANALYSIS_FORMAT.md).

    `not_run` — анализ не запускали. `done` — в архиве есть `analysis/report.json` (итог: индекс затруднений по этапам,
    моменты для просмотра, ход разговора), `analysis/transcript.json` (расшифровка, если она получилась) и посекундные
    сигналы `analysis/signals-<модальность>.jsonl` (`analysis-signals.schema.json`). Время везде — `offset_ms`.
    """

    status: Literal["not_run", "done"]
    outputs_dir: str
    record_format: str
    assessment_file: str
    time_base: str
    run_id: str | None = None
    generated_at: str | None = None
    files: list[str] = []  # имена файлов анализа в архиве, относительно outputs_dir


class Manifest(_Strict):
    schema_version: Literal[3]
    clock: Clock
    interview: InterviewInfo
    device_profile: dict[str, Any]
    respondents: list[Respondent]
    stages: list[Stage]
    tracks: list[Track]
    stage_timeline: list[StageInterval]
    pauses: list[Pause]
    marks: list[Mark]
    events: list[Event]
    timeline: list[TimelineItem]
    sync: Sync
    analysis: Analysis


def manifest_json_schema() -> dict[str, Any]:
    schema = Manifest.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["title"] = "viadook interview manifest"
    return schema


def schema_text() -> str:
    return json.dumps(manifest_json_schema(), ensure_ascii=False, indent=2) + "\n"


if __name__ == "__main__":
    MANIFEST_SCHEMA_PATH.write_text(schema_text(), encoding="utf-8", newline="\n")
    print(f"written {MANIFEST_SCHEMA_PATH}")
