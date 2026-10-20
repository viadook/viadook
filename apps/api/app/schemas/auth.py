import uuid

from pydantic import EmailStr, Field

from app.models.enums import Role
from app.schemas.common import ApiModel


class LoginRequest(ApiModel):
    # Не EmailStr: проверка формата отвергает служебные домены вроде demo.local, а неверная почта и так даёт 401
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=200)


class UserOut(ApiModel):
    id: uuid.UUID
    email: str
    display_name: str


class WorkspaceOut(ApiModel):
    id: uuid.UUID
    name: str


class MeOut(ApiModel):
    user: UserOut
    workspace: WorkspaceOut
    role: Role
    csrf_token: str
    # Администратор выдал временный пароль: нужно задать свой
    must_change_password: bool = False


class InviteInfo(ApiModel):
    workspace_name: str
    role: Role


class ChangePasswordRequest(ApiModel):
    current_password: str = Field(min_length=1, max_length=200)
    new_password: str = Field(min_length=10, max_length=200)


class AcceptInviteRequest(ApiModel):
    token: str
    email: EmailStr
    password: str = Field(min_length=10, max_length=200)
    display_name: str = Field(min_length=1, max_length=200)
