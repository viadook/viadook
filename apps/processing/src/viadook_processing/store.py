"""Durable FIFO and commit-ordered change log, private to the processing service."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from importlib.resources import files
from typing import Any
from uuid import UUID, uuid4

import asyncpg
from viadook_contracts.jobs import JobEvent, JobRequest, JobSnapshot

EVENT_LOCK = 476391206
CHANNEL = "processing_changed"


class ConflictError(Exception):
    pass


class LostLeaseError(Exception):
    pass


@dataclass(frozen=True)
class Claim:
    request: JobRequest
    attempt_id: UUID
    attempt: int


class Store:
    def __init__(self, pool: asyncpg.Pool, lease_seconds: int = 60, max_attempts: int = 3):
        self.pool = pool
        self.lease_seconds = lease_seconds
        self.max_attempts = max_attempts

    async def bootstrap(self) -> None:
        sql = files("viadook_processing").joinpath("bootstrap.sql").read_text()
        async with self.pool.acquire() as conn, conn.transaction():
            # Serialize simultaneous replica startup, including index creation.
            await conn.execute("SELECT pg_advisory_xact_lock($1)", EVENT_LOCK)
            await conn.execute(sql)

    async def _event(self, conn: asyncpg.Connection | asyncpg.pool.PoolConnectionProxy, job: JobSnapshot) -> None:
        # Allocate the sequence only after obtaining the lock, held until COMMIT.
        # Without this a reconnecting SSE reader can skip an earlier uncommitted id.
        await conn.execute("SELECT pg_advisory_xact_lock($1)", EVENT_LOCK)
        await conn.execute(
            "INSERT INTO processing_events(job_id,snapshot) VALUES($1,$2::jsonb)",
            job.job_id,
            job.model_dump_json(),
        )
        await conn.execute("SELECT pg_notify($1, '')", CHANNEL)

    async def submit(self, request: JobRequest) -> JobSnapshot:
        snapshot = JobSnapshot(
            job_id=request.job_id,
            workspace_id=request.workspace_id,
            interview_id=request.interview_id,
            status="queued",
            created_at=datetime.now(UTC),
        )
        async with self.pool.acquire() as conn, conn.transaction():
            inserted = await conn.fetchval(
                """INSERT INTO processing_jobs(job_id,request,snapshot,status)
                   VALUES($1,$2::jsonb,$3::jsonb,'queued') ON CONFLICT(job_id) DO NOTHING RETURNING job_id""",
                request.job_id,
                request.model_dump_json(),
                snapshot.model_dump_json(),
            )
            if inserted:
                await self._event(conn, snapshot)
                return snapshot
            row = await conn.fetchrow("SELECT request,snapshot FROM processing_jobs WHERE job_id=$1", request.job_id)
            assert row is not None
            if JobRequest.model_validate_json(row["request"]) != request:
                raise ConflictError(str(request.job_id))
            return JobSnapshot.model_validate_json(row["snapshot"])

    async def get(self, job_id: UUID) -> JobSnapshot | None:
        raw = await self.pool.fetchval("SELECT snapshot FROM processing_jobs WHERE job_id=$1", job_id)
        return JobSnapshot.model_validate_json(raw) if raw else None

    async def events(self, after: int, limit: int = 200) -> list[JobEvent]:
        rows = await self.pool.fetch(
            "SELECT id,snapshot FROM processing_events WHERE id>$1 ORDER BY id LIMIT $2", after, limit
        )
        return [JobEvent(id=row["id"], job=JobSnapshot.model_validate_json(row["snapshot"])) for row in rows]

    async def claim(self) -> Claim | None:
        async with self.pool.acquire() as conn, conn.transaction():
            row = await conn.fetchrow(
                """SELECT * FROM processing_jobs WHERE status='queued'
                   ORDER BY queue_order LIMIT 1 FOR UPDATE SKIP LOCKED"""
            )
            if row is None:
                return None
            attempt_id = uuid4()
            attempt = row["attempts"] + 1
            snapshot = JobSnapshot.model_validate_json(row["snapshot"]).model_copy(
                update={
                    "status": "running",
                    "attempts": attempt,
                    "phase": "prepare",
                    "progress": 0.0,
                    "started_at": datetime.now(UTC),
                    "error_code": None,
                    "error_detail": None,
                }
            )
            await conn.execute(
                """UPDATE processing_jobs SET status='running',attempts=$2,attempt_id=$3,
                   lease_until=clock_timestamp()+make_interval(secs => $4),snapshot=$5::jsonb WHERE job_id=$1""",
                snapshot.job_id,
                attempt,
                attempt_id,
                self.lease_seconds,
                snapshot.model_dump_json(),
            )
            await self._event(conn, snapshot)
            return Claim(JobRequest.model_validate_json(row["request"]), attempt_id, attempt)

    async def heartbeat(self, claim: Claim) -> None:
        updated = await self.pool.fetchval(
            """UPDATE processing_jobs SET lease_until=clock_timestamp()+make_interval(secs => $3)
               WHERE job_id=$1 AND attempt_id=$2 AND status='running' AND lease_until>clock_timestamp()
               RETURNING job_id""",
            claim.request.job_id,
            claim.attempt_id,
            self.lease_seconds,
        )
        if updated is None:
            raise LostLeaseError(str(claim.request.job_id))

    async def update(self, claim: Claim, **values: Any) -> JobSnapshot:
        async with self.pool.acquire() as conn, conn.transaction():
            row = await conn.fetchrow(
                """SELECT snapshot FROM processing_jobs WHERE job_id=$1 AND attempt_id=$2
                   AND status='running' AND lease_until>clock_timestamp() FOR UPDATE""",
                claim.request.job_id,
                claim.attempt_id,
            )
            if row is None:
                raise LostLeaseError(str(claim.request.job_id))
            current = JobSnapshot.model_validate_json(row["snapshot"])
            # Validate updates too; model_copy alone bypasses Pydantic validation.
            snapshot = JobSnapshot.model_validate({**current.model_dump(), **values})
            await conn.execute(
                "UPDATE processing_jobs SET snapshot=$2::jsonb,status=$3 WHERE job_id=$1",
                claim.request.job_id,
                snapshot.model_dump_json(),
                snapshot.status,
            )
            await self._event(conn, snapshot)
            return snapshot

    async def recover(self) -> int:
        async with self.pool.acquire() as conn, conn.transaction():
            rows = await conn.fetch(
                """SELECT * FROM processing_jobs WHERE status='running' AND lease_until<=clock_timestamp()
                   ORDER BY queue_order FOR UPDATE SKIP LOCKED"""
            )
            for row in rows:
                terminal = row["attempts"] >= self.max_attempts
                snapshot = JobSnapshot.model_validate_json(row["snapshot"]).model_copy(
                    update={
                        "status": "failed" if terminal else "queued",
                        "phase": None,
                        "progress": 0.0,
                        "error_code": "interrupted" if terminal else None,
                        "error_detail": None,
                        "finished_at": datetime.now(UTC) if terminal else None,
                    }
                )
                await conn.execute(
                    """UPDATE processing_jobs SET status=$2,snapshot=$3::jsonb,
                       attempt_id=NULL,lease_until=NULL WHERE job_id=$1""",
                    row["job_id"],
                    snapshot.status,
                    snapshot.model_dump_json(),
                )
                await self._event(conn, snapshot)
            return len(rows)

    async def next_lease_delay(self) -> float | None:
        value = await self.pool.fetchval(
            "SELECT EXTRACT(EPOCH FROM min(lease_until)-clock_timestamp()) FROM processing_jobs WHERE status='running'"
        )
        return max(0.01, float(value)) if value is not None else None


class Notifications:
    """LISTEN before reading state. Notifications are hints; durable rows are truth."""

    def __init__(self, database_url: str):
        self.database_url = database_url
        self.listeners: set[asyncio.Event] = set()
        self.conn: asyncpg.Connection | None = None
        self.disconnected = asyncio.Event()

    def wake(self, *_: Any) -> None:
        for listener in self.listeners:
            listener.set()

    async def connect(self) -> None:
        self.conn = await asyncpg.connect(self.database_url)
        assert self.conn is not None
        await self.conn.add_listener(CHANNEL, self.wake)
        self.conn.add_termination_listener(lambda _: (self.disconnected.set(), self.wake()))
        self.disconnected.clear()
        self.wake()

    @asynccontextmanager
    async def subscribe(self) -> AsyncIterator[asyncio.Event]:
        event = asyncio.Event()
        self.listeners.add(event)
        try:
            yield event
        finally:
            self.listeners.discard(event)

    async def maintain(self) -> None:
        while True:
            await self.disconnected.wait()
            try:
                await self.connect()
            except (OSError, TimeoutError, asyncpg.PostgresError):
                # Reconnection backoff is only for a broken connection, not job polling.
                await asyncio.sleep(1)

    async def close(self) -> None:
        if self.conn is not None:
            await self.conn.close()
