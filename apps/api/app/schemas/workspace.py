import uuid
from datetime import datetime
from typing import Literal

from app.models.enums import Role
from app.schemas.common import ApiModel


class MemberOut(ApiModel):
    user_id: uuid.UUID
    email: str
    display_name: str
    role: Role
    joined_at: datetime


class MemberPatch(ApiModel):
    role: Role


class InviteCreate(ApiModel):
    role: Role


class InviteOut(ApiModel):
    id: uuid.UUID
    role: Role
    status: Literal["pending", "accepted", "expired"]
    created_at: datetime
    expires_at: datetime


class InviteCreated(InviteOut):
    """Ответ на создание: токен и ссылка показываются только здесь."""

    token: str
    url: str
