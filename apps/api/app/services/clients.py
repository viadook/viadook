"""Клиенты (BR-5, BR-6, BR-7). Чтение и правка — все, архив — только администратор."""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.errors import ConflictError, NotFoundError
from app.deps import Principal
from app.models import Client, Interview, Project
from app.models.enums import ACTIVE_STATUSES
from app.schemas.clients import ClientCreate, ClientPatch
from app.services.access import require_admin
from app.services.pagination import paginate


async def _name_taken(
    db: AsyncSession, workspace_id: uuid.UUID, name: str, *, exclude: uuid.UUID | None = None
) -> bool:
    stmt = select(Client.id).where(
        Client.workspace_id == workspace_id, Client.archived_at.is_(None), func.lower(Client.name) == name.lower()
    )
    if exclude:
        stmt = stmt.where(Client.id != exclude)
    return await db.scalar(stmt.limit(1)) is not None


def _taken() -> ConflictError:
    return ConflictError("A client with this name already exists", code="name_taken")


async def get_client(db: AsyncSession, principal: Principal, client_id: uuid.UUID) -> Client:
    client = await db.scalar(
        select(Client).where(Client.id == client_id, Client.workspace_id == principal.workspace_id)
    )
    if client is None:
        raise NotFoundError()
    return client


async def list_clients(
    db: AsyncSession, principal: Principal, *, include_archived: bool, limit: int, cursor: str | None
) -> tuple[list[Client], str | None]:
    stmt = select(Client).where(Client.workspace_id == principal.workspace_id)
    if not include_archived:
        stmt = stmt.where(Client.archived_at.is_(None))
    rows, next_cursor = await paginate(db, stmt, Client, limit=limit, cursor=cursor)
    return [r[0] for r in rows], next_cursor


async def client_counts(
    db: AsyncSession, principal: Principal, client_ids: list[uuid.UUID]
) -> dict[uuid.UUID, tuple[int, int]]:
    """client_id -> (число неархивных проектов, число интервью). Для списка клиентов."""
    if not client_ids:
        return {}
    rows = await db.execute(
        select(Project.client_id, func.count(func.distinct(Project.id)), func.count(Interview.id))
        .select_from(Project)
        .outerjoin(
            Interview,
            (Interview.workspace_id == Project.workspace_id)
            & (Interview.project_id == Project.id)
            & Interview.archived_at.is_(None),
        )
        .where(
            Project.workspace_id == principal.workspace_id,
            Project.client_id.in_(client_ids),
            Project.archived_at.is_(None),
        )
        .group_by(Project.client_id)
    )
    return {cid: (int(p), int(i)) for cid, p, i in rows.all()}


async def create_client(db: AsyncSession, principal: Principal, data: ClientCreate) -> Client:
    if await _name_taken(db, principal.workspace_id, data.name):
        raise _taken()
    now = utcnow()
    client = Client(
        workspace_id=principal.workspace_id,
        name=data.name,
        description=data.description,
        created_by=principal.user_id,
        created_at=now,
        updated_at=now,
    )
    db.add(client)
    await db.flush()
    return client


async def update_client(db: AsyncSession, principal: Principal, client_id: uuid.UUID, data: ClientPatch) -> Client:
    client = await get_client(db, principal, client_id)
    if client.archived_at is not None:
        raise ConflictError("The client is archived", code="invalid_state")
    fields = data.model_fields_set
    if "name" in fields and data.name is not None and data.name != client.name:
        if await _name_taken(db, principal.workspace_id, data.name, exclude=client.id):
            raise _taken()
        client.name = data.name
    if "description" in fields:
        client.description = data.description
    client.updated_at = utcnow()
    return client


async def archive_client(db: AsyncSession, principal: Principal, client_id: uuid.UUID) -> Client:
    require_admin(principal)
    client = await get_client(db, principal, client_id)
    if client.archived_at is not None:
        return client
    busy = await db.scalar(
        select(Interview.id)
        .join(Project, (Project.workspace_id == Interview.workspace_id) & (Project.id == Interview.project_id))
        .where(
            Project.workspace_id == principal.workspace_id,
            Project.client_id == client.id,
            Interview.status.in_(ACTIVE_STATUSES),
        )
        .limit(1)
    )
    if busy is not None:
        raise ConflictError("The client has an interview in progress", code="interview_in_progress")
    now = utcnow()
    client.archived_at = now
    client.updated_at = now
    return client


async def unarchive_client(db: AsyncSession, principal: Principal, client_id: uuid.UUID) -> Client:
    require_admin(principal)
    client = await get_client(db, principal, client_id)
    if client.archived_at is None:
        return client
    if await _name_taken(db, principal.workspace_id, client.name, exclude=client.id):
        raise _taken()
    client.archived_at = None
    client.updated_at = utcnow()
    return client
