"""Анализ записей интервью: запуск, статус, отчёт и расшифровка."""

import uuid

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from viadook_contracts.analysis_report import InsightReport, Transcript

from app.deps import CurrentPrincipal, DbSession
from app.schemas.analysis import AnalysisOut, AnalysisStartIn, VoiceSignalOut
from app.services import analysis as service
from app.storage import Storage

router = APIRouter(tags=["analysis"])


@router.get("/interviews/{interview_id}/analysis", response_model=AnalysisOut)
async def get_analysis(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.get_status(db, principal, interview_id)


@router.post("/interviews/{interview_id}/analysis", response_model=AnalysisOut, status_code=202)
async def start_analysis(interview_id: uuid.UUID, body: AnalysisStartIn, principal: CurrentPrincipal, db: DbSession):
    return await service.start_run(db, principal, interview_id, body)


@router.get("/interviews/{interview_id}/analysis/report", response_model=InsightReport)
async def get_analysis_report(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession, storage: Storage):
    return await service.get_report(db, principal, storage, interview_id)


@router.get("/interviews/{interview_id}/analysis/signals/voice", response_model=list[VoiceSignalOut])
async def get_voice_signals(
    interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession, storage: Storage
):
    return await service.get_voice_signals(db, principal, storage, interview_id)


@router.get("/interviews/{interview_id}/analysis/transcript", response_model=Transcript)
async def get_analysis_transcript(
    interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession, storage: Storage
):
    return await service.get_transcript(db, principal, storage, interview_id)


@router.post("/interviews/{interview_id}/analysis/{run_id}/archive", response_model=AnalysisOut)
async def archive_analysis(interview_id: uuid.UUID, run_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.archive_run(db, principal, interview_id, run_id)


@router.get("/interviews/{interview_id}/analysis/events", response_class=StreamingResponse)
async def analysis_events(interview_id: uuid.UUID, request: Request, principal: CurrentPrincipal, db: DbSession):
    await service.authorize_events(db, principal, interview_id)
    return StreamingResponse(
        service.event_stream(request, interview_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )
