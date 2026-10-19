import uuid
from typing import Annotated

from fastapi import APIRouter, Query

from app.deps import CurrentPrincipal, DbSession
from app.schemas.clients import ClientCreate, ClientOut, ClientPatch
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
    return Page[ClientOut](items=[ClientOut.model_validate(c) for c in items], next_cursor=next_cursor)


@router.post("", response_model=ClientOut, status_code=201)
async def create_client(body: ClientCreate, principal: CurrentPrincipal, db: DbSession):
    return await service.create_client(db, principal, body)


@router.get("/{client_id}", response_model=ClientOut)
async def get_client(client_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.get_client(db, principal, client_id)


@router.patch("/{client_id}", response_model=ClientOut)
async def update_client(client_id: uuid.UUID, body: ClientPatch, principal: CurrentPrincipal, db: DbSession):
    return await service.update_client(db, principal, client_id, body)


@router.post("/{client_id}/archive", response_model=ClientOut)
async def archive_client(client_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.archive_client(db, principal, client_id)


@router.post("/{client_id}/unarchive", response_model=ClientOut)
async def unarchive_client(client_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.unarchive_client(db, principal, client_id)
