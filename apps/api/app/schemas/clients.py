import uuid
from datetime import datetime

from app.schemas.common import ApiModel, Name200


class ClientCreate(ApiModel):
    name: Name200
    description: str | None = None


class ClientPatch(ApiModel):
    name: Name200 | None = None
    description: str | None = None


class ClientOut(ApiModel):
    id: uuid.UUID
    name: str
    description: str | None
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None
    # Счётчики заполняются только в списке (иначе None)
    projects_count: int | None = None
    interviews_count: int | None = None
