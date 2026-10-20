import uuid
from datetime import datetime
from typing import Annotated

from pydantic import Field

from app.schemas.common import ApiModel, Name200, Title300

MAX_STAGES = 50
MAX_SUBSTAGES = 50


class SubstageIn(ApiModel):
    title: Title300


class StageIn(ApiModel):
    title: Title300
    children: Annotated[list[SubstageIn], Field(max_length=MAX_SUBSTAGES, default_factory=list)]


ScriptIn = Annotated[list[StageIn], Field(max_length=MAX_STAGES)]


class ProjectCreate(ApiModel):
    client_id: uuid.UUID
    name: Name200
    description: str | None = None
    script_template: ScriptIn = Field(default_factory=list)


class ProjectPatch(ApiModel):
    name: Name200 | None = None
    description: str | None = None
    script_template: ScriptIn | None = None


class ProjectOut(ApiModel):
    id: uuid.UUID
    client_id: uuid.UUID
    client_name: str
    name: str
    description: str | None
    script_template: list[StageIn]
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None
    interviews_count: int | None = None  # только в списке
