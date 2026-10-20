import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from app.models.enums import Role
from app.schemas.common import ApiModel


class ClientRef(ApiModel):
    id: uuid.UUID
    name: str


class MemberOut(ApiModel):
    user_id: uuid.UUID
    email: str
    display_name: str
    role: Role
    joined_at: datetime
    # Клиенты, к которым назначен интервьюер (у администратора пусто: он видит всех)
    clients: list[ClientRef] = Field(default_factory=list)
    must_change_password: bool = False


class MemberCreate(ApiModel):
    # Не EmailStr: рабочие адреса вроде demo.local не проходят проверку формата, а письмо мы не отправляем
    email: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=3, max_length=320, pattern=r"^[^@\s]+@[^@\s]+$")
    ]
    display_name: str = Field(min_length=1, max_length=200)
    role: Role = Role.RESEARCHER
    client_ids: list[uuid.UUID] = Field(default_factory=list)


class MemberCreated(MemberOut):
    """Ответ на создание: временный пароль показывается только здесь."""

    temporary_password: str


class TemporaryPassword(ApiModel):
    temporary_password: str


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
