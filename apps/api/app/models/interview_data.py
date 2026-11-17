"""Данные хода интервью: ссылка и сессии респондента, источники, события, метки, файлы записи."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_col, pk, str_enum
from app.models.enums import (
    Actor,
    EventType,
    LocalRecordingStatus,
    MarkKind,
    RecordingOrigin,
    SegmentStatus,
    Source,
    SourceState,
    TrackKind,
)


def _interview_fk() -> ForeignKeyConstraint:
    # Составной ключ: строка не может указать на интервью другого пространства
    return ForeignKeyConstraint(["workspace_id", "interview_id"], ["interviews.workspace_id", "interviews.id"])


class RespondentLink(Base):
    __tablename__ = "respondent_links"
    __table_args__ = (_interview_fk(), UniqueConstraint("workspace_id", "id"))
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_by: Mapped[uuid.UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = created_col()
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class RespondentSession(Base):
    __tablename__ = "respondent_sessions"
    __table_args__ = (_interview_fk(),)
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    link_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    device_key: Mapped[str] = mapped_column(String(16))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    consent_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consent_version: Mapped[str] = mapped_column(String(32))
    user_agent: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[datetime] = created_col()
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    superseded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # BR-22


class InterviewSource(Base):
    """Обязательный источник интервью и его текущее состояние (считает сервер)."""

    __tablename__ = "interview_sources"
    __table_args__ = (_interview_fk(), UniqueConstraint("interview_id", "device_key", "source"))
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    device_key: Mapped[str] = mapped_column(String(16))
    source: Mapped[Source] = mapped_column(str_enum(Source))
    state: Mapped[SourceState] = mapped_column(str_enum(SourceState), default=SourceState.ABSENT)
    reason: Mapped[str | None] = mapped_column(String(32))
    # Для гашения дребезга: сколько сверок подряд источник не виден
    missing_checks: Mapped[int] = mapped_column(Integer, default=0)
    track_sid: Mapped[str | None] = mapped_column(String(64))
    updated_at: Mapped[datetime] = created_col()


class InterviewEvent(Base):
    __tablename__ = "interview_events"
    __table_args__ = (_interview_fk(), UniqueConstraint("interview_id", "seq"))
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    seq: Mapped[int] = mapped_column(Integer)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    type: Mapped[EventType] = mapped_column(str_enum(EventType))
    actor: Mapped[Actor] = mapped_column(str_enum(Actor))
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class Mark(Base):
    __tablename__ = "marks"
    __table_args__ = (
        _interview_fk(),
        ForeignKeyConstraint(["workspace_id", "stage_id"], ["interview_stages.workspace_id", "interview_stages.id"]),
        Index("ix_marks_interview_started", "interview_id", "started_at"),
    )
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    stage_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    kind: Mapped[MarkKind] = mapped_column(str_enum(MarkKind))
    label: Mapped[str | None] = mapped_column(String(300))
    comment: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[uuid.UUID] = mapped_column(Uuid)
    created_at: Mapped[datetime] = created_col()
    updated_at: Mapped[datetime] = created_col()


class RecordingSegment(Base):
    __tablename__ = "recording_segments"
    __table_args__ = (
        _interview_fk(),
        UniqueConstraint("interview_id", "device_key", "role", "source", "origin", "segment_no"),
    )
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    device_key: Mapped[str] = mapped_column(String(16))
    role: Mapped[str] = mapped_column(String(16), default="respondent")  # respondent | interviewer
    source: Mapped[Source] = mapped_column(str_enum(Source))
    kind: Mapped[TrackKind] = mapped_column(str_enum(TrackKind))
    segment_no: Mapped[int] = mapped_column(Integer)
    origin: Mapped[str] = mapped_column(String(24), default=RecordingOrigin.SERVER_EGRESS.value)
    track_sid: Mapped[str | None] = mapped_column(String(64))
    egress_id: Mapped[str | None] = mapped_column(String(64), index=True)
    storage_key: Mapped[str | None] = mapped_column(String(500))
    mime_type: Mapped[str | None] = mapped_column(String(100))
    codec: Mapped[str | None] = mapped_column(String(32))
    status: Mapped[SegmentStatus] = mapped_column(str_enum(SegmentStatus), default=SegmentStatus.RECORDING)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int | None] = mapped_column(BigInteger)
    size_bytes: Mapped[int | None] = mapped_column(BigInteger)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_col()


class LocalRecording(Base):
    """Запись на устройстве участника: куски приходят по одному, при завершении склеиваются в файл сегмента.

    Сегмент (`recording_segments`, origin = client_local) создаётся сразу и обновляется по мере загрузки,
    поэтому результаты, манифест и плеер видят локальную запись так же, как серверную.
    """

    __tablename__ = "local_recordings"
    __table_args__ = (
        _interview_fk(),
        Index(
            "ix_local_recordings_pending_cleanup",
            "completed_at",
            postgresql_where=text("chunks_cleaned_at IS NULL AND status IN ('ready', 'incomplete', 'failed')"),
        ),
    )
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    segment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("recording_segments.id"), unique=True)
    # Кто пишет: респондент (его сессия) или интервьюер (аккаунт)
    respondent_session_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("respondent_sessions.id"))
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    status: Mapped[LocalRecordingStatus] = mapped_column(
        str_enum(LocalRecordingStatus), default=LocalRecordingStatus.UPLOADING
    )
    mime_type: Mapped[str] = mapped_column(String(100))
    has_sync_audio: Mapped[bool] = mapped_column(Boolean, default=False)  # в файле есть звук микрофона для совмещения
    # Старт записи по часам сервера, оценка устройства: сдвиг часов измерен до старта (CLIENT_CLOCK)
    client_started_ms: Mapped[float] = mapped_column(Float)
    clock_offset_ms: Mapped[float | None] = mapped_column(Float)
    clock_rtt_ms: Mapped[float | None] = mapped_column(Float)
    chunk_count: Mapped[int | None] = mapped_column(Integer)  # известно после complete
    received_chunks: Mapped[int] = mapped_column(Integer, default=0)
    received_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    sha256: Mapped[str | None] = mapped_column(String(64))
    # Результат совмещения со шкалой сервера (SYNC): метод, поправка к старту, дрейф, оценка ошибки
    sync_method: Mapped[str | None] = mapped_column(String(24))
    sync_offset_ms: Mapped[float | None] = mapped_column(Float)  # прибавлена к client_started_ms
    sync_drift_ppm: Mapped[float | None] = mapped_column(Float)
    sync_error_ms: Mapped[float | None] = mapped_column(Float)
    sync_confidence: Mapped[float | None] = mapped_column(Float)
    sync_details: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    sync_attempts: Mapped[int] = mapped_column(Integer, default=0)
    sync_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = created_col()
    updated_at: Mapped[datetime] = created_col()
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    chunks_cleaned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class LocalRecordingChunk(Base):
    __tablename__ = "local_recording_chunks"
    recording_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("local_recordings.id"), primary_key=True)
    idx: Mapped[int] = mapped_column(Integer, primary_key=True)
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    sha256: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = created_col()
