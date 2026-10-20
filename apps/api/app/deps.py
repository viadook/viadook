"""Зависимости FastAPI: сессия БД и текущий пользователь (Principal).

Права проверяются в сервисах, а не здесь: тут только «кто ты» и защита от CSRF (ADR 0005, 0006).
"""

import hmac
import uuid
from dataclasses import dataclass
from datetime import timedelta
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import Settings, get_settings
from app.core.db import get_session
from app.core.errors import ForbiddenError, UnauthorizedError
from app.core.security import hash_token
from app.models import AuthSession, ClientMember, Membership, User
from app.models.enums import Role

# scope="function": коммит транзакции происходит до отправки ответа, чтобы следующий запрос клиента видел изменения
DbSession = Annotated[AsyncSession, Depends(get_session, scope="function")]
AppSettings = Annotated[Settings, Depends(get_settings)]

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
# До смены временного пароля доступны только эти запросы
PASSWORD_CHANGE_PATHS = ("/auth/me", "/auth/change-password", "/auth/logout")


@dataclass(frozen=True)
class Principal:
    """Кто делает запрос. workspace_id берётся только отсюда — никогда из запроса клиента."""

    user_id: uuid.UUID
    workspace_id: uuid.UUID
    role: Role
    display_name: str
    email: str
    session_id: uuid.UUID
    csrf_token: str
    # Клиенты, к которым есть доступ; None — ко всем клиентам пространства (администратор)
    client_ids: frozenset[uuid.UUID] | None = None
    must_change_password: bool = False

    @property
    def is_admin(self) -> bool:
        return self.role == Role.ADMIN


async def get_principal(request: Request, db: DbSession, settings: AppSettings) -> Principal:
    token = request.cookies.get(settings.session_cookie_name)
    if not token:
        raise UnauthorizedError()
    now = utcnow()
    row = (
        await db.execute(
            select(AuthSession, User, Membership)
            .join(User, User.id == AuthSession.user_id)
            .join(
                Membership,
                (Membership.user_id == AuthSession.user_id) & (Membership.workspace_id == AuthSession.workspace_id),
            )
            .where(
                AuthSession.token_hash == hash_token(token),
                AuthSession.revoked_at.is_(None),
                AuthSession.expires_at > now,
                User.disabled_at.is_(None),
                Membership.removed_at.is_(None),
            )
        )
    ).first()
    if row is None:
        raise UnauthorizedError()
    session, user, membership = row

    if request.method in UNSAFE_METHODS:
        _check_csrf(request, session.csrf_token, settings)

    # Скользящее продление: не чаще раза в сутки
    ttl = timedelta(days=settings.session_ttl_days)
    if session.expires_at - now < ttl - timedelta(days=1):
        session.expires_at = now + ttl

    if user.must_change_password and not request.url.path.endswith(PASSWORD_CHANGE_PATHS):
        raise ForbiddenError("The password must be changed first", code="password_change_required")

    client_ids: frozenset[uuid.UUID] | None = None
    if membership.role != Role.ADMIN:
        rows = await db.scalars(
            select(ClientMember.client_id).where(
                ClientMember.user_id == user.id, ClientMember.workspace_id == session.workspace_id
            )
        )
        client_ids = frozenset(rows.all())

    return Principal(
        user_id=user.id,
        workspace_id=session.workspace_id,
        role=membership.role,
        display_name=user.display_name,
        email=user.email,
        session_id=session.id,
        csrf_token=session.csrf_token,
        client_ids=client_ids,
        must_change_password=user.must_change_password,
    )


def _check_csrf(request: Request, expected: str, settings: Settings) -> None:
    origin = request.headers.get("origin")
    if origin and origin not in settings.allowed_origins:
        raise ForbiddenError("Origin is not allowed", code="csrf_origin")
    header = request.headers.get("x-csrf-token", "")
    if not hmac.compare_digest(header, expected):
        raise ForbiddenError("CSRF token is missing or invalid", code="csrf_invalid")


CurrentPrincipal = Annotated[Principal, Depends(get_principal)]
