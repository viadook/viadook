import uuid
from datetime import datetime
from typing import Any, Literal

from app.models.enums import InterviewStatus, SegmentStatus, Source, TrackKind
from app.schemas.common import ApiModel


class ResultFileOut(ApiModel):
    id: uuid.UUID
    role: str  # respondent | interviewer
    device: str
    source: Source
    kind: TrackKind
    segment_no: int
    file_name: str
    mime_type: str | None
    status: SegmentStatus
    started_at: datetime | None
    ended_at: datetime | None
    duration_ms: int | None
    size_bytes: int | None
    available: bool  # файл есть и его можно смотреть/скачать
    origin: str  # server_egress | client_local
    primary: bool  # эту версию дорожки показывает плеер и берёт анализ (локальная, если она есть)
    sync_method: str | None  # server_clock | client_clock | audio_xcorr
    sync_error_ms: float | None


class PauseInterval(ApiModel):
    start: datetime
    end: datetime | None
    lost: list[dict[str, Any]]


class MediaStateOut(ApiModel):
    at: datetime
    participant: Literal["interviewer", "respondent"]
    source: Literal["microphone"]
    muted: bool


class ResultsOut(ApiModel):
    interview_id: uuid.UUID
    status: InterviewStatus
    files: list[ResultFileOut]
    track_file_count: int  # файлов дорожек
    total_download_count: int  # дорожки + manifest.json + marks.csv
    total_size_bytes: int
    marks_count: int
    pauses: list[PauseInterval]
    media_states: list[MediaStateOut]
    started_at: datetime | None
    ended_at: datetime | None
