"""Граница API и отдельного процесса экспериментального анализа."""

import asyncio
import uuid
from unittest.mock import AsyncMock

import pytest

from app.main import create_app, lifespan
from app.workers import analysis, postprocess, reconciler


async def test_api_does_not_start_analysis_worker(monkeypatch):
    def unexpected_start():
        pytest.fail("API must leave the analysis queue to the standalone worker")

    monkeypatch.setattr(analysis, "start_analysis_worker", unexpected_start, raising=False)
    monkeypatch.setattr(reconciler, "start_reconciler", lambda: None)
    monkeypatch.setattr(postprocess, "start_postprocess", lambda: None)
    async with lifespan(create_app()):
        pass


async def test_standalone_worker_waits_for_shutdown_and_cleans_up(monkeypatch):
    started, stop, cancelled = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def process_queue():
        started.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    engine = AsyncMock()
    monkeypatch.setattr(analysis, "_loop", process_queue)
    monkeypatch.setattr(analysis, "get_engine", lambda: engine, raising=False)
    serve = getattr(analysis, "serve", None)
    assert serve is not None, "The standalone worker needs a lifecycle independent of the API"
    task = asyncio.create_task(serve(stop))
    await asyncio.wait_for(started.wait(), timeout=1)
    assert not task.done()
    stop.set()
    await asyncio.wait_for(task, timeout=1)
    assert cancelled.is_set()
    engine.dispose.assert_awaited_once()


async def test_downloading_inputs_keeps_the_job_lease_alive(monkeypatch, tmp_path):
    from app.core.config import Settings

    async def slow_prepare(*_):
        await asyncio.sleep(1.1)
        return tmp_path / "job.json"

    update = AsyncMock()
    monkeypatch.setattr(analysis, "_prepare", slow_prepare)
    monkeypatch.setattr(analysis, "_update", update)
    from app.storage.local import LocalStorage

    result = await analysis._prepare_active(uuid.uuid4(), Settings(), LocalStorage(tmp_path, "/out"), tmp_path, 2)
    assert result == tmp_path / "job.json"
    assert update.await_count >= 1
    assert update.call_args.kwargs["attempt"] == 2
    assert update.call_args.kwargs["phase"] == "prepare"
