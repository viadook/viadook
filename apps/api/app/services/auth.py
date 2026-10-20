"""Вход, выход, приглашения коллег (ADR 0006, BR-3, BR-29, BR-30)."""

import uuid
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import Settings
from app.core.errors import ConflictError, NotFoundError, TooManyAttempts
from app.core.security import hash_password, hash_token, new_token, verify_password
from app.deps import Principal
from app.models import AuthSession, LoginAttempt, Membership, User, Workspace, WorkspaceInvite
from app.models.enums import Role

# Заглушка для выравнивания времени ответа, когда пользователя с такой почтой нет
_DUMMY_HASH = hash_password("not-a-real-password")


@dataclass
class LoginResult:
    token: str
    session: AuthSession
    user: User
    workspace: Workspace
    role: Role


async def _start_session(
    db: AsyncSession, settings: Settings, user: User, workspace_id: uuid.UUID, user_agent: str | None
) -> tuple[str, AuthSession]:
    token = new_token()
    now = utcnow()
    session = AuthSession(
        token_hash=hash_token(token),
        user_id=user.id,
        workspace_id=workspace_id,
        csrf_token=new_token(24),
        created_at=now,
        expires_at=now + timedelta(days=settings.session_ttl_days),
        user_agent=(user_agent or "")[:300] or None,
    )
    db.add(session)
    await db.flush()
    return token, session


async def login(
    db: AsyncSession, settings: Settings, *, email: str, password: str, ip: str, user_agent: str | None
) -> LoginResult | None:
    """None = неверные данные (попытка записана). TooManyAttempts — лимит исчерпан (BR-29).

    Неудача возвращается, а не бросается: исключение откатило бы транзакцию вместе с записью попытки.
    """
    email = email.strip().lower()
    now = utcnow()
    window_start = now - timedelta(minutes=settings.login_window_minutes)
    failures = await db.scalar(
        select(func.count())
        .select_from(LoginAttempt)
        .where(
            LoginAttempt.email == email,
            LoginAttempt.ip == ip,
            LoginAttempt.success.is_(False),
            LoginAttempt.at > window_start,
        )
    )
    if (failures or 0) >= settings.login_max_failures:
        raise TooManyAttempts("Too many failed login attempts, try again later")

    user = await db.scalar(select(User).where(User.email == email, User.disabled_at.is_(None)))
    ok = verify_password(user.password_hash if user else _DUMMY_HASH, password) and user is not None
    membership = None
    if ok and user:
        membership = (
            (
                await db.execute(
                    select(Membership)
                    .where(Membership.user_id == user.id, Membership.removed_at.is_(None))
                    .order_by(Membership.created_at)
                )
            )
            .scalars()
            .first()
        )
        ok = membership is not None
    db.add(LoginAttempt(email=email, ip=ip, at=now, success=ok))
    if not ok or user is None or membership is None:
        await db.flush()
        return None

    token, session = await _start_session(db, settings, user, membership.workspace_id, user_agent)
    workspace = await db.get(Workspace, membership.workspace_id)
    assert workspace is not None
    return LoginResult(token, session, user, workspace, membership.role)


async def change_password(db: AsyncSession, principal: Principal, *, current: str, new: str) -> None:
    """Смена своего пароля. Другие сессии человека завершаются, текущая остаётся."""
    user = await db.get(User, principal.user_id)
    assert user is not None
    if not verify_password(user.password_hash, current):
        raise ConflictError("The current password is wrong", code="wrong_password")
    if current == new:
        raise ConflictError("The new password must differ from the current one", code="same_password")
    user.password_hash = hash_password(new)
    user.must_change_password = False
    now = utcnow()
    others = await db.execute(
        select(AuthSession).where(
            AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None), AuthSession.id != principal.session_id
        )
    )
    for session in others.scalars():
        session.revoked_at = now


async def logout(db: AsyncSession, principal: Principal) -> None:
    session = await db.get(AuthSession, principal.session_id)
    if session and session.revoked_at is None:
        session.revoked_at = utcnow()


async def get_workspace(db: AsyncSession, principal: Principal) -> Workspace:
    workspace = await db.get(Workspace, principal.workspace_id)
    if workspace is None:
        raise NotFoundError()
    return workspace


async def _valid_invite(db: AsyncSession, token: str) -> WorkspaceInvite:
    invite = await db.scalar(select(WorkspaceInvite).where(WorkspaceInvite.token_hash == hash_token(token)))
    now = utcnow()
    if invite is None or invite.revoked_at or invite.accepted_at or invite.expires_at <= now:
        raise NotFoundError("Invite is invalid or expired", code="invite_invalid")
    return invite


async def describe_invite(db: AsyncSession, token: str) -> tuple[Workspace, WorkspaceInvite]:
    invite = await _valid_invite(db, token)
    workspace = await db.get(Workspace, invite.workspace_id)
    assert workspace is not None
    return workspace, invite


async def accept_invite(
    db: AsyncSession,
    settings: Settings,
    *,
    token: str,
    email: str,
    password: str,
    display_name: str,
    user_agent: str | None,
) -> LoginResult:
    invite = await _valid_invite(db, token)
    email = email.strip().lower()
    if await db.scalar(select(User.id).where(User.email == email)):
        raise ConflictError("A user with this email already exists", code="email_taken")
    user = User(email=email, password_hash=hash_password(password), display_name=display_name.strip())
    db.add(user)
    await db.flush()
    db.add(Membership(workspace_id=invite.workspace_id, user_id=user.id, role=invite.role))
    invite.accepted_at = utcnow()
    invite.accepted_by = user.id
    workspace = await db.get(Workspace, invite.workspace_id)
    assert workspace is not None
    raw, session = await _start_session(db, settings, user, invite.workspace_id, user_agent)
    return LoginResult(raw, session, user, workspace, invite.role)
