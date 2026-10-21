"""Запись на устройстве участника: создание, приём кусков, завершение (LOCAL_RECORDING.md)."""

import uuid
from datetime import datetime

from pydantic import Field

from app.models.enums import LocalRecordingStatus, Source, TrackKind
from app.schemas.common import ApiModel


class ClockOut(ApiModel):
    server_time_ms: float = Field(description="Серверное время (Unix UTC) в миллисекундах, с долями.")


class LocalRecordingIn(ApiModel):
    source: Source
    mime_type: str = Field(max_length=100, description="Как отдал MediaRecorder, например video/webm;codecs=vp9,opus.")
    has_sync_audio: bool = Field(False, description="В файле есть звук микрофона для точного совмещения со шкалой.")
    started_at_ms: float = Field(
        description="Момент старта MediaRecorder в серверных часах: время устройства плюс измеренный сдвиг часов."
    )
    clock_offset_ms: float | None = Field(None, description="Сдвиг часов устройства относительно сервера (оценка).")
    clock_rtt_ms: float | None = Field(None, ge=0, description="Круговая задержка обмена, давшего оценку сдвига.")


class LocalRecordingOut(ApiModel):
    id: uuid.UUID
    segment_id: uuid.UUID
    source: Source
    kind: TrackKind
    segment_no: int
    status: LocalRecordingStatus
    chunk_count: int | None = Field(description="Число кусков; известно после завершения.")
    received_chunks: int
    received_bytes: int
    received_ranges: list[list[int]] = Field(
        description="Номера принятых кусков отрезками [от, до] включительно: клиент знает, что докачивать."
    )
    chunk_max_bytes: int
    started_at: datetime | None
    duration_ms: int | None
    size_bytes: int | None


class ChunkAck(ApiModel):
    index: int
    duplicate: bool = Field(description="Этот кусок уже был принят с тем же содержимым.")
    received_chunks: int
    received_bytes: int


class LocalRecordingComplete(ApiModel):
    chunk_count: int = Field(ge=1, description="Сколько кусков записано всего (номера от 0).")
    total_bytes: int = Field(ge=1)
    duration_ms: int = Field(ge=0, description="Длительность записи по часам устройства.")
    sha256: str | None = Field(None, min_length=64, max_length=64, description="SHA-256 склеенного файла (hex).")
