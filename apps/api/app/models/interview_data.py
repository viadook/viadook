"""Данные хода интервью: ссылка и сессии респондента, источники, события, метки, файлы записи."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    DateTime,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_col, pk, str_enum
from app.models.enums import Actor, EventType, MarkKind, SegmentStatus, Source, SourceState, TrackKind


def _interview_fk() -> ForeignKeyConstraint:
    # Составной ключ: строка не может указать на интервью другого пространства (ADR 0005)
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
    """Обязательный источник интервью и его текущее состояние (считает сервер, ADR 0008)."""

    __tablename__ = "interview_sources"
    __table_args__ = (_interview_fk(), UniqueConstraint("interview_id", "device_key", "source"))
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    device_key: Mapped[str] = mapped_column(String(16))
    source: Mapped[Source] = mapped_column(str_enum(Source))
    state: Mapped[SourceState] = mapped_column(str_enum(SourceState), default=SourceState.ABSENT)
    reason: Mapped[str | None] = mapped_column(String(32))
    # Для гашения дребезга (ADR 0008): сколько сверок подряд источник не виден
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
        UniqueConstraint("interview_id", "device_key", "role", "source", "segment_no"),
    )
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    device_key: Mapped[str] = mapped_column(String(16))
    role: Mapped[str] = mapped_column(String(16), default="respondent")  # respondent | interviewer
    source: Mapped[Source] = mapped_column(str_enum(Source))
    kind: Mapped[TrackKind] = mapped_column(str_enum(TrackKind))
    segment_no: Mapped[int] = mapped_column(Integer)
    origin: Mapped[str] = mapped_column(String(24), default="server_egress")  # server_egress | client_local (P2)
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
