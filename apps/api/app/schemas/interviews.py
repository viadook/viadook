import uuid
from datetime import datetime

from pydantic import Field

from app.models.enums import Device, InterviewStatus, Source
from app.schemas.common import ApiModel, Title300
from app.schemas.projects import ScriptIn


class DeviceSourcesOut(ApiModel):
    device: Device
    sources: list[Source]


class DeviceProfileOut(ApiModel):
    key: str
    title: str
    available: bool
    devices: list[DeviceSourcesOut]


class InterviewCreate(ApiModel):
    project_id: uuid.UUID
    title: Title300
    device_profile_key: str = Field(min_length=1, max_length=64)


class InterviewPatch(ApiModel):
    title: Title300 | None = None
    stages: ScriptIn | None = None


class RefOut(ApiModel):
    id: uuid.UUID
    name: str


class LeadOut(ApiModel):
    id: uuid.UUID
    display_name: str


class InterviewItem(ApiModel):
    id: uuid.UUID
    title: str
    status: InterviewStatus
    client: RefOut
    project: RefOut
    device_profile_key: str
    lead: LeadOut | None
    created_at: datetime
    opened_at: datetime | None
    started_at: datetime | None
    ended_at: datetime | None
    archived_at: datetime | None


class InterviewSummary(ApiModel):
    """Счётчики для вкладок списка интервью (без архивных)."""

    active: int  # waiting + running + paused
    planned: int
    finished: int


class SubstageOut(ApiModel):
    id: uuid.UUID
    title: str
    position: int


class StageOut(SubstageOut):
    children: list[SubstageOut]


class RespondentLinkInfo(ApiModel):
    """Состояние ссылки без самого токена."""

    created_at: datetime
    expires_at: datetime
    expired: bool


class InterviewDetail(InterviewItem):
    required_sources: dict
    stages: list[StageOut]
    respondent_link: RespondentLinkInfo | None


class RespondentLinkIssued(ApiModel):
    """Токен виден только в этом ответе."""

    token: str
    url: str
    expires_at: datetime
