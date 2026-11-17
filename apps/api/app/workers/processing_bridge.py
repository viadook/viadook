"""Надёжная HTTP-доставка снимков и SSE-проекция. Очередь расчёта принадлежит обработчику."""

import asyncio
import contextlib
import hashlib
import logging
from datetime import timedelta

import httpx
from sqlalchemy import func, select, text
from viadook_contracts.jobs import JobEvent, JobRequest, JobSnapshot

from app.core.clock import utcnow
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.notifications import listen
from app.models import ProcessingCursor, ProcessingSubmission
from app.services.processing import SUBMISSIONS_CHANNEL, canonical_json, headers, project_event
from app.storage import get_storage

log = logging.getLogger(__name__)


async def dispatch_one(client: httpx.AsyncClient) -> bool:
    """Короткая аренда доставки; HTTP не держит транзакцию или блокировку строки."""
    async with get_sessionmaker()() as db, db.begin():
        row = await db.scalar(
            select(ProcessingSubmission)
            .where(ProcessingSubmission.submitted_at.is_(None), ProcessingSubmission.retry_at <= utcnow())
            .order_by(ProcessingSubmission.retry_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if row is None:
            return False
        row.attempts += 1
        attempt, run_id = row.attempts, row.run_id
        request_data, bundle = row.request, row.bundle
        # После смерти диспетчера другая реплика повторит доставку по этому сохранённому сроку.
        row.retry_at = utcnow() + timedelta(seconds=60)
    error = None
    try:
        request = JobRequest.model_validate(request_data)
        data = canonical_json(bundle)
        if hashlib.sha256(data).hexdigest() != request.input.sha256 or len(data) != request.input.size_bytes:
            raise ValueError("frozen input digest mismatch")
        await get_storage().write(request.input.key, data)
        response = await client.post("/v1/jobs", json=request.model_dump(mode="json"))
        response.raise_for_status()
        snapshot = JobSnapshot.model_validate(response.json())
        if (snapshot.job_id, snapshot.workspace_id, snapshot.interview_id) != (
            request.job_id,
            request.workspace_id,
            request.interview_id,
        ):
            raise ValueError("processing acknowledgement identity mismatch")
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"[:600]
        log.warning("processing submission %s failed: %s", run_id, error)
    async with get_sessionmaker()() as db, db.begin():
        row = await db.scalar(
            select(ProcessingSubmission)
            .where(ProcessingSubmission.run_id == run_id, ProcessingSubmission.attempts == attempt)
            .with_for_update()
        )
        if row is not None and row.submitted_at is None:
            row.last_error = error
            if error is None:
                row.submitted_at = utcnow()
            else:
                row.retry_at = utcnow() + timedelta(seconds=min(60, 2 ** min(attempt, 6)))
            await db.execute(text("SELECT pg_notify(:channel, '')"), {"channel": SUBMISSIONS_CHANNEL})
    return True


async def next_retry_delay() -> float | None:
    async with get_sessionmaker()() as db:
        due = await db.scalar(
            select(func.min(ProcessingSubmission.retry_at)).where(ProcessingSubmission.submitted_at.is_(None))
        )
    return max(0.0, (due - utcnow()).total_seconds()) if due is not None else None


async def dispatch_loop() -> None:
    settings = get_settings()
    backoff = 1
    async with httpx.AsyncClient(
        base_url=settings.processing_url, headers=headers(settings), timeout=30, trust_env=False
    ) as client:
        while True:
            try:
                # Подписка предшествует чтению backlog: между коммитом и засыпанием нет потерянного пробуждения.
                async with listen(SUBMISSIONS_CHANNEL) as notifications:
                    backoff = 1
                    while True:
                        while await dispatch_one(client):
                            pass
                        delay = await next_retry_delay()
                        try:
                            value = await asyncio.wait_for(notifications.get(), timeout=delay)
                            if value is None:
                                raise ConnectionError("submission listener disconnected")
                        except TimeoutError:
                            pass  # таймер существует только для недоставленных заданий
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("processing dispatcher reconnecting")
                await asyncio.sleep(backoff)
                backoff = min(30, backoff * 2)


async def consume_events(client: httpx.AsyncClient) -> None:
    async with get_sessionmaker()() as db:
        cursor = await db.get(ProcessingCursor, "events")
        after = cursor.event_id if cursor else 0
    async with client.stream("GET", "/v1/events", params={"after": after}) as response:
        response.raise_for_status()
        data: list[str] = []
        async for line in response.aiter_lines():
            if line.startswith("data:"):
                data.append(line[5:].lstrip())
            elif not line and data:
                event = JobEvent.model_validate_json("\n".join(data))
                async with get_sessionmaker()() as db, db.begin():
                    await project_event(db, event)
                data.clear()
    raise ConnectionError("processing event stream ended")


async def events_loop() -> None:
    settings = get_settings()
    backoff = 1
    async with httpx.AsyncClient(
        base_url=settings.processing_url,
        headers=headers(settings),
        timeout=httpx.Timeout(30, read=45),
        trust_env=False,
    ) as client:
        while True:
            try:
                await consume_events(client)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("processing event stream reconnecting")
                await asyncio.sleep(backoff)
                backoff = min(30, backoff * 2)


def start_processing_bridge() -> list[asyncio.Task[None]]:
    if not get_settings().processing_bridge_enabled:
        return []
    return [
        asyncio.create_task(dispatch_loop(), name="processing-submissions"),
        asyncio.create_task(events_loop(), name="processing-events"),
    ]


async def stop_processing_bridge(tasks: list[asyncio.Task[None]]) -> None:
    for task in tasks:
        task.cancel()
    for task in tasks:
        with contextlib.suppress(asyncio.CancelledError):
            await task
