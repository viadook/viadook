import uuid
from typing import Annotated

from fastapi import APIRouter, Query

from app.deps import CurrentPrincipal, DbSession
from app.schemas.clients import ClientCreate, ClientMemberOut, ClientOut, ClientPatch, ClientTeamIn
from app.schemas.common import Page
from app.services import clients as service
from app.services.pagination import DEFAULT_LIMIT, MAX_LIMIT

router = APIRouter(prefix="/clients", tags=["clients"])


@router.get("", response_model=Page[ClientOut])
async def list_clients(
    principal: CurrentPrincipal,
    db: DbSession,
    include_archived: bool = False,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_LIMIT,
    cursor: str | None = None,
):
    items, next_cursor = await service.list_clients(
        db, principal, include_archived=include_archived, limit=limit, cursor=cursor
    )
    counts = await service.client_counts(db, principal, [c.id for c in items])
    out = []
    for c in items:
        projects, interviews = counts.get(c.id, (0, 0))
        item = ClientOut.model_validate(c)
        item.projects_count, item.interviews_count = projects, interviews
        out.append(item)
    return Page[ClientOut](items=out, next_cursor=next_cursor)


@router.post("", response_model=ClientOut, status_code=201)
async def create_client(body: ClientCreate, principal: CurrentPrincipal, db: DbSession):
    return await service.create_client(db, principal, body)


@router.get("/{client_id}", response_model=ClientOut)
async def get_client(client_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.get_client(db, principal, client_id)


@router.patch("/{client_id}", response_model=ClientOut)
async def update_client(client_id: uuid.UUID, body: ClientPatch, principal: CurrentPrincipal, db: DbSession):
    return await service.update_client(db, principal, client_id, body)


@router.get("/{client_id}/members", response_model=list[ClientMemberOut])
async def list_team(client_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.list_team(db, principal, client_id)


@router.put("/{client_id}/members", response_model=list[ClientMemberOut])
async def set_team(client_id: uuid.UUID, body: ClientTeamIn, principal: CurrentPrincipal, db: DbSession):
    return await service.set_team(db, principal, client_id, body.user_ids)


@router.post("/{client_id}/archive", response_model=ClientOut)
async def archive_client(client_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.archive_client(db, principal, client_id)


@router.post("/{client_id}/unarchive", response_model=ClientOut)
async def unarchive_client(client_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.unarchive_client(db, principal, client_id)
