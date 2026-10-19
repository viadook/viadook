import uuid
from typing import Annotated

from fastapi import APIRouter, Query

from app.deps import CurrentPrincipal, DbSession
from app.schemas.common import Page
from app.schemas.projects import ProjectCreate, ProjectOut, ProjectPatch
from app.services import projects as service
from app.services.pagination import DEFAULT_LIMIT, MAX_LIMIT

router = APIRouter(prefix="/projects", tags=["projects"])


@router.get("", response_model=Page[ProjectOut])
async def list_projects(
    principal: CurrentPrincipal,
    db: DbSession,
    client_id: uuid.UUID | None = None,
    include_archived: bool = False,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_LIMIT,
    cursor: str | None = None,
):
    items, next_cursor = await service.list_projects(
        db, principal, client_id=client_id, include_archived=include_archived, limit=limit, cursor=cursor
    )
    return Page[ProjectOut](items=items, next_cursor=next_cursor)


@router.post("", response_model=ProjectOut, status_code=201)
async def create_project(body: ProjectCreate, principal: CurrentPrincipal, db: DbSession):
    return await service.create_project(db, principal, body)


@router.get("/{project_id}", response_model=ProjectOut)
async def get_project(project_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.get_project(db, principal, project_id)


@router.patch("/{project_id}", response_model=ProjectOut)
async def update_project(project_id: uuid.UUID, body: ProjectPatch, principal: CurrentPrincipal, db: DbSession):
    return await service.update_project(db, principal, project_id, body)


@router.post("/{project_id}/archive", response_model=ProjectOut)
async def archive_project(project_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.archive_project(db, principal, project_id)


@router.post("/{project_id}/unarchive", response_model=ProjectOut)
async def unarchive_project(project_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.unarchive_project(db, principal, project_id)
