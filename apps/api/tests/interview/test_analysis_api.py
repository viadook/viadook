"""Ручной запуск и защищённая HTTP/SSE-интеграция обработки."""

import asyncio
import hashlib
import io
import json
import uuid
import zipfile
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import update
from viadook_contracts.jobs import JobEvent

from app.core.clock import utcnow
from app.core.db import get_sessionmaker
from app.models import AnalysisRun, Interview, ProcessingCursor, ProcessingSubmission, RecordingSegment
from app.models.enums import InterviewStatus, Role, SegmentStatus, Source, TrackKind
from app.services import analysis, processing
from app.storage import get_storage
from app.workers import processing_bridge as bridge
from tests.factories import grant_client
from tests.processing_fixtures import REPORT, complete_run

CONSENT = {"confirm_consent": True, "transcript": False, "face": False}


@pytest.fixture(autouse=True)
def remote_capabilities(monkeypatch):
    async def available(_settings):
        from app.schemas.analysis import AnalysisCapabilities

        return AnalysisCapabilities(ffmpeg=True, transcript=False, face=False)

    monkeypatch.setattr(processing, "capabilities", available)


@pytest.fixture
async def lead(make_account, login):
    account = await make_account("lead@example.com", Role.RESEARCHER)
    return account, await login(account)


async def finish(seeded) -> None:
    now = utcnow()
    async with get_sessionmaker()() as s, s.begin():
        await s.execute(
            update(Interview)
            .where(Interview.id == seeded.interview_id)
            .values(status=InterviewStatus.FINISHED, started_at=now - timedelta(seconds=100), ended_at=now)
        )


async def add_track(seeded, source=Source.MICROPHONE, *, role="respondent", key="interviews/x/mic-1.webm") -> uuid.UUID:
    """Готовая дорожка на всё интервью (после `finish`): начало и конец совпадают с интервью, сдвиг нулевой."""
    async with get_sessionmaker()() as s, s.begin():
        interview = await s.get(Interview, seeded.interview_id)
        assert interview is not None
        segment = RecordingSegment(
            workspace_id=interview.workspace_id,
            interview_id=interview.id,
            device_key="computer",
            role=role,
            source=source,
            kind=TrackKind.AUDIO if source == Source.MICROPHONE else TrackKind.VIDEO,
            segment_no=1,
            storage_key=key,
            mime_type="audio/webm",
            status=SegmentStatus.COMPLETED,
            started_at=interview.started_at,
            ended_at=interview.ended_at,
            duration_ms=100_000,
            size_bytes=1000,
        )
        s.add(segment)
        await s.flush()
        return segment.id


async def analysed(lead, seed_interview, storage_dir):
    """Завершённое интервью с одной дорожкой респондента и поставленным в очередь запуском."""
    account, client = lead
    seeded = await seed_interview(account, status=InterviewStatus.FINISHED)
    await finish(seeded)
    await add_track(seeded)
    return account, client, seeded


async def test_requires_login(anon):
    client = anon()
    base = f"/interviews/{uuid.uuid4()}/analysis"
    for suffix in ("", "/report", "/transcript", "/events"):
        assert (await client.get(base + suffix)).status_code == 401
    client.headers["X-CSRF-Token"] = "missing"
    assert (await client.post(base, json=CONSENT)).status_code == 401


async def test_other_workspace_and_other_client_get_404(lead, make_account, login, seed_interview, storage_dir):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    stranger = await login(await make_account("stranger@example.com", Role.ADMIN))
    teammate_account = await make_account("mate@example.com", Role.RESEARCHER, workspace_id=account.workspace_id)
    teammate = await login(teammate_account)
    base = f"/interviews/{seeded.interview_id}/analysis"
    for other in (stranger, teammate):
        for suffix in ("", "/report", "/transcript", "/events"):
            assert (await other.get(base + suffix)).status_code == 404
        assert (await other.post(base, json=CONSENT)).status_code == 404
    assert (await stranger.post(f"{base}/{uuid.uuid4()}/archive")).status_code == 404
    assert (await teammate.post(f"{base}/{uuid.uuid4()}/archive")).status_code == 403
    await grant_client(teammate_account, seeded.client_id)
    assert (await teammate.get(base)).status_code == 200


async def test_only_admin_archives(lead, make_account, login, seed_interview, storage_dir):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"
    run_id = (await client.post(base, json=CONSENT)).json()["run"]["id"]
    await complete_run(run_id)
    assert (await client.post(f"{base}/{run_id}/archive")).status_code == 403
    admin = await login(await make_account("admin@example.com", Role.ADMIN, workspace_id=account.workspace_id))
    archived = await admin.post(f"{base}/{run_id}/archive")
    assert archived.status_code == 200 and archived.json()["report_run_id"] is None
    assert (await client.get(f"{base}/report")).status_code == 404


async def test_start_preconditions(lead, seed_interview, storage_dir):
    account, client = lead
    seeded = await seed_interview(account, status=InterviewStatus.RUNNING)
    base = f"/interviews/{seeded.interview_id}/analysis"
    state = (await client.get(base)).json()
    assert state["can_start"] is False and state["cannot_start_reason"] == "interview_not_finished"
    assert (await client.post(base, json=CONSENT)).json()["code"] == "interview_not_finished"
    await finish(seeded)
    assert (await client.post(base, json=CONSENT)).json()["code"] == "no_tracks"
    await add_track(seeded)
    assert (await client.post(base, json={**CONSENT, "confirm_consent": False})).json()["code"] == "consent_required"
    assert (await client.post(base, json={})).status_code == 422
    started = await client.post(base, json=CONSENT)
    assert started.status_code == 202
    assert started.json()["run"]["status"] == "queued"
    assert started.json()["cannot_start_reason"] == "analysis_in_progress"
    assert (await client.post(base, json=CONSENT)).json()["code"] == "analysis_in_progress"


async def test_interviewer_track_alone_is_not_enough(lead, seed_interview, storage_dir):
    account, client = lead
    seeded = await seed_interview(account, status=InterviewStatus.FINISHED)
    await finish(seeded)
    await add_track(seeded, role="interviewer")
    response = await client.post(f"/interviews/{seeded.interview_id}/analysis", json=CONSENT)
    assert response.status_code == 409 and response.json()["code"] == "no_tracks"


async def test_input_is_frozen_with_run_and_submission_is_idempotent(lead, seed_interview, storage_dir):
    _, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"
    run_id = uuid.UUID((await client.post(base, json=CONSENT)).json()["run"]["id"])
    async with get_sessionmaker()() as db, db.begin():
        row = await db.get(ProcessingSubmission, run_id)
        assert row is not None
        frozen = json.loads(json.dumps(row.bundle))
        await db.execute(
            update(RecordingSegment)
            .where(RecordingSegment.interview_id == seeded.interview_id)
            .values(storage_key="changed/file.webm")
        )
        await db.execute(update(Interview).where(Interview.id == seeded.interview_id).values(title="Changed"))
    requests = []

    async def accept(request):
        body = json.loads(request.content)
        requests.append(body)
        with get_storage().open(body["input"]["key"]) as stream:
            encoded = stream.read()
        assert json.loads(encoded) == frozen
        assert hashlib.sha256(encoded).hexdigest() == body["input"]["sha256"]
        assert len(encoded) == body["input"]["size_bytes"]
        if len(requests) == 1:
            raise httpx.ReadError("ACK lost", request=request)
        return httpx.Response(
            202,
            json={
                **{k: body[k] for k in ("job_id", "workspace_id", "interview_id")},
                "status": "queued",
                "created_at": body["requested_at"],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(accept), base_url="http://processor") as remote:
        assert await bridge.dispatch_one(remote)
        async with get_sessionmaker()() as db, db.begin():
            row = await db.get(ProcessingSubmission, run_id)
            assert row is not None
            assert row.submitted_at is None and row.attempts == 1
            row.retry_at = utcnow()
        assert await bridge.dispatch_one(remote)
        assert not await bridge.dispatch_one(remote)
    assert requests[0] == requests[1]
    assert frozen["tracks"][0]["object"]["key"] == "interviews/x/mic-1.webm"
    async with get_sessionmaker()() as db:
        run = await db.get(AnalysisRun, run_id)
        assert run is not None and run.status.value == "queued"  # ACK не владеет состоянием


async def test_event_projection_replay_and_results(lead, seed_interview, storage_dir):
    _, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"
    run_id = (await client.post(base, json=CONSENT)).json()["run"]["id"]
    event = await complete_run(run_id)
    async with get_sessionmaker()() as db, db.begin():
        assert await processing.project_event(db, event) is False
        cursor = await db.get(ProcessingCursor, "events")
        assert cursor is not None and cursor.event_id == event.id
    state = (await client.get(base)).json()
    assert state["run"]["status"] == "done" and state["report_run_id"] == run_id
    assert state["can_start"] is True
    assert (await client.get(base + "/report")).json() == json.loads(REPORT)
    assert (await client.get(base + "/transcript")).json()["code"] == "transcript_not_found"
    manifest = (await client.get(f"/interviews/{seeded.interview_id}/manifest.json")).json()
    assert manifest["analysis"]["status"] == "done"
    archive = await client.get(f"/interviews/{seeded.interview_id}/archive.zip")
    assert "analysis/report.json" in zipfile.ZipFile(io.BytesIO(archive.content)).namelist()
    rerun = (await client.post(base, json=CONSENT)).json()
    assert rerun["report_run_id"] == run_id
    await complete_run(rerun["run"]["id"], error="no_usable_tracks")
    state = (await client.get(base)).json()
    assert state["run"]["status"] == "failed" and state["report_run_id"] == run_id


async def test_rejects_cross_job_result_and_identity(lead, seed_interview, storage_dir):
    _, client, seeded = await analysed(lead, seed_interview, storage_dir)
    run_id = (await client.post(f"/interviews/{seeded.interview_id}/analysis", json=CONSENT)).json()["run"]["id"]
    valid = await complete_run(run_id)
    for bad_job in (
        valid.job.model_copy(update={"workspace_id": uuid.uuid4()}),
        valid.job.model_copy(update={"files": [valid.job.files[0].model_copy(update={"key": "other/report.json"})]}),
    ):
        async with get_sessionmaker()() as db:
            with pytest.raises(ValueError):
                async with db.begin():
                    await processing.project_event(db, JobEvent(id=valid.id + 1, job=bad_job))
    async with get_sessionmaker()() as db:
        cursor = await db.get(ProcessingCursor, "events")
        assert cursor is not None and cursor.event_id == valid.id


async def test_sse_reconnect_uses_durable_cursor(lead, seed_interview, storage_dir):
    _, client, seeded = await analysed(lead, seed_interview, storage_dir)
    run_id = (await client.post(f"/interviews/{seeded.interview_id}/analysis", json=CONSENT)).json()["run"]["id"]
    event = await complete_run(run_id)
    urls = []

    def events(request):
        urls.append(str(request.url))
        return httpx.Response(200, text=f"event: job\nid: {event.id}\ndata: {event.model_dump_json()}\n\n")

    async with httpx.AsyncClient(transport=httpx.MockTransport(events), base_url="http://processor") as remote:
        for _ in range(2):
            with pytest.raises(ConnectionError):
                await bridge.consume_events(remote)
    assert all(f"after={event.id}" in url for url in urls)


async def test_browser_sse_has_initial_invalidation_and_filters_other_interviews(
    lead, seed_interview, storage_dir, monkeypatch
):
    from contextlib import asynccontextmanager

    from starlette.requests import Request

    _, client, seeded = await analysed(lead, seed_interview, storage_dir)
    queue = asyncio.Queue()
    filters = []

    @asynccontextmanager
    async def fake_listen(channel, *, payload_filter):
        filters.append(payload_filter)
        yield queue

    monkeypatch.setattr(analysis, "listen", fake_listen)

    async def receive():
        await asyncio.Event().wait()
        return {"type": "http.request"}

    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/analysis/events",
            "headers": [(b"cookie", f"ux_session={client.cookies['ux_session']}".encode())],
        },
        receive=receive,
    )
    stream = analysis.event_stream(request, seeded.interview_id)
    assert await anext(stream) == "event: changed\ndata: {}\n\n"
    await queue.put(str(seeded.interview_id))
    assert await anext(stream) == "event: changed\ndata: {}\n\n"
    assert filters == [str(seeded.interview_id)]
    await stream.aclose()


async def test_delivery_claim_survives_dispatcher_crash_without_busy_waiting(lead, seed_interview, storage_dir):
    _, client, seeded = await analysed(lead, seed_interview, storage_dir)
    run_id = (await client.post(f"/interviews/{seeded.interview_id}/analysis", json=CONSENT)).json()["run"]["id"]
    sending = asyncio.Event()

    async def blocked_send(_request):
        sending.set()
        await asyncio.Event().wait()
        return httpx.Response(500)

    async with httpx.AsyncClient(transport=httpx.MockTransport(blocked_send), base_url="http://processor") as remote:
        first = asyncio.create_task(bridge.dispatch_one(remote))
        await asyncio.wait_for(sending.wait(), timeout=2)
        try:
            delay = await bridge.next_retry_delay()
            assert delay is not None and 30 < delay <= 60
            assert not await bridge.dispatch_one(remote)
        finally:
            first.cancel()
            await asyncio.gather(first, return_exceptions=True)
    async with get_sessionmaker()() as db:
        row = await db.get(ProcessingSubmission, uuid.UUID(run_id))
        assert row is not None and row.submitted_at is None and row.attempts == 1
        # A replacement dispatcher has a durable wakeup deadline even when the first process died.
        assert row.retry_at > utcnow()
