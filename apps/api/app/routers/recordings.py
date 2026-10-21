"""Запись на устройстве: создание, куски, завершение. Маршруты респондента (токен) и интервьюера (сессия)."""

import uuid

from fastapi import APIRouter, Header, Request

from app.core.errors import ValidationFailed
from app.deps import AppSettings, CurrentPrincipal, DbSession
from app.deps_respondent import CurrentRespondent
from app.schemas.recordings import ChunkAck, LocalRecordingComplete, LocalRecordingIn, LocalRecordingOut
from app.services import local_recordings as service
from app.storage import Storage

router = APIRouter(tags=["recordings"])


async def _read_body(request: Request, limit: int) -> bytes:
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise ValidationFailed("Chunk size is out of range", code="chunk_size_invalid")
    parts: list[bytes] = []
    total = 0
    async for part in request.stream():
        total += len(part)
        if total > limit:
            raise ValidationFailed("Chunk size is out of range", code="chunk_size_invalid")
        parts.append(part)
    return b"".join(parts)


def _respondent(ctx: CurrentRespondent) -> service.Uploader:
    return service.Uploader(
        interview=ctx.interview,
        role=service.RESPONDENT,
        device_key=ctx.session.device_key,
        respondent_session_id=ctx.session.id,
    )


# --- респондент -----------------------------------------------------------------------------------------------------


@router.get("/respondent/recordings", response_model=list[LocalRecordingOut])
async def respondent_list_recordings(ctx: CurrentRespondent, db: DbSession, settings: AppSettings):
    return await service.list_mine(db, settings, _respondent(ctx))


@router.post("/respondent/recordings", response_model=LocalRecordingOut, status_code=201)
async def respondent_start_recording(
    body: LocalRecordingIn, ctx: CurrentRespondent, db: DbSession, settings: AppSettings
):
    return await service.start(db, settings, _respondent(ctx), body)


@router.put("/respondent/recordings/{recording_id}/chunks/{index}", response_model=ChunkAck)
async def respondent_put_chunk(
    recording_id: uuid.UUID,
    index: int,
    request: Request,
    ctx: CurrentRespondent,
    db: DbSession,
    settings: AppSettings,
    storage: Storage,
    x_content_sha256: str | None = Header(None),
):
    data = await _read_body(request, settings.local_chunk_max_bytes)
    result = await service.put_chunk(
        db, storage, settings, _respondent(ctx), recording_id, index, data, x_content_sha256
    )
    return ChunkAck(**result.__dict__)


@router.post("/respondent/recordings/{recording_id}/complete", response_model=LocalRecordingOut)
async def respondent_complete_recording(
    recording_id: uuid.UUID,
    body: LocalRecordingComplete,
    ctx: CurrentRespondent,
    db: DbSession,
    settings: AppSettings,
    storage: Storage,
):
    return await service.complete(db, storage, settings, _respondent(ctx), recording_id, body)


# --- интервьюер -----------------------------------------------------------------------------------------------------


@router.get("/interviews/{interview_id}/recordings", response_model=list[LocalRecordingOut])
async def interviewer_list_recordings(
    interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession, settings: AppSettings
):
    return await service.list_mine(db, settings, await service.uploader_for_interviewer(db, principal, interview_id))


@router.post("/interviews/{interview_id}/recordings", response_model=LocalRecordingOut, status_code=201)
async def interviewer_start_recording(
    interview_id: uuid.UUID, body: LocalRecordingIn, principal: CurrentPrincipal, db: DbSession, settings: AppSettings
):
    who = await service.uploader_for_interviewer(db, principal, interview_id)
    return await service.start(db, settings, who, body)


@router.put("/interviews/{interview_id}/recordings/{recording_id}/chunks/{index}", response_model=ChunkAck)
async def interviewer_put_chunk(
    interview_id: uuid.UUID,
    recording_id: uuid.UUID,
    index: int,
    request: Request,
    principal: CurrentPrincipal,
    db: DbSession,
    settings: AppSettings,
    storage: Storage,
    x_content_sha256: str | None = Header(None),
):
    who = await service.uploader_for_interviewer(db, principal, interview_id)
    data = await _read_body(request, settings.local_chunk_max_bytes)
    result = await service.put_chunk(db, storage, settings, who, recording_id, index, data, x_content_sha256)
    return ChunkAck(**result.__dict__)


@router.post("/interviews/{interview_id}/recordings/{recording_id}/complete", response_model=LocalRecordingOut)
async def interviewer_complete_recording(
    interview_id: uuid.UUID,
    recording_id: uuid.UUID,
    body: LocalRecordingComplete,
    principal: CurrentPrincipal,
    db: DbSession,
    settings: AppSettings,
    storage: Storage,
):
    who = await service.uploader_for_interviewer(db, principal, interview_id)
    return await service.complete(db, storage, settings, who, recording_id, body)
