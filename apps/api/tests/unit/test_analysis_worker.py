"""API запускает доставку/проекцию, вычисления принадлежат отдельному сервису."""

import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

from app.main import create_app, lifespan
from app.workers import postprocess, processing_bridge, reconciler


async def test_api_starts_and_stops_processing_bridge(monkeypatch):
    monkeypatch.setattr(reconciler, "start_reconciler", lambda: None)
    monkeypatch.setattr(postprocess, "start_postprocess", lambda: None)
    tasks = []
    monkeypatch.setattr(processing_bridge, "start_processing_bridge", lambda: tasks)
    stopped = AsyncMock()
    monkeypatch.setattr(processing_bridge, "stop_processing_bridge", stopped)
    async with lifespan(create_app()):
        pass
    stopped.assert_awaited_once_with(tasks)


async def test_dispatcher_waits_for_notify_without_idle_polling(monkeypatch):
    notifications = asyncio.Queue()
    ready = asyncio.Event()
    dispatch = AsyncMock(return_value=False)
    delay = AsyncMock(return_value=None)

    @asynccontextmanager
    async def listener(_channel):
        ready.set()
        yield notifications

    monkeypatch.setattr(processing_bridge, "listen", listener)
    monkeypatch.setattr(processing_bridge, "dispatch_one", dispatch)
    monkeypatch.setattr(processing_bridge, "next_retry_delay", delay)
    task = asyncio.create_task(processing_bridge.dispatch_loop())
    try:
        await ready.wait()
        await asyncio.sleep(0.05)
        assert dispatch.await_count == 1
        await notifications.put("new-job")
        await asyncio.sleep(0.05)
        assert dispatch.await_count == 2
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
