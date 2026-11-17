"""Private, authenticated processing protocol. Public authorization stays in the interview service."""

import asyncio
import secrets
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated
from uuid import UUID

import asyncpg
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from viadook_contracts.jobs import JobRequest, JobSnapshot

from viadook_processing.config import Settings
from viadook_processing.objects import Objects
from viadook_processing.store import ConflictError, Notifications, Store
from viadook_processing.worker import Worker


def create_app(settings: Settings | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        config = settings or Settings()  # pyright: ignore[reportCallIssue]
        app.state.settings = config
        pool = await asyncpg.create_pool(config.database_url, min_size=1, max_size=10)
        assert pool is not None
        notifications = Notifications(config.database_url)
        tasks: list[asyncio.Task] = []
        try:
            store = Store(pool, config.lease_seconds, config.max_attempts)
            await store.bootstrap()
            # Commit LISTEN first, then let workers/readers inspect durable state.
            await notifications.connect()
            app.state.store, app.state.notifications = store, notifications
            tasks.append(asyncio.create_task(notifications.maintain(), name="processing-listener"))
            if config.worker_enabled:
                worker = Worker(store, notifications, Objects(config), config)
                tasks.append(asyncio.create_task(worker.serve(), name="processing-worker"))
            app.state.background_tasks = tasks
            yield
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await notifications.close()
            await pool.close()

    app = FastAPI(title="viadook processing", version="1", lifespan=lifespan)
    if settings is not None:
        app.state.settings = settings

    async def authenticate(request: Request, authorization: Annotated[str | None, Header()] = None) -> None:
        expected = request.app.state.settings.api_token.get_secret_value()
        if authorization is None or not secrets.compare_digest(authorization, f"Bearer {expected}"):
            raise HTTPException(401, "unauthorized", headers={"WWW-Authenticate": "Bearer"})

    auth = [Depends(authenticate)]

    @app.exception_handler(HTTPException)
    async def problem(_: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            media_type="application/problem+json",
            headers=exc.headers,
            content={"type": "about:blank", "status": exc.status_code, "code": str(exc.detail)},
        )

    @app.exception_handler(RequestValidationError)
    async def validation_problem(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            media_type="application/problem+json",
            content={"type": "about:blank", "status": 422, "code": "invalid_request"},
        )

    @app.get("/health")
    async def health(request: Request) -> dict[str, str]:
        store = request.app.state.store
        await store.pool.fetchval("SELECT 1")
        tasks = request.app.state.background_tasks
        if any(task.done() for task in tasks) or request.app.state.notifications.disconnected.is_set():
            raise HTTPException(503, "processing_unavailable")
        return {"status": "ok"}

    @app.get("/v1/capabilities", dependencies=auth)
    def capabilities(request: Request) -> dict:
        from viadook_processing import media_tools
        from viadook_processing.experimental import optional

        config = request.app.state.settings
        ffmpeg = media_tools.ffmpeg_path(config.ffmpeg) is not None
        return {
            "ffmpeg": ffmpeg,
            "transcript": ffmpeg
            and optional.import_faster_whisper() is not None
            and (optional.whisper_model_dir(config.models_dir, config.whisper_model) / "model.bin").is_file(),
            "face": ffmpeg
            and optional.import_mediapipe() is not None
            and optional.face_model_path(config.models_dir).is_file(),
            "schema_version": 1,
            "engines": ["experimental-v1"],
            "experimental": True,
            "description": "Экспериментальный набор модулей; достоверность оценки эмоций не подтверждена.",
            "event_transport": "sse",
        }

    @app.post("/v1/jobs", dependencies=auth, status_code=202)
    async def submit(body: JobRequest, request: Request) -> JobSnapshot:
        try:
            return await request.app.state.store.submit(body)
        except ConflictError as exc:
            raise HTTPException(409, "job_payload_conflict") from exc

    @app.get("/v1/jobs/{job_id}", dependencies=auth)
    async def get_job(job_id: UUID, request: Request) -> JobSnapshot:
        result = await request.app.state.store.get(job_id)
        if result is None:
            raise HTTPException(404, "job_not_found")
        return result

    @app.get("/v1/events", dependencies=auth)
    async def events(
        request: Request,
        after: Annotated[int, Query(ge=0)] = 0,
        last_event_id: Annotated[int | None, Header(ge=0)] = None,
    ) -> StreamingResponse:
        cursor = max(after, last_event_id or 0)

        async def stream() -> AsyncIterator[str]:
            nonlocal cursor
            async with request.app.state.notifications.subscribe() as wake:
                yield ": connected\n\n"
                while True:
                    wake.clear()
                    batch = await request.app.state.store.events(cursor)
                    for event in batch:
                        yield f"id: {event.id}\nevent: job\ndata: {event.model_dump_json()}\n\n"
                        cursor = event.id
                    if batch:
                        continue
                    # Keepalive only writes bytes; it never polls durable state.
                    while not wake.is_set():
                        try:
                            await asyncio.wait_for(wake.wait(), timeout=15)
                        except TimeoutError:
                            yield ": keepalive\n\n"

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
        )

    return app


app = create_app()
