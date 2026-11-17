"""Неизменяемый вход и защищённая проекция событий независимого обработчика."""

import hashlib
import json
import logging
from typing import Any

import httpx
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from viadook_contracts.jobs import InputBundle, InputTrack, JobEvent, JobRequest, ObjectRef

from app.core.clock import utcnow
from app.core.config import Settings, get_settings
from app.models import AnalysisRun, Interview, ProcessingCursor, ProcessingSubmission
from app.models.enums import AnalysisStatus
from app.schemas.analysis import AnalysisCapabilities
from app.services import results

log = logging.getLogger(__name__)
SUBMISSIONS_CHANNEL = "processing_submissions"
CHANGES_CHANNEL = "analysis_changes"


def canonical_json(value: dict[str, Any]) -> bytes:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def headers(settings: Settings) -> dict[str, str]:
    return {"Authorization": f"Bearer {settings.processing_token.get_secret_value()}"}


async def capabilities(settings: Settings) -> AnalysisCapabilities:
    try:
        async with httpx.AsyncClient(timeout=1.0, trust_env=False) as client:
            response = await client.get(f"{settings.processing_url}/v1/capabilities", headers=headers(settings))
            response.raise_for_status()
            return AnalysisCapabilities.model_validate(response.json())
    except (httpx.HTTPError, ValueError):
        return AnalysisCapabilities(ffmpeg=False, transcript=False, face=False)


async def freeze_submission(db: AsyncSession, interview: Interview, run: AnalysisRun) -> None:
    settings = get_settings()
    data = await results.collect(db, interview)
    primary = results.primary_ids(data)
    manifest = results.build_manifest(data)
    manifest["analysis"] = {**manifest["analysis"], "status": "not_run", "run_id": None, "files": []}
    bundle = InputBundle(
        manifest=manifest,
        tracks=[
            InputTrack(
                track_id=str(segment.id),
                object=ObjectRef(
                    bucket=settings.s3_bucket, key=segment.storage_key, size_bytes=segment.size_bytes or 0
                ),
            )
            for segment in data.segments
            if segment.id in primary and segment.storage_key
        ],
        analysis_consent=True,
    )
    payload = bundle.model_dump(mode="json")
    encoded = canonical_json(payload)
    prefix = f"interviews/{interview.id}/analysis/{run.id}"
    request = JobRequest(
        job_id=run.id,
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        input=ObjectRef(
            bucket=settings.s3_bucket,
            key=f"{prefix}/input-bundle.json",
            size_bytes=len(encoded),
            sha256=hashlib.sha256(encoded).hexdigest(),
        ),
        output_prefix=prefix,
        parameters=run.options,
        requested_at=run.created_at,
    )
    db.add(
        ProcessingSubmission(run_id=run.id, bundle=payload, request=request.model_dump(mode="json"), retry_at=utcnow())
    )
    await db.execute(
        text("SELECT pg_notify(:channel, :payload)"), {"channel": CHANGES_CHANNEL, "payload": str(interview.id)}
    )
    # NOTIFY доставляется только после успешного коммита вместе с запуском и снимком входа.
    await db.execute(
        text("SELECT pg_notify(:channel, :payload)"), {"channel": SUBMISSIONS_CHANNEL, "payload": str(run.id)}
    )


def validate_result_files(event: JobEvent, request: JobRequest) -> None:
    job = event.job
    expected = f"{request.output_prefix}/attempt-{job.attempts}/"
    for item in job.files:
        if not item.name or "/" in item.name or "\\" in item.name or item.name in {".", ".."}:
            raise ValueError("invalid processing result filename")
        if item.key != expected + item.name:
            raise ValueError("processing result outside assigned output prefix")
    if len({item.name for item in job.files}) != len(job.files):
        raise ValueError("duplicate processing result filename")
    if job.status == "done" and not any(item.name == "report.json" for item in job.files):
        raise ValueError("completed processing job has no report")


async def project_event(db: AsyncSession, event: JobEvent) -> bool:
    """Курсор и проекция фиксируются одной транзакцией; повторы не откатывают прогресс."""
    await db.execute(insert(ProcessingCursor).values(name="events", event_id=0).on_conflict_do_nothing())
    cursor = await db.scalar(select(ProcessingCursor).where(ProcessingCursor.name == "events").with_for_update())
    assert cursor is not None
    if event.id <= cursor.event_id:
        return False
    job = event.job
    run = await db.scalar(select(AnalysisRun).where(AnalysisRun.id == job.job_id).with_for_update())
    submission = await db.get(ProcessingSubmission, job.job_id)
    if run is not None and submission is not None:
        request = JobRequest.model_validate(submission.request)
        if (job.workspace_id, job.interview_id) != (run.workspace_id, run.interview_id):
            raise ValueError("processing event identity mismatch")
        validate_result_files(event, request)
        if event.id > run.processor_event_id:
            run.status = AnalysisStatus(job.status)
            run.phase, run.progress, run.attempts = job.phase, job.progress, job.attempts
            run.error_code, run.error_detail = job.error_code, job.error_detail
            run.started_at, run.finished_at = job.started_at, job.finished_at
            run.modules, run.files = job.modules, [item.model_dump() for item in job.files]
            run.pipeline_version, run.processor_event_id = job.pipeline_version, event.id
            await db.execute(
                text("SELECT pg_notify(:channel, :payload)"),
                {"channel": CHANGES_CHANNEL, "payload": str(run.interview_id)},
            )
    cursor.event_id = event.id
    return run is not None and submission is not None
