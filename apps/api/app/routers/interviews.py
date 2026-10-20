import uuid
from typing import Annotated

from fastapi import APIRouter, Query, Response

from app.deps import AppSettings, CurrentPrincipal, DbSession
from app.models.enums import InterviewStatus
from app.schemas.common import Page
from app.schemas.interviews import (
    DeviceProfileOut,
    InterviewCreate,
    InterviewDetail,
    InterviewItem,
    InterviewPatch,
    InterviewSummary,
    RespondentLinkIssued,
)
from app.services import interviews as service
from app.services.pagination import DEFAULT_LIMIT, MAX_LIMIT

router = APIRouter(tags=["interviews"])


@router.get("/device-profiles", response_model=list[DeviceProfileOut])
async def device_profiles(_: CurrentPrincipal):
    return service.list_device_profiles()


@router.get("/interviews/summary", response_model=InterviewSummary)
async def interviews_summary(principal: CurrentPrincipal, db: DbSession):
    """Счётчики для вкладок списка (идут сейчас / запланированы / завершены)."""
    return await service.interview_summary(db, principal)


@router.get("/interviews", response_model=Page[InterviewItem])
async def list_interviews(
    principal: CurrentPrincipal,
    db: DbSession,
    project_id: uuid.UUID | None = None,
    client_id: uuid.UUID | None = None,
    status: Annotated[
        list[InterviewStatus] | None, Query(description="можно повторять: status=waiting&status=paused")
    ] = None,
    q: Annotated[str | None, Query(max_length=100, description="поиск по названию интервью, проекта, клиента")] = None,
    include_archived: bool = False,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_LIMIT,
    cursor: str | None = None,
):
    items, next_cursor = await service.list_interviews(
        db,
        principal,
        project_id=project_id,
        client_id=client_id,
        status=status,
        q=q,
        include_archived=include_archived,
        limit=limit,
        cursor=cursor,
    )
    return Page[InterviewItem](items=items, next_cursor=next_cursor)


@router.post("/interviews", response_model=InterviewDetail, status_code=201)
async def create_interview(body: InterviewCreate, principal: CurrentPrincipal, db: DbSession):
    return await service.create_interview(db, principal, body)


@router.get("/interviews/{interview_id}", response_model=InterviewDetail)
async def get_interview(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.get_interview(db, principal, interview_id)


@router.patch("/interviews/{interview_id}", response_model=InterviewDetail)
async def update_interview(interview_id: uuid.UUID, body: InterviewPatch, principal: CurrentPrincipal, db: DbSession):
    return await service.update_interview(db, principal, interview_id, body)


@router.post("/interviews/{interview_id}/archive", response_model=InterviewDetail)
async def archive_interview(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.archive_interview(db, principal, interview_id)


@router.post("/interviews/{interview_id}/unarchive", response_model=InterviewDetail)
async def unarchive_interview(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.unarchive_interview(db, principal, interview_id)


@router.post("/interviews/{interview_id}/respondent-link", response_model=RespondentLinkIssued, status_code=201)
async def issue_respondent_link(
    interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession, settings: AppSettings
):
    return await service.issue_respondent_link(db, settings, principal, interview_id)


@router.delete("/interviews/{interview_id}/respondent-link", status_code=204)
async def revoke_respondent_link(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    await service.revoke_respondent_link(db, principal, interview_id)
    return Response(status_code=204)
