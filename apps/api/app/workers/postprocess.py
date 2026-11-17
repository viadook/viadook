"""Фоновая обработка записей с устройств: закрытие недогруженных и точное совмещение со шкалой сервера."""

import asyncio
import logging

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.services import local_recordings, local_sync
from app.storage import get_storage

log = logging.getLogger(__name__)


async def postprocess_once() -> tuple[int, int]:
    """Один проход. -> (закрыто недогруженных, совмещено по звуку)."""
    settings, storage = get_settings(), get_storage()
    sessionmaker = get_sessionmaker()
    async with sessionmaker() as s, s.begin():
        closed = await local_recordings.close_stale(s, storage, settings)
    async with sessionmaker() as s, s.begin():
        aligned = await local_sync.align_pending(s, storage, settings)
    async with sessionmaker() as s, s.begin():
        await local_recordings.cleanup_completed(s, storage)
    return closed, aligned


async def _loop() -> None:
    interval = get_settings().postprocess_interval_seconds
    while True:
        try:
            await postprocess_once()
        except Exception:
            log.exception("postprocess pass failed")
        await asyncio.sleep(interval)


def start_postprocess() -> asyncio.Task | None:
    if not get_settings().postprocess_enabled:
        return None
    return asyncio.create_task(_loop(), name="postprocess")


async def stop_postprocess(task: asyncio.Task | None) -> None:
    if task is None:
        return
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass
