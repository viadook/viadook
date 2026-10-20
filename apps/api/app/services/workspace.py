"""Участники и приглашения пространства (BR-2, BR-3, BR-4). Всё — только для администратора."""

import uuid
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import Settings
from app.core.errors import ConflictError, NotFoundError
from app.core.security import hash_password, hash_token, new_token, temporary_password
from app.deps import Principal
from app.models import AuthSession, Client, ClientMember, Membership, User, WorkspaceInvite
from app.models.enums import Role
from app.schemas.workspace import (
    ClientRef,
    InviteCreated,
    InviteOut,
    MemberCreate,
    MemberCreated,
    MemberOut,
    TemporaryPassword,
)
from app.services.access import require_admin


def _member_out(membership: Membership, user: User, clients: list[ClientRef] | None = None) -> MemberOut:
    return MemberOut(
        user_id=user.id,
        email=user.email,
        display_name=user.display_name,
        role=membership.role,
        joined_at=membership.created_at,
        clients=clients or [],
        must_change_password=user.must_change_password,
    )


async def _clients_of(
    db: AsyncSession, workspace_id: uuid.UUID, user_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[ClientRef]]:
    if not user_ids:
        return {}
    rows = await db.execute(
        select(ClientMember.user_id, Client.id, Client.name)
        .join(Client, (Client.workspace_id == ClientMember.workspace_id) & (Client.id == ClientMember.client_id))
        .where(
            ClientMember.workspace_id == workspace_id,
            ClientMember.user_id.in_(user_ids),
            Client.archived_at.is_(None),
        )
        .order_by(Client.name)
    )
    result: dict[uuid.UUID, list[ClientRef]] = {}
    for user_id, client_id, name in rows.all():
        result.setdefault(user_id, []).append(ClientRef(id=client_id, name=name))
    return result


async def list_members(db: AsyncSession, principal: Principal) -> list[MemberOut]:
    require_admin(principal)
    rows = await db.execute(
        select(Membership, User)
        .join(User, User.id == Membership.user_id)
        .where(Membership.workspace_id == principal.workspace_id, Membership.removed_at.is_(None))
        .order_by(Membership.created_at, Membership.id)
    )
    pairs = rows.all()
    clients = await _clients_of(db, principal.workspace_id, [u.id for _, u in pairs])
    return [_member_out(m, u, clients.get(u.id)) for m, u in pairs]


async def create_member(db: AsyncSession, principal: Principal, data: MemberCreate) -> MemberCreated:
    """Администратор заводит интервьюера сам: почта, имя, клиенты и временный пароль (ADR 0016)."""
    require_admin(principal)
    email = data.email.strip().lower()
    if await db.scalar(select(User.id).where(User.email == email)):
        raise ConflictError("A user with this email already exists", code="email_taken")
    client_ids = list(dict.fromkeys(data.client_ids))
    if client_ids:
        found = await db.scalars(
            select(Client.id).where(Client.workspace_id == principal.workspace_id, Client.id.in_(client_ids))
        )
        if set(found.all()) != set(client_ids):
            raise NotFoundError("Client not found", code="client_not_found")
    password = temporary_password()
    user = User(
        email=email,
        password_hash=hash_password(password),
        display_name=data.display_name.strip(),
        must_change_password=True,
    )
    db.add(user)
    await db.flush()
    membership = Membership(workspace_id=principal.workspace_id, user_id=user.id, role=data.role)
    db.add(membership)
    if data.role != Role.ADMIN:
        for client_id in client_ids:
            db.add(ClientMember(workspace_id=principal.workspace_id, client_id=client_id, user_id=user.id))
    await db.flush()
    clients = await _clients_of(db, principal.workspace_id, [user.id])
    return MemberCreated(
        **_member_out(membership, user, clients.get(user.id)).model_dump(), temporary_password=password
    )


async def reset_password(db: AsyncSession, principal: Principal, user_id: uuid.UUID) -> TemporaryPassword:
    """Новый временный пароль: прежний перестаёт работать, все сессии человека завершаются."""
    require_admin(principal)
    if user_id == principal.user_id:
        raise ConflictError("Use the password change form for your own account", code="cannot_reset_self")
    _, user = await _get_member(db, principal, user_id)
    password = temporary_password()
    user.password_hash = hash_password(password)
    user.must_change_password = True
    now = utcnow()
    sessions = await db.execute(
        select(AuthSession).where(AuthSession.user_id == user_id, AuthSession.revoked_at.is_(None))
    )
    for session in sessions.scalars():
        session.revoked_at = now
    return TemporaryPassword(temporary_password=password)


async def _lock_admins(db: AsyncSession, workspace_id: uuid.UUID) -> list[Membership]:
    """Блокирует строки администраторов, чтобы два параллельных запроса не убрали последнего (BR-4)."""
    result = await db.execute(
        select(Membership)
        .where(Membership.workspace_id == workspace_id, Membership.removed_at.is_(None), Membership.role == Role.ADMIN)
        .with_for_update()
    )
    return list(result.scalars().all())


async def _get_member(db: AsyncSession, principal: Principal, user_id: uuid.UUID) -> tuple[Membership, User]:
    row = (
        await db.execute(
            select(Membership, User)
            .join(User, User.id == Membership.user_id)
            .where(
                Membership.workspace_id == principal.workspace_id,
                Membership.user_id == user_id,
                Membership.removed_at.is_(None),
            )
        )
    ).first()
    if row is None:
        raise NotFoundError()
    return row[0], row[1]


async def change_role(db: AsyncSession, principal: Principal, user_id: uuid.UUID, role: Role) -> MemberOut:
    require_admin(principal)
    admins = await _lock_admins(db, principal.workspace_id)
    membership, user = await _get_member(db, principal, user_id)
    if membership.role == Role.ADMIN and role != Role.ADMIN and len(admins) <= 1:
        raise ConflictError("The workspace must keep at least one administrator", code="last_admin")
    membership.role = role
    return _member_out(membership, user)


async def remove_member(db: AsyncSession, principal: Principal, user_id: uuid.UUID) -> None:
    require_admin(principal)
    admins = await _lock_admins(db, principal.workspace_id)
    membership, _ = await _get_member(db, principal, user_id)
    if membership.role == Role.ADMIN and len(admins) <= 1:
        raise ConflictError("The workspace must keep at least one administrator", code="last_admin")
    if user_id == principal.user_id:
        raise ConflictError("You cannot remove yourself from the workspace", code="cannot_remove_self")
    now = utcnow()
    membership.removed_at = now
    sessions = await db.execute(
        select(AuthSession).where(
            AuthSession.user_id == user_id,
            AuthSession.workspace_id == principal.workspace_id,
            AuthSession.revoked_at.is_(None),
        )
    )
    for session in sessions.scalars():
        session.revoked_at = now


def _invite_out(invite: WorkspaceInvite, now) -> InviteOut:
    if invite.accepted_at:
        status = "accepted"
    elif invite.expires_at <= now:
        status = "expired"
    else:
        status = "pending"
    return InviteOut(
        id=invite.id,
        role=invite.role,
        status=status,
        created_at=invite.created_at,
        expires_at=invite.expires_at,
    )


async def list_invites(db: AsyncSession, principal: Principal) -> list[InviteOut]:
    """Отозванные приглашения в список не попадают."""
    require_admin(principal)
    now = utcnow()
    rows = await db.scalars(
        select(WorkspaceInvite)
        .where(WorkspaceInvite.workspace_id == principal.workspace_id, WorkspaceInvite.revoked_at.is_(None))
        .order_by(WorkspaceInvite.created_at.desc(), WorkspaceInvite.id.desc())
        .limit(200)
    )
    return [_invite_out(i, now) for i in rows]


async def create_invite(db: AsyncSession, settings: Settings, principal: Principal, role: Role) -> InviteCreated:
    require_admin(principal)
    now = utcnow()
    token = new_token()
    invite = WorkspaceInvite(
        workspace_id=principal.workspace_id,
        token_hash=hash_token(token),
        role=role,
        created_by=principal.user_id,
        created_at=now,
        expires_at=now + timedelta(days=settings.invite_ttl_days),
    )
    db.add(invite)
    await db.flush()
    base = _invite_out(invite, now)
    return InviteCreated(**base.model_dump(), token=token, url=f"{settings.web_base_url.rstrip('/')}/invite/{token}")


async def revoke_invite(db: AsyncSession, principal: Principal, invite_id: uuid.UUID) -> None:
    require_admin(principal)
    invite = await db.scalar(
        select(WorkspaceInvite).where(
            WorkspaceInvite.id == invite_id, WorkspaceInvite.workspace_id == principal.workspace_id
        )
    )
    if invite is None:
        raise NotFoundError()
    if invite.accepted_at:
        raise ConflictError("The invite has already been accepted", code="invalid_state")
    if invite.revoked_at is None:
        invite.revoked_at = utcnow()
