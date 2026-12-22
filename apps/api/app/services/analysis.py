"""Ручной запуск обработки и чтение её локальной проекции; права проверяются здесь."""

import asyncio
import json
import uuid
from collections.abc import AsyncGenerator

from fastapi import Request
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from viadook_contracts.analysis_report import InsightReport, Transcript

from app.core.clock import utcnow
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.errors import AppError, ConflictError, NotFoundError, ValidationFailed
from app.core.notifications import listen
from app.deps import Principal, get_principal
from app.models import AnalysisRun, Interview
from app.models.enums import AnalysisStatus, InterviewStatus
from app.schemas.analysis import AnalysisOut, AnalysisRunOut, AnalysisStartIn, VoiceSignalOut
from app.services import processing, results
from app.services.access import ensure_interview_visible, require_admin
from app.storage.base import StorageBackend

ACTIVE = (AnalysisStatus.QUEUED, AnalysisStatus.RUNNING)


async def _interview(
    db: AsyncSession, principal: Principal, interview_id: uuid.UUID, *, lock: bool = False
) -> Interview:
    query = select(Interview).where(Interview.id == interview_id, Interview.workspace_id == principal.workspace_id)
    interview = await db.scalar(query.with_for_update() if lock else query)
    if interview is None:
        raise NotFoundError()
    await ensure_interview_visible(db, principal, interview)
    return interview


async def _runs(db: AsyncSession, interview: Interview) -> list[AnalysisRun]:
    return list(
        (
            await db.scalars(
                select(AnalysisRun)
                .where(
                    AnalysisRun.interview_id == interview.id,
                    AnalysisRun.workspace_id == interview.workspace_id,
                    AnalysisRun.archived_at.is_(None),
                )
                .order_by(AnalysisRun.created_at.desc())
            )
        ).all()
    )


async def _blocker(db: AsyncSession, interview: Interview, runs: list[AnalysisRun]) -> str | None:
    """Почему анализ нельзя запустить сейчас (код) или None."""
    if interview.status != InterviewStatus.FINISHED:
        return "interview_not_finished"
    if any(r.status in ACTIVE for r in runs):
        return "analysis_in_progress"
    data = await results.collect(db, interview)
    primary = results.primary_ids(data)
    if not any(s.id in primary and s.role == "respondent" for s in data.segments):
        return "no_tracks"
    return None


def _out_run(run: AnalysisRun | None) -> AnalysisRunOut | None:
    return AnalysisRunOut.model_validate(run) if run else None


async def _status(db: AsyncSession, interview: Interview) -> AnalysisOut:
    runs = await _runs(db, interview)
    blocker = await _blocker(db, interview, runs)
    done = next((r for r in runs if r.status == AnalysisStatus.DONE), None)
    return AnalysisOut(
        capabilities=await processing.capabilities(get_settings()),
        can_start=blocker is None,
        cannot_start_reason=blocker,
        run=_out_run(runs[0] if runs else None),
        report_run_id=done.id if done else None,
    )


async def get_status(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> AnalysisOut:
    return await _status(db, await _interview(db, principal, interview_id))


async def start_run(
    db: AsyncSession, principal: Principal, interview_id: uuid.UUID, body: AnalysisStartIn
) -> AnalysisOut:
    if not body.confirm_consent:
        raise ValidationFailed("Confirm that the respondent agreed to analysis", code="consent_required")
    # Под блокировкой строки интервью: два одновременных запуска не пройдут оба
    interview = await _interview(db, principal, interview_id, lock=True)
    blocker = await _blocker(db, interview, await _runs(db, interview))
    if blocker is not None:
        raise ConflictError(blocker.replace("_", " ").capitalize(), code=blocker)
    settings = get_settings()
    now = utcnow()
    run = AnalysisRun(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        status=AnalysisStatus.QUEUED,
        options={"language": settings.analysis_language, "transcript": body.transcript, "face": body.face},
        requested_by=principal.user_id,
        consent_confirmed_at=now,
        created_at=now,
    )
    db.add(run)
    await db.flush()
    await processing.freeze_submission(db, interview, run)
    await db.flush()
    return await _status(db, interview)


async def _shown_run(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> AnalysisRun:
    interview = await _interview(db, principal, interview_id)
    run = next((r for r in await _runs(db, interview) if r.status == AnalysisStatus.DONE), None)
    if run is None:
        raise NotFoundError("No analysis results yet", code="analysis_not_found")
    return run


def _read(storage: StorageBackend, key: str) -> bytes | None:
    try:
        with storage.open(key) as stream:
            return stream.read()
    except FileNotFoundError:
        return None


async def _file(storage: StorageBackend, run: AnalysisRun, name: str, *, code: str) -> bytes:
    item = next((f for f in run.files or [] if f["name"] == name), None)  # ключ берём из записи БД, не из запроса
    data = await asyncio.to_thread(_read, storage, item["key"]) if item else None
    if data is None:
        raise NotFoundError("Analysis file not found", code=code)
    return data


async def get_report(
    db: AsyncSession, principal: Principal, storage: StorageBackend, interview_id: uuid.UUID
) -> InsightReport:
    run = await _shown_run(db, principal, interview_id)
    return InsightReport.model_validate_json(await _file(storage, run, "report.json", code="analysis_not_found"))


async def get_transcript(
    db: AsyncSession, principal: Principal, storage: StorageBackend, interview_id: uuid.UUID
) -> Transcript:
    run = await _shown_run(db, principal, interview_id)
    return Transcript.model_validate_json(await _file(storage, run, "transcript.json", code="transcript_not_found"))


async def archive_run(
    db: AsyncSession, principal: Principal, interview_id: uuid.UUID, run_id: uuid.UUID
) -> AnalysisOut:
    require_admin(principal)
    interview = await _interview(db, principal, interview_id, lock=True)
    run = next((r for r in await _runs(db, interview) if r.id == run_id), None)
    if run is None:
        raise NotFoundError()
    if run.status in ACTIVE:
        raise ConflictError("Analysis is still running", code="analysis_in_progress")
    run.archived_at = utcnow()
    await db.execute(
        text("SELECT pg_notify(:channel, :payload)"),
        {"channel": processing.CHANGES_CHANNEL, "payload": str(interview.id)},
    )
    await db.flush()
    return await _status(db, interview)


async def authorize_events(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> None:
    await _interview(db, principal, interview_id)


async def event_stream(request: Request, interview_id: uuid.UUID) -> AsyncGenerator[str]:
    # Подписка до начального события закрывает окно между GET статуса и началом SSE.
    async with listen(processing.CHANGES_CHANNEL, payload_filter=str(interview_id)) as notifications:
        initial = True
        while not await request.is_disconnected():
            if not initial:
                try:
                    payload = await asyncio.wait_for(notifications.get(), timeout=20)
                except TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                if payload is None:
                    return  # EventSource переподключится и получит новое начальное событие.
            initial = False
            try:
                # Права могли быть отозваны после открытия соединения; Principal перечитывается из cookie.
                async with get_sessionmaker()() as db, db.begin():
                    principal = await get_principal(request, db, get_settings())
                    await authorize_events(db, principal, interview_id)
            except AppError:
                return
            yield "event: changed\ndata: {}\n\n"


async def get_voice_signals(
    db: AsyncSession, principal: Principal, storage: StorageBackend, interview_id: uuid.UUID
) -> list[VoiceSignalOut]:
    """Возвращает временные окна VAD из последнего завершённого анализа."""
    run = await _shown_run(db, principal, interview_id)
    item = next((f for f in run.files or [] if f["name"] == "signals-voice.jsonl"), None)
    if item is None:
        return []
    raw = await asyncio.to_thread(_read, storage, item["key"])
    if raw is None:
        return []
    result: list[VoiceSignalOut] = []
    for line in raw.decode("utf-8").splitlines():
        if not line.strip():
            continue
        item = json.loads(line)
        signals = item.get("signals") or {}
        active = signals.get("speech.active")
        if active is None:
            continue
        result.append(
            VoiceSignalOut(
                track_id=item["track_id"],
                offset_ms=item["offset_ms"],
                end_offset_ms=item["end_offset_ms"],
                speech_active=float(active),
                rms_db=signals.get("voice.rms_db"),
                f0_hz=signals.get("voice.f0_hz"),
            )
        )
    return result
