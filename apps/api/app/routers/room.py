"""Комната интервьюера: открыть, начать, завершить, состояние, метки (docs/architecture/API.md)."""

import asyncio
import logging
import uuid

from fastapi import APIRouter, BackgroundTasks, Query, Response
from sqlalchemy import select

from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.deps import AppSettings, CurrentPrincipal, DbSession
from app.media import Media
from app.models import Interview
from app.models.enums import ACTIVE_STATUSES, Source
from app.schemas.room import (
    InterviewerStateOut,
    MarkCreate,
    MarkOut,
    MarkPatch,
    MediaStateChangeIn,
    RoomTokenOut,
)
from app.services import interview_state, marks, state_view
from app.services.access import ensure_interview_visible
from app.services.interview_state import interviewer_identity
from app.storage import Storage

router = APIRouter(tags=["room"])
log = logging.getLogger(__name__)


async def _get_interview(db: DbSession, principal: CurrentPrincipal, interview_id: uuid.UUID) -> Interview:
    interview = await db.scalar(
        select(Interview).where(Interview.id == interview_id, Interview.workspace_id == principal.workspace_id)
    )
    if interview is None:
        raise NotFoundError()
    await ensure_interview_visible(db, principal, interview)
    return interview


async def _close_room_later(media, room: str, delay: float) -> None:
    await asyncio.sleep(delay)
    try:
        await media.delete_room(room)
    except Exception:
        log.warning("delete_room failed for %s", room)


@router.post("/interviews/{interview_id}/open", response_model=InterviewerStateOut)
async def open_room(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    interview = await interview_state.open_room(db, principal, interview_id)
    return await state_view.interviewer_state(db, interview, after=0)


@router.post("/interviews/{interview_id}/room-token", response_model=RoomTokenOut)
async def room_token(
    interview_id: uuid.UUID,
    principal: CurrentPrincipal,
    db: DbSession,
    media: Media,
    settings: AppSettings,
    observe: bool = Query(False, description="true — войти наблюдателем (только просмотр, P1)"),
):
    interview = await _get_interview(db, principal, interview_id)
    if interview.status not in ACTIVE_STATUSES or not interview.livekit_room:
        raise ConflictError("The room is not open", code="invalid_state")
    is_lead = interview.lead_user_id == principal.user_id
    if observe or not is_lead:
        if not observe:
            raise ForbiddenError("Only the lead interviewer can enter the room", code="not_lead")
        if is_lead:
            raise ConflictError("The lead interviewer cannot observe their own interview", code="invalid_state")
        # Наблюдатель: скрытый участник без права публикации (ACCESS.md); identity не `i-`, на состояние не влияет
        identity = f"o-{principal.user_id}"
        token = media.room_token(
            room=interview.livekit_room,
            identity=identity,
            name=principal.display_name,
            role="observer",
            ttl_seconds=settings.livekit_token_ttl_minutes * 60,
        )
        return RoomTokenOut(url=media.public_url, token=token, identity=identity, room=interview.livekit_room)
    identity = interviewer_identity(principal.user_id)
    token = media.room_token(
        room=interview.livekit_room,
        identity=identity,
        name=principal.display_name,
        role="interviewer",
        sources=(Source.CAMERA, Source.MICROPHONE),
        ttl_seconds=settings.livekit_token_ttl_minutes * 60,
    )
    return RoomTokenOut(url=media.public_url, token=token, identity=identity, room=interview.livekit_room)


@router.post("/interviews/{interview_id}/start", response_model=InterviewerStateOut)
async def start(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession, media: Media, storage: Storage):
    interview = await interview_state.start(db, media, storage, principal, interview_id)
    return await state_view.interviewer_state(db, interview, after=0)


@router.post("/interviews/{interview_id}/finish", response_model=InterviewerStateOut)
async def finish(
    interview_id: uuid.UUID,
    principal: CurrentPrincipal,
    db: DbSession,
    media: Media,
    settings: AppSettings,
    background: BackgroundTasks,
):
    interview, room = await interview_state.finish(db, media, principal, interview_id)
    if room:
        background.add_task(_close_room_later, media, room, settings.room_close_delay_seconds)
    return await state_view.interviewer_state(db, interview, after=0)


@router.get("/interviews/{interview_id}/state", response_model=InterviewerStateOut)
async def state(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession, after: int = Query(0, ge=0)):
    interview = await _get_interview(db, principal, interview_id)
    return await state_view.interviewer_state(db, interview, after=after)


@router.post("/interviews/{interview_id}/media-state", status_code=204)
async def media_state(
    interview_id: uuid.UUID, body: MediaStateChangeIn, principal: CurrentPrincipal, db: DbSession
):
    """Записать переключение микрофона, не влияя на механику пауз интервью."""
    await interview_state.record_media_state(db, principal, interview_id, body.participant, body.muted)
    return Response(status_code=204)


@router.get("/interviews/{interview_id}/marks", response_model=list[MarkOut])
async def list_marks(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await marks.list_marks(db, principal, interview_id)


@router.post("/interviews/{interview_id}/marks", response_model=MarkOut, status_code=201)
async def create_mark(interview_id: uuid.UUID, body: MarkCreate, principal: CurrentPrincipal, db: DbSession):
    return await marks.create_mark(
        db, principal, interview_id, kind=body.kind, stage_id=body.stage_id, label=body.label, comment=body.comment
    )


@router.post("/marks/{mark_id}/end", response_model=MarkOut)
async def end_mark(mark_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await marks.end_interval(db, principal, mark_id)


@router.patch("/marks/{mark_id}", response_model=MarkOut)
async def patch_mark(mark_id: uuid.UUID, body: MarkPatch, principal: CurrentPrincipal, db: DbSession):
    return await marks.update_mark(
        db, principal, mark_id, comment=body.comment, label=body.label, fields=body.model_fields_set
    )
