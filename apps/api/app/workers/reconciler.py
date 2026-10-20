"""Фоновая сверка состояния идущих интервью с медиасервером (ADR 0008).

Нужна, потому что у LiveKit нет вебхука на mute и вебхуки могут потеряться. Раз в `reconcile_interval_seconds`
для каждого интервью в статусах waiting/running/paused запрашиваем участников и применяем результат под блокировкой.
"""

import asyncio
import logging

from sqlalchemy import select

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.media import get_media_server
from app.models import Interview
from app.models.enums import ACTIVE_STATUSES
from app.services.interview_state import sync_interview
from app.storage import get_storage

log = logging.getLogger(__name__)


async def reconcile_once() -> int:
    """Один проход по идущим интервью. Возвращает число обработанных."""
    media, storage = get_media_server(), get_storage()
    sessionmaker = get_sessionmaker()
    async with sessionmaker() as s:
        ids = list(
            (
                await s.scalars(
                    select(Interview.id).where(
                        Interview.status.in_(ACTIVE_STATUSES), Interview.livekit_room.is_not(None)
                    )
                )
            ).all()
        )
    for interview_id in ids:
        try:
            async with sessionmaker() as s, s.begin():
                await sync_interview(s, media, storage, interview_id)
        except Exception:
            log.exception("reconcile failed for %s", interview_id)
    return len(ids)


async def _loop() -> None:
    interval = get_settings().reconcile_interval_seconds
    while True:
        try:
            await reconcile_once()
        except Exception:
            log.exception("reconcile pass failed")
        await asyncio.sleep(interval)


def start_reconciler() -> asyncio.Task | None:
    if not get_settings().reconciler_enabled:
        return None
    return asyncio.create_task(_loop(), name="reconciler")


async def stop_reconciler(task: asyncio.Task | None) -> None:
    if task is None:
        return
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass
