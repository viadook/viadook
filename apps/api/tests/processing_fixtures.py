"""Протокольный обработчик для интеграционных тестов API (без алгоритмов анализа)."""

import hashlib
import json
import uuid

from viadook_contracts.analysis_report import InsightReport
from viadook_contracts.jobs import JobEvent, JobSnapshot, ResultFile

from app.core.clock import utcnow
from app.core.db import get_sessionmaker
from app.models import AnalysisRun, ProcessingCursor, ProcessingSubmission
from app.services.processing import project_event
from app.storage import get_storage

STATS = {
    **dict.fromkeys(
        [
            "observed_ms",
            "respondent_talk_ms",
            "interviewer_talk_ms",
            "silence_ms",
            "respondent_turns",
            "interviewer_turns",
            "longest_respondent_turn_ms",
            "longest_interviewer_turn_ms",
            "answer_count",
            "slow_answers",
            "interviewer_interruptions",
            "respondent_interruptions",
        ],
        0,
    ),
    "respondent_share": None,
    "answer_latency_median_ms": None,
    "answer_latency_p90_ms": None,
}
REPORT = InsightReport.model_validate(
    {
        "interview_id": "fixture-interview",
        "generated_at": "2026-11-17T00:00:00Z",
        "duration_ms": 0,
        "language": "ru",
        "overall": STATS,
        "stages": [],
        "moments": [],
        "top_moment_ids": [],
        "positive_moment_ids": [],
        "series": {
            "difficulty": [],
            "components": {},
            "respondent_speech": [],
            "interviewer_speech": [],
            "screen_activity": [],
        },
        "modules": [{"key": "audio", "state": "used"}],
        "provenance": {
            "pipeline": "test",
            "pipeline_version": "1",
            "generated_at": "2026-11-17T00:00:00Z",
            "manifest_sha256": "a" * 64,
            "models": [],
            "config": {},
            "analysis_consent": True,
        },
    }
).model_dump_json()


async def complete_run(run_id: str | uuid.UUID, *, error: str | None = None) -> JobEvent:
    run_id = uuid.UUID(str(run_id))
    async with get_sessionmaker()() as db:
        run = await db.get(AnalysisRun, run_id)
        submission = await db.get(ProcessingSubmission, run_id)
        cursor = await db.get(ProcessingCursor, "events")
        assert run and submission
        files = []
        if error is None:
            for name, data in {
                "report.json": REPORT.encode(),
                "input-manifest.json": json.dumps(submission.bundle["manifest"]).encode(),
                "marks.csv": b"id,kind\n",
            }.items():
                key = f"{submission.request['output_prefix']}/attempt-1/{name}"
                stored = await get_storage().write(key, data)
                files.append(
                    ResultFile(
                        name=name, key=key, size_bytes=stored.size_bytes, sha256=hashlib.sha256(data).hexdigest()
                    )
                )
        event = JobEvent(
            id=(cursor.event_id if cursor else 0) + 1,
            job=JobSnapshot(
                job_id=run.id,
                workspace_id=run.workspace_id,
                interview_id=run.interview_id,
                status="failed" if error else "done",
                attempts=1,
                phase="done",
                progress=1,
                created_at=run.created_at,
                started_at=utcnow(),
                finished_at=utcnow(),
                error_code=error,
                files=files,
                modules=[{"key": "audio", "state": "used"}],
                pipeline_version="1",
            ),
        )
    async with get_sessionmaker()() as db, db.begin():
        await project_event(db, event)
    return event
