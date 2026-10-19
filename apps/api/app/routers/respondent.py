"""Эндпоинты респондента (без аккаунта), префикс /respondent."""

from fastapi import APIRouter, Query, Request, Response

from app.deps import AppSettings, DbSession
from app.deps_respondent import CurrentRespondent
from app.media import Media
from app.schemas.room import (
    RespondentLinkInfoOut,
    RespondentSessionIn,
    RespondentSessionOut,
    RespondentStateOut,
    RoomTokenOut,
    SourceReportIn,
)
from app.services import interview_state, state_view
from app.services import respondent as respondent_service
from app.storage import Storage

router = APIRouter(prefix="/respondent", tags=["respondent"])


@router.get("/links/{token}", response_model=RespondentLinkInfoOut)
async def link_info(token: str, db: DbSession):
    return await respondent_service.link_info(db, token)


@router.post("/links/{token}/sessions", response_model=RespondentSessionOut, status_code=201)
async def create_session(token: str, body: RespondentSessionIn, request: Request, db: DbSession):
    raw, session, interview = await respondent_service.create_session(
        db,
        token,
        device=body.device,
        consent=body.consent,
        consent_version=body.consent_version,
        user_agent=request.headers.get("user-agent"),
    )
    return RespondentSessionOut(
        token=raw,
        session_id=session.id,
        device=session.device_key,
        required_sources=respondent_service.required_by_device(interview)[session.device_key],
        status=interview.status,
    )


@router.post("/room-token", response_model=RoomTokenOut)
async def room_token(ctx: CurrentRespondent, media: Media, settings: AppSettings):
    return respondent_service.issue_room_token(media, settings, ctx.session, ctx.interview)


@router.get("/state", response_model=RespondentStateOut)
async def state(ctx: CurrentRespondent, db: DbSession, after: int = Query(0, ge=0)):
    # `after` принимается для единообразия с интервьюером; респонденту события не отдаём (BR-21)
    del after
    return await state_view.respondent_state(db, ctx.interview, ctx.session.device_key)


@router.post("/source-reports", status_code=204)
async def source_report(body: SourceReportIn, ctx: CurrentRespondent, db: DbSession, media: Media, storage: Storage):
    await interview_state.report_source(db, media, storage, ctx.session, body.source, body.reason)
    return Response(status_code=204)
