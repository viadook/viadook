"""Интервью: список, создание (снимок профиля и копия сценария), правка в `planned`, архив, ссылка респондента.

Статус интервью здесь не меняется (кроме начального `planned`): переходы — только `services/interview_state.py`.
"""

import uuid
from datetime import timedelta

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import Settings
from app.core.errors import ConflictError, NotFoundError, ValidationFailed
from app.core.security import hash_token, new_token
from app.deps import Principal
from app.models import Client, Interview, InterviewSource, InterviewStage, Project, RespondentLink, User
from app.models.enums import ACTIVE_STATUSES, InterviewStatus, Source, SourceState
from app.schemas.interviews import (
    DeviceProfileOut,
    DeviceSourcesOut,
    InterviewCreate,
    InterviewDetail,
    InterviewItem,
    InterviewPatch,
    InterviewSummary,
    LeadOut,
    RefOut,
    RespondentLinkInfo,
    RespondentLinkIssued,
    StageOut,
    SubstageOut,
)
from app.schemas.projects import StageIn
from app.services import device_profiles
from app.services.access import client_scope, ensure_client_visible, require_admin
from app.services.pagination import paginate


def list_device_profiles() -> list[DeviceProfileOut]:
    return [
        DeviceProfileOut(
            key=p.key,
            title=p.title,
            available=p.available,
            devices=[DeviceSourcesOut(device=d.device, sources=list(d.sources)) for d in p.devices],
        )
        for p in device_profiles.CATALOG
    ]


def _item_fields(interview: Interview, project: Project, client: Client, lead: User | None) -> dict:
    return {
        "id": interview.id,
        "title": interview.title,
        "status": interview.status,
        "client": RefOut(id=client.id, name=client.name),
        "project": RefOut(id=project.id, name=project.name),
        "device_profile_key": interview.device_profile_key,
        "lead": LeadOut(id=lead.id, display_name=lead.display_name)
        if lead is not None and interview.status in ACTIVE_STATUSES
        else None,
        "created_at": interview.created_at,
        "opened_at": interview.opened_at,
        "started_at": interview.started_at,
        "ended_at": interview.ended_at,
        "archived_at": interview.archived_at,
    }


def _joined(principal: Principal):
    return (
        select(Interview, Project, Client, User)
        .join(Project, (Project.workspace_id == Interview.workspace_id) & (Project.id == Interview.project_id))
        .join(Client, (Client.workspace_id == Project.workspace_id) & (Client.id == Project.client_id))
        .outerjoin(User, User.id == Interview.lead_user_id)
        .where(Interview.workspace_id == principal.workspace_id, client_scope(principal, Project.client_id))
    )


async def list_interviews(
    db: AsyncSession,
    principal: Principal,
    *,
    project_id: uuid.UUID | None,
    client_id: uuid.UUID | None,
    status: list[InterviewStatus] | None,
    q: str | None,
    include_archived: bool,
    limit: int,
    cursor: str | None,
) -> tuple[list[InterviewItem], str | None]:
    stmt = _joined(principal)
    if project_id:
        stmt = stmt.where(Interview.project_id == project_id)
    if client_id:
        stmt = stmt.where(Project.client_id == client_id)
    if status:
        stmt = stmt.where(Interview.status.in_(status))
    if q and q.strip():
        # Поиск по названию интервью, клиента и проекта; спецсимволы LIKE экранируем
        escaped = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        stmt = stmt.where(
            or_(
                Interview.title.ilike(pattern, escape="\\"),
                Project.name.ilike(pattern, escape="\\"),
                Client.name.ilike(pattern, escape="\\"),
            )
        )
    if not include_archived:
        stmt = stmt.where(Interview.archived_at.is_(None), Project.archived_at.is_(None), Client.archived_at.is_(None))
    rows, next_cursor = await paginate(db, stmt, Interview, limit=limit, cursor=cursor)
    return [InterviewItem(**_item_fields(i, p, c, u)) for i, p, c, u in rows], next_cursor


async def interview_summary(db: AsyncSession, principal: Principal) -> InterviewSummary:
    rows = await db.execute(
        select(Interview.status, func.count(Interview.id))
        .join(Project, (Project.workspace_id == Interview.workspace_id) & (Project.id == Interview.project_id))
        .join(Client, (Client.workspace_id == Project.workspace_id) & (Client.id == Project.client_id))
        .where(
            Interview.workspace_id == principal.workspace_id,
            client_scope(principal, Project.client_id),
            Interview.archived_at.is_(None),
            Project.archived_at.is_(None),
            Client.archived_at.is_(None),
        )
        .group_by(Interview.status)
    )
    by_status = {s: int(n) for s, n in rows.all()}
    return InterviewSummary(
        active=sum(by_status.get(s, 0) for s in ACTIVE_STATUSES),
        planned=by_status.get(InterviewStatus.PLANNED, 0),
        finished=by_status.get(InterviewStatus.FINISHED, 0),
    )


async def _stages_tree(db: AsyncSession, interview: Interview) -> list[StageOut]:
    rows = (
        await db.scalars(
            select(InterviewStage)
            .where(InterviewStage.workspace_id == interview.workspace_id, InterviewStage.interview_id == interview.id)
            .order_by(InterviewStage.position)
        )
    ).all()
    children: dict[uuid.UUID, list[SubstageOut]] = {}
    for s in rows:
        if s.parent_id is not None:
            children.setdefault(s.parent_id, []).append(SubstageOut(id=s.id, title=s.title, position=s.position))
    return [
        StageOut(id=s.id, title=s.title, position=s.position, children=children.get(s.id, []))
        for s in rows
        if s.parent_id is None
    ]


async def _active_link(db: AsyncSession, interview: Interview) -> RespondentLink | None:
    return await db.scalar(
        select(RespondentLink)
        .where(
            RespondentLink.workspace_id == interview.workspace_id,
            RespondentLink.interview_id == interview.id,
            RespondentLink.revoked_at.is_(None),
        )
        .order_by(RespondentLink.created_at.desc())
        .limit(1)
    )


async def _detail(
    db: AsyncSession, interview: Interview, project: Project, client: Client, lead: User | None
) -> InterviewDetail:
    link = await _active_link(db, interview)
    info = (
        RespondentLinkInfo(created_at=link.created_at, expires_at=link.expires_at, expired=link.expires_at <= utcnow())
        if link
        else None
    )
    return InterviewDetail(
        **_item_fields(interview, project, client, lead),
        required_sources=interview.required_sources,
        stages=await _stages_tree(db, interview),
        respondent_link=info,
    )


async def _load(
    db: AsyncSession, principal: Principal, interview_id: uuid.UUID, *, lock: bool = False
) -> tuple[Interview, Project, Client, User | None]:
    stmt = _joined(principal).where(Interview.id == interview_id)
    if lock:
        stmt = stmt.with_for_update(of=Interview)
    row = (await db.execute(stmt)).first()
    if row is None:
        raise NotFoundError()
    return row[0], row[1], row[2], row[3]


async def get_interview(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> InterviewDetail:
    return await _detail(db, *await _load(db, principal, interview_id))


def _add_stages(db: AsyncSession, interview: Interview, script: list[StageIn]) -> None:
    for position, stage in enumerate(script):
        stage_id = uuid.uuid4()
        db.add(
            InterviewStage(
                id=stage_id,
                workspace_id=interview.workspace_id,
                interview_id=interview.id,
                parent_id=None,
                position=position,
                title=stage.title,
            )
        )
        for child_position, child in enumerate(stage.children):
            db.add(
                InterviewStage(
                    workspace_id=interview.workspace_id,
                    interview_id=interview.id,
                    parent_id=stage_id,
                    position=child_position,
                    title=child.title,
                )
            )


async def create_interview(db: AsyncSession, principal: Principal, data: InterviewCreate) -> InterviewDetail:
    profile = device_profiles.get_profile(data.device_profile_key)
    if profile is None or not profile.available:
        raise ValidationFailed("The device profile is not available", code="profile_unavailable")
    row = (
        await db.execute(
            select(Project, Client)
            .join(Client, (Client.workspace_id == Project.workspace_id) & (Client.id == Project.client_id))
            .where(Project.id == data.project_id, Project.workspace_id == principal.workspace_id)
        )
    ).first()
    if row is None:
        raise NotFoundError()
    project, client = row
    ensure_client_visible(principal, client.id)
    if project.archived_at is not None or client.archived_at is not None:
        raise ConflictError("The project is archived", code="invalid_state")

    now = utcnow()
    interview = Interview(
        id=uuid.uuid4(),
        workspace_id=principal.workspace_id,
        project_id=project.id,
        title=data.title,
        status=InterviewStatus.PLANNED,
        device_profile_key=profile.key,
        required_sources=device_profiles.snapshot(profile),
        created_by=principal.user_id,
        created_at=now,
        updated_at=now,
    )
    interview.livekit_room = f"interview-{interview.id}"
    db.add(interview)
    await db.flush()
    for d in profile.devices:
        for source in d.sources:
            db.add(
                InterviewSource(
                    workspace_id=interview.workspace_id,
                    interview_id=interview.id,
                    device_key=d.device.value,
                    source=Source(source),
                    state=SourceState.ABSENT,
                    updated_at=now,
                )
            )
    _add_stages(db, interview, [StageIn.model_validate(s) for s in project.script_template or []])
    await db.flush()
    return await _detail(db, interview, project, client, None)


async def update_interview(
    db: AsyncSession, principal: Principal, interview_id: uuid.UUID, data: InterviewPatch
) -> InterviewDetail:
    # Блокировка строки: правка не должна пересечься с переходом статуса (открытие комнаты)
    interview, project, client, lead = await _load(db, principal, interview_id, lock=True)
    if interview.archived_at is not None or interview.status != InterviewStatus.PLANNED:
        raise ConflictError("The interview can be edited only while it is planned", code="invalid_state")
    fields = data.model_fields_set
    if "title" in fields and data.title is not None:
        interview.title = data.title
    if "stages" in fields and data.stages is not None:
        await db.execute(
            delete(InterviewStage).where(
                InterviewStage.workspace_id == interview.workspace_id, InterviewStage.interview_id == interview.id
            )
        )
        _add_stages(db, interview, data.stages)
    interview.updated_at = utcnow()
    await db.flush()
    return await _detail(db, interview, project, client, lead)


async def archive_interview(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> InterviewDetail:
    require_admin(principal)
    interview, project, client, lead = await _load(db, principal, interview_id, lock=True)
    if interview.archived_at is None:
        if interview.status in ACTIVE_STATUSES:
            raise ConflictError("The interview is in progress", code="interview_in_progress")
        now = utcnow()
        interview.archived_at = now
        interview.updated_at = now
    return await _detail(db, interview, project, client, lead)


async def unarchive_interview(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> InterviewDetail:
    require_admin(principal)
    interview, project, client, lead = await _load(db, principal, interview_id, lock=True)
    if interview.archived_at is not None:
        if project.archived_at is not None or client.archived_at is not None:
            raise ConflictError("The project is archived", code="invalid_state")
        interview.archived_at = None
        interview.updated_at = utcnow()
    return await _detail(db, interview, project, client, lead)


async def _revoke_links(db: AsyncSession, interview: Interview) -> None:
    now = utcnow()
    links = await db.scalars(
        select(RespondentLink).where(
            RespondentLink.workspace_id == interview.workspace_id,
            RespondentLink.interview_id == interview.id,
            RespondentLink.revoked_at.is_(None),
        )
    )
    for link in links:
        link.revoked_at = now


def _check_link_allowed(interview: Interview) -> None:
    if interview.archived_at is not None or interview.status == InterviewStatus.FINISHED:
        raise ConflictError("The interview is archived or finished", code="invalid_state")


async def issue_respondent_link(
    db: AsyncSession, settings: Settings, principal: Principal, interview_id: uuid.UUID
) -> RespondentLinkIssued:
    interview, *_ = await _load(db, principal, interview_id, lock=True)
    _check_link_allowed(interview)
    await _revoke_links(db, interview)
    now = utcnow()
    token = new_token()
    link = RespondentLink(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        token_hash=hash_token(token),
        created_by=principal.user_id,
        created_at=now,
        expires_at=now + timedelta(days=settings.respondent_link_ttl_days),
    )
    db.add(link)
    await db.flush()
    return RespondentLinkIssued(
        token=token, url=f"{settings.web_base_url.rstrip('/')}/r/{token}", expires_at=link.expires_at
    )


async def revoke_respondent_link(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> None:
    interview, *_ = await _load(db, principal, interview_id, lock=True)
    _check_link_allowed(interview)
    await _revoke_links(db, interview)
