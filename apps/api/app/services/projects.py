"""Проекты и шаблон сценария (BR-5…BR-9)."""

import uuid

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.errors import ConflictError, NotFoundError
from app.deps import Principal
from app.models import Client, Interview, Project
from app.models.enums import ACTIVE_STATUSES
from app.schemas.projects import ProjectCreate, ProjectOut, ProjectPatch, StageIn
from app.services.access import client_scope, ensure_client_visible, require_admin
from app.services.pagination import paginate


def project_out(project: Project, client: Client) -> ProjectOut:
    return ProjectOut(
        id=project.id,
        client_id=project.client_id,
        client_name=client.name,
        name=project.name,
        description=project.description,
        script_template=[StageIn.model_validate(s) for s in project.script_template or []],
        created_at=project.created_at,
        updated_at=project.updated_at,
        archived_at=project.archived_at,
    )


def _dump_script(script: list[StageIn]) -> list[dict]:
    return [s.model_dump(mode="json") for s in script]


async def _name_taken(
    db: AsyncSession, workspace_id: uuid.UUID, client_id: uuid.UUID, name: str, *, exclude: uuid.UUID | None = None
) -> bool:
    stmt = select(Project.id).where(
        Project.workspace_id == workspace_id,
        Project.client_id == client_id,
        Project.archived_at.is_(None),
        func.lower(Project.name) == name.lower(),
    )
    if exclude:
        stmt = stmt.where(Project.id != exclude)
    return await db.scalar(stmt.limit(1)) is not None


def _taken() -> ConflictError:
    return ConflictError("A project with this name already exists in the client", code="name_taken")


async def _get(db: AsyncSession, principal: Principal, project_id: uuid.UUID) -> tuple[Project, Client]:
    row = (
        await db.execute(
            select(Project, Client)
            .join(Client, (Client.workspace_id == Project.workspace_id) & (Client.id == Project.client_id))
            .where(Project.id == project_id, Project.workspace_id == principal.workspace_id)
        )
    ).first()
    if row is None:
        raise NotFoundError()
    ensure_client_visible(principal, row[1].id)
    return row[0], row[1]


async def get_project(db: AsyncSession, principal: Principal, project_id: uuid.UUID) -> ProjectOut:
    project, client = await _get(db, principal, project_id)
    return project_out(project, client)


async def list_projects(
    db: AsyncSession,
    principal: Principal,
    *,
    client_id: uuid.UUID | None,
    include_archived: bool,
    limit: int,
    cursor: str | None,
) -> tuple[list[ProjectOut], str | None]:
    stmt = (
        select(Project, Client)
        .join(Client, (Client.workspace_id == Project.workspace_id) & (Client.id == Project.client_id))
        .where(Project.workspace_id == principal.workspace_id, client_scope(principal, Project.client_id))
    )
    if client_id:
        stmt = stmt.where(Project.client_id == client_id)
    if not include_archived:
        stmt = stmt.where(Project.archived_at.is_(None), Client.archived_at.is_(None))
    rows, next_cursor = await paginate(db, stmt, Project, limit=limit, cursor=cursor)
    counts: dict[uuid.UUID, int] = {}
    if rows:
        counted = await db.execute(
            select(Interview.project_id, func.count(Interview.id))
            .where(
                Interview.workspace_id == principal.workspace_id,
                Interview.project_id.in_([p.id for p, _ in rows]),
                Interview.archived_at.is_(None),
            )
            .group_by(Interview.project_id)
        )
        counts = {pid: int(n) for pid, n in counted.all()}
    items = []
    for p, c in rows:
        out = project_out(p, c)
        out.interviews_count = counts.get(p.id, 0)
        items.append(out)
    return items, next_cursor


async def create_project(db: AsyncSession, principal: Principal, data: ProjectCreate) -> ProjectOut:
    client = await db.scalar(
        select(Client).where(Client.id == data.client_id, Client.workspace_id == principal.workspace_id)
    )
    if client is None:
        raise NotFoundError()
    ensure_client_visible(principal, client.id)
    if client.archived_at is not None:
        raise ConflictError("The client is archived", code="invalid_state")
    if await _name_taken(db, principal.workspace_id, client.id, data.name):
        raise _taken()
    now = utcnow()
    project = Project(
        workspace_id=principal.workspace_id,
        client_id=client.id,
        name=data.name,
        description=data.description,
        script_template=_dump_script(data.script_template),
        created_by=principal.user_id,
        created_at=now,
        updated_at=now,
    )
    db.add(project)
    await db.flush()
    return project_out(project, client)


async def update_project(
    db: AsyncSession, principal: Principal, project_id: uuid.UUID, data: ProjectPatch
) -> ProjectOut:
    project, client = await _get(db, principal, project_id)
    if project.archived_at is not None:
        raise ConflictError("The project is archived", code="invalid_state")
    fields = data.model_fields_set
    if "name" in fields and data.name is not None and data.name != project.name:
        if await _name_taken(db, principal.workspace_id, project.client_id, data.name, exclude=project.id):
            raise _taken()
        project.name = data.name
    if "description" in fields:
        project.description = data.description
    if "script_template" in fields and data.script_template is not None:
        project.script_template = _dump_script(data.script_template)  # новое значение: JSON-колонка не видит мутаций
    project.updated_at = utcnow()
    return project_out(project, client)


async def archive_project(db: AsyncSession, principal: Principal, project_id: uuid.UUID) -> ProjectOut:
    require_admin(principal)
    project, client = await _get(db, principal, project_id)
    if project.archived_at is not None:
        return project_out(project, client)
    busy = await db.scalar(
        select(Interview.id)
        .where(
            Interview.workspace_id == principal.workspace_id,
            Interview.project_id == project.id,
            Interview.status.in_(ACTIVE_STATUSES),
        )
        .limit(1)
    )
    if busy is not None:
        raise ConflictError("The project has an interview in progress", code="interview_in_progress")
    now = utcnow()
    project.archived_at = now
    project.updated_at = now
    return project_out(project, client)


async def unarchive_project(db: AsyncSession, principal: Principal, project_id: uuid.UUID) -> ProjectOut:
    require_admin(principal)
    project, client = await _get(db, principal, project_id)
    if project.archived_at is None:
        return project_out(project, client)
    if client.archived_at is not None:
        raise ConflictError("The client is archived", code="invalid_state")
    if await _name_taken(db, principal.workspace_id, project.client_id, project.name, exclude=project.id):
        raise _taken()
    project.archived_at = None
    project.updated_at = utcnow()
    return project_out(project, client)
