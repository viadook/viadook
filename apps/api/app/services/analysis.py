"""Запуск анализа записей интервью и чтение его результатов (ANALYSIS_FORMAT.md §6).

Сам анализ делает фоновый воркер (`workers/analysis.py`) отдельным процессом; здесь — постановка в очередь, статус и
выдача файлов. Права: смотреть и запускать может тот, кто видит интервью; архивировать — только администратор
(ACCESS.md).
"""

import asyncio
import importlib.util
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.analysis import optional
from app.analysis.report import InsightReport, Transcript
from app.core.clock import utcnow
from app.core.config import Settings, get_settings
from app.core.errors import ConflictError, NotFoundError, ValidationFailed
from app.deps import Principal
from app.models import AnalysisRun, Interview
from app.models.enums import AnalysisStatus, InterviewStatus
from app.schemas.analysis import AnalysisCapabilities, AnalysisOut, AnalysisRunOut, AnalysisStartIn
from app.services import media_tools, results
from app.services.access import ensure_interview_visible, require_admin
from app.storage.base import StorageBackend

ACTIVE = (AnalysisStatus.QUEUED, AnalysisStatus.RUNNING)


def capabilities(settings: Settings) -> AnalysisCapabilities:
    models = settings.analysis_models_dir
    whisper = optional.whisper_model_dir(models, settings.analysis_whisper_model) / "model.bin"
    return AnalysisCapabilities(
        ffmpeg=media_tools.ffmpeg_path(settings.ffmpeg_path) is not None,
        transcript=importlib.util.find_spec("faster_whisper") is not None and whisper.is_file(),
        face=importlib.util.find_spec("mediapipe") is not None and optional.face_model_path(models).is_file(),
    )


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
        capabilities=capabilities(get_settings()),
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
    db.add(
        AnalysisRun(
            workspace_id=interview.workspace_id,
            interview_id=interview.id,
            status=AnalysisStatus.QUEUED,
            options={"language": settings.analysis_language, "transcript": body.transcript, "face": body.face},
            requested_by=principal.user_id,
            consent_confirmed_at=now,
            created_at=now,
        )
    )
    await db.flush()
    return await _status(db, interview)


async def _shown_run(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> AnalysisRun:
    interview = await _interview(db, principal, interview_id)
    run = next((r for r in await _runs(db, interview) if r.status == AnalysisStatus.DONE), None)
    if run is None:
        raise NotFoundError("No analysis results yet", code="analysis_not_found")
    return run


def _read(storage: StorageBackend, key: str) -> bytes | None:
    path: Path | None = storage.local_path(key)
    return path.read_bytes() if path is not None and path.is_file() else None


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
    await db.flush()
    return await _status(db, interview)
