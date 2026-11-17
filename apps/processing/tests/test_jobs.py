import asyncio
from datetime import UTC, datetime
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from fastapi.routing import APIRoute
from pydantic import ValidationError
from starlette.requests import Request
from viadook_contracts.jobs import InputBundle, JobEvent, JobRequest, ObjectRef

from viadook_processing.main import create_app
from viadook_processing.store import ConflictError, LostLeaseError, Notifications
from viadook_processing.worker import Worker


def request_job(**values) -> JobRequest:
    return JobRequest(
        job_id=uuid4(),
        workspace_id=uuid4(),
        interview_id=uuid4(),
        input=ObjectRef(bucket="viadook-recordings", key="inputs/bundle.json", size_bytes=2, sha256="a" * 64),
        output_prefix="results/isolated",
        requested_at=datetime.now(UTC),
        **values,
    )


def test_bundle_allows_size_only_track_refs_and_rejects_duplicate_track_ids():
    track = {"track_id": "mic", "object": {"bucket": "tracks", "key": "a.webm", "size_bytes": 4}}
    bundle = InputBundle.model_validate({"manifest": {}, "tracks": [track], "analysis_consent": False})
    assert bundle.tracks[0].object.sha256 is None
    with pytest.raises(ValidationError, match="duplicate"):
        InputBundle.model_validate({"manifest": {}, "tracks": [track, track], "analysis_consent": True})


def test_job_requires_input_checksum_and_utc_and_safe_keys():
    body = request_job().model_dump(mode="json")
    body["input"]["sha256"] = None
    with pytest.raises(ValidationError, match="requires sha256"):
        JobRequest.model_validate(body)
    for key in ["/root", "a/../b", "a//b", "a/./b", "a\\b", "a/"]:
        with pytest.raises(ValidationError):
            ObjectRef(bucket="bucket", key=key, size_bytes=0)
    body = request_job().model_dump(mode="json")
    body["requested_at"] = "2026-01-01T00:00:00+03:00"
    with pytest.raises(ValidationError, match="UTC"):
        JobRequest.model_validate(body)


async def test_http_auth_and_validation(settings):
    app = create_app(settings)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        for path in ["/v1/capabilities", "/v1/events", f"/v1/jobs/{uuid4()}"]:
            response = await client.get(path)
            assert response.status_code == 401
            assert response.headers["content-type"] == "application/problem+json"
        response = await client.post("/v1/jobs", json=request_job().model_dump(mode="json"))
        assert response.status_code == 401
        response = await client.post(
            "/v1/jobs", json={}, headers={"Authorization": "Bearer viadook_test_processing_token"}
        )
        assert response.status_code == 422 and response.json()["code"] == "invalid_request"


@pytest.mark.integration
async def test_submit_concurrently_is_idempotent_and_conflicts_are_rejected(store):
    request = request_job()
    snapshots = await asyncio.gather(*(store.submit(request) for _ in range(8)))
    assert len({s.created_at for s in snapshots}) == 1
    assert len(await store.events(0)) == 1
    with pytest.raises(ConflictError):
        await store.submit(request.model_copy(update={"parameters": {"face": False}}))
    assert await store.get(request.job_id) == snapshots[0]


@pytest.mark.integration
async def test_fifo_claims_and_bounded_lease_retry_fencing(store):
    first, second = request_job(), request_job()
    await store.submit(first)
    await store.submit(second)
    one = await store.claim()
    two = await store.claim()
    assert one is not None and two is not None
    assert one.request.job_id == first.job_id and two.request.job_id == second.job_id
    assert await store.claim() is None
    await store.pool.execute(
        "UPDATE processing_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE job_id=$1", first.job_id
    )
    with pytest.raises(LostLeaseError):
        await store.heartbeat(one)
    with pytest.raises(LostLeaseError):
        await store.update(one, status="done")
    assert await store.recover() == 1
    retry = await store.claim()
    assert retry is not None and retry.attempt == 2 and retry.attempt_id != one.attempt_id
    with pytest.raises(LostLeaseError):
        await store.update(one, progress=0.9)
    await store.pool.execute(
        "UPDATE processing_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE job_id=$1", first.job_id
    )
    assert await store.recover() == 1
    snapshot = await store.get(first.job_id)
    assert snapshot is not None and snapshot.status == "failed" and snapshot.error_code == "interrupted"
    assert await store.claim() is None


@pytest.mark.integration
async def test_event_commit_order_prevents_cursor_skipping(store):
    first, second = request_job(), request_job()
    await store.submit(first)
    one = await store.get(first.job_id)
    assert one is not None
    async with store.pool.acquire() as conn:
        tx = conn.transaction()
        await tx.start()
        await store._event(conn, one)
        blocked = asyncio.create_task(store.submit(second))
        # A durable reader cannot observe the later event while earlier id is uncommitted.
        await asyncio.sleep(0.01)
        visible = await store.events(1)
        assert visible == []
        assert not blocked.done()
        await tx.commit()
        await blocked
    events = await store.events(1)
    assert [event.id for event in events] == [2, 3]
    assert events[0].job.job_id == first.job_id
    assert events[1].job.job_id == second.job_id


@pytest.mark.integration
async def test_http_submission_and_sse_replay_cursor(store, settings):
    app = create_app(settings)
    hub = Notifications("unused")
    app.state.store, app.state.notifications = store, hub
    headers = {"Authorization": "Bearer viadook_test_processing_token"}
    body = request_job().model_dump(mode="json")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        first = await client.post("/v1/jobs", json=body, headers=headers)
        again = await client.post("/v1/jobs", json=body, headers=headers)
        assert first.status_code == again.status_code == 202
        assert first.json() == again.json()
        body["parameters"] = {"face": False}
        assert (await client.post("/v1/jobs", json=body, headers=headers)).status_code == 409
        assert (await client.get(f"/v1/jobs/{uuid4()}", headers=headers)).status_code == 404
    claim = await store.claim()
    assert claim is not None
    await store.update(claim, phase="audio", progress=0.25)
    # Consume the same generator the HTTP StreamingResponse sends; no buffering proxy involved.
    endpoint = next(
        route.endpoint for route in app.routes if isinstance(route, APIRoute) and route.path == "/v1/events"
    )
    response = await endpoint(Request({"type": "http", "app": app}), after=1, last_event_id=None)
    stream = response.body_iterator
    try:
        assert await anext(stream) == ": connected\n\n"
        replayed = [await anext(stream), await anext(stream)]
        assert [JobEvent.model_validate_json(raw.split("data: ")[1]).id for raw in replayed] == [2, 3]
        assert "\nevent: job\n" in replayed[0]
    finally:
        await stream.aclose()
    assert hub.listeners == set()


async def test_idle_worker_does_not_poll(settings):
    hub = Notifications("unused")
    calls = []

    class EmptyStore:
        async def recover(self):
            calls.append("recover")

        async def claim(self):
            calls.append("claim")
            return None

        async def next_lease_delay(self):
            calls.append("deadline")
            return None

    worker = Worker(cast(Any, EmptyStore()), hub, cast(Any, None), settings)
    task = asyncio.create_task(worker.serve())
    try:
        await asyncio.sleep(0.01)
        assert calls == ["recover", "claim", "deadline"]
        await asyncio.sleep(0.03)
        assert len(calls) == 3
        hub.wake()
        await asyncio.sleep(0.01)
        assert calls == ["recover", "claim", "deadline"] * 2
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_worker_recovers_after_transient_database_disconnect(settings):
    hub = Notifications("unused")
    ready = asyncio.Event()

    class ReconnectingStore:
        calls = 0

        async def recover(self):
            self.calls += 1
            if self.calls == 1:
                raise OSError("temporary database disconnect")

        async def claim(self):
            ready.set()
            return None

        async def next_lease_delay(self):
            return None

    store = ReconnectingStore()
    worker = Worker(cast(Any, store), hub, cast(Any, None), settings)
    task = asyncio.create_task(worker.serve())
    try:
        await asyncio.wait_for(ready.wait(), timeout=2)
        assert store.calls == 2
        assert not task.done()
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
