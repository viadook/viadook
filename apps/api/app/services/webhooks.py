"""Обработка вебхуков медиасервера (ADR 0008). Ошибки сверки не должны превращаться в повторные доставки вебхука."""

import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.media.base import MediaEvent, MediaServer
from app.models import Interview
from app.services import interview_state, recording
from app.storage.base import StorageBackend

log = logging.getLogger(__name__)

PARTICIPANT_EVENTS = {"participant_joined", "participant_left", "participant_connection_aborted"}
TRACK_EVENTS = {"track_published", "track_unpublished"}


async def handle_media_event(db: AsyncSession, media: MediaServer, storage: StorageBackend, event: MediaEvent) -> None:
    try:
        if event.event.startswith("egress_"):
            await recording.on_egress_event(db, storage, event)
            return
        if not event.room:
            return
        interview = await db.scalar(select(Interview).where(Interview.livekit_room == event.room))
        if interview is None:
            return
        if event.event in PARTICIPANT_EVENTS:
            await interview_state.on_participant_event(db, media, storage, interview.id, event.event, event.identity)
        elif event.event in TRACK_EVENTS:
            await interview_state.sync_interview(
                db, media, storage, interview.id, immediate=event.event == "track_unpublished"
            )
    except Exception:
        # Состояние догонит периодическая сверка; вебхук подтверждаем, чтобы медиасервер не повторял доставку
        log.exception("webhook handling failed: %s", event.event)
