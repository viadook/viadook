"""Схемы комнаты интервьюера, респондента и состояния (docs/architecture/API.md)."""

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import Field

from app.models.enums import (
    Device,
    EventType,
    InterviewStatus,
    LossReason,
    MarkKind,
    Source,
    SourceState,
)
from app.schemas.common import ApiModel


class SourceOut(ApiModel):
    device: str
    source: Source
    state: SourceState
    reason: str | None = None


class PauseOut(ApiModel):
    since: datetime | None
    lost: list[SourceOut]


class LeadOut(ApiModel):
    id: uuid.UUID
    name: str


class EventOut(ApiModel):
    seq: int
    at: datetime
    type: EventType
    actor: str
    payload: dict[str, Any]


class MarkOut(ApiModel):
    id: uuid.UUID
    kind: MarkKind
    stage_id: uuid.UUID | None
    label: str | None
    comment: str | None
    started_at: datetime
    ended_at: datetime | None


class InterviewerStateOut(ApiModel):
    interview_id: uuid.UUID
    status: InterviewStatus
    lead: LeadOut | None
    started_at: datetime | None
    ended_at: datetime | None
    server_time: datetime
    sources: list[SourceOut]
    pause: PauseOut | None
    events: list[EventOut]
    last_seq: int
    marks: list[MarkOut]


class RespondentStateOut(ApiModel):
    """Урезанное состояние для респондента (BR-21): без меток и событий."""

    status: InterviewStatus
    sources: list[SourceOut]  # только источники его устройства
    pause: PauseOut | None
    last_seq: int
    server_time: datetime


class RoomTokenOut(ApiModel):
    url: str
    token: str
    identity: str
    room: str


class MarkCreate(ApiModel):
    kind: MarkKind
    stage_id: uuid.UUID | None = None
    label: str | None = Field(default=None, max_length=300)
    comment: str | None = Field(default=None, max_length=5000)


class MarkPatch(ApiModel):
    label: str | None = Field(default=None, max_length=300)
    comment: str | None = Field(default=None, max_length=5000)


# --- респондент ---------------------------------------------------------------------------------------------------
class RespondentDeviceOut(ApiModel):
    device: str
    sources: list[Source]


class RespondentLinkInfoOut(ApiModel):
    interview_title: str
    status: InterviewStatus
    devices: list[RespondentDeviceOut]
    consent_version: str
    profile_key: str


class RespondentSessionIn(ApiModel):
    device: Device = Device.COMPUTER
    consent: bool
    consent_version: str


class RespondentSessionOut(ApiModel):
    token: str
    session_id: uuid.UUID
    device: str
    required_sources: list[Source]
    status: InterviewStatus


class SourceReportIn(ApiModel):
    source: Source
    reason: LossReason = LossReason.UNKNOWN


class MediaStateChangeIn(ApiModel):
    """Состояние микрофона участника, полученное из событий LiveKit."""

    participant: Literal["interviewer", "respondent"]
    muted: bool
