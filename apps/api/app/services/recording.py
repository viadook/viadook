"""Запись: track egress на каждую обязательную дорожку, сегменты после обрывов (RECORDING_AND_SYNC.md, ADR 0009)."""

import logging
import mimetypes
import uuid
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.media.base import MediaEvent, MediaServer, MediaTrack
from app.models import Interview, InterviewSource, RecordingSegment
from app.models.enums import SegmentStatus, Source, SourceState
from app.storage.base import StorageBackend

log = logging.getLogger(__name__)

RESPONDENT, INTERVIEWER = "respondent", "interviewer"
# Источники интервьюера, которые пишем обычным потоком (Вопрос 4)
INTERVIEWER_SOURCES = (Source.CAMERA, Source.MICROPHONE)


RETRY_AFTER_FAILURE = timedelta(seconds=5)


def _wanted_tracks(
    sources: list[InterviewSource], obs
) -> tuple[set[str], dict[str, tuple[str, str, Source, MediaTrack]]]:
    """-> (sid, которые нужно продолжать писать; sid -> описание того, что можно запустить сейчас).

    Пока источник числится live (в том числе во время гашения дребезга), запись не останавливаем; стартуем только
    по дорожкам, реально видимым в комнате.
    """
    keep: set[str] = set()
    startable: dict[str, tuple[str, str, Source, MediaTrack]] = {}
    for s in sources:
        if s.state == SourceState.LIVE and s.track_sid:
            keep.add(s.track_sid)
        track = obs.tracks.get((RESPONDENT, s.device_key, s.source))
        if s.state == SourceState.LIVE and track is not None and not track.muted:
            keep.add(track.sid)
            startable[track.sid] = (RESPONDENT, s.device_key, s.source, track)
    for source in INTERVIEWER_SOURCES:
        track = obs.tracks.get((INTERVIEWER, "computer", source))
        if track is not None and not track.muted:
            keep.add(track.sid)
            startable[track.sid] = (INTERVIEWER, "computer", source, track)
    return keep, startable


async def ensure_recordings(
    db: AsyncSession,
    media: MediaServer,
    storage: StorageBackend,
    interview: Interview,
    obs,
    sources: list[InterviewSource],
) -> None:
    """Приводит записи в соответствие с наблюдением: стартует недостающие, останавливает лишние. Идемпотентно."""
    if not interview.livekit_room:
        return
    keep, startable = _wanted_tracks(sources, obs)
    now = utcnow()
    segments = list(
        (await db.scalars(select(RecordingSegment).where(RecordingSegment.interview_id == interview.id))).all()
    )
    active = {s.track_sid: s for s in segments if s.status == SegmentStatus.RECORDING and s.track_sid}
    recently_failed = {
        s.track_sid
        for s in segments
        if s.status == SegmentStatus.FAILED and s.track_sid and s.ended_at and now - s.ended_at < RETRY_AFTER_FAILURE
    }

    for sid, seg in active.items():
        if sid not in keep:
            await _stop_segment(media, seg)

    for sid, (role, device, source, track) in startable.items():
        if sid in active or sid in recently_failed:
            continue
        number = (
            await db.scalar(
                select(func.coalesce(func.max(RecordingSegment.segment_no), 0)).where(
                    RecordingSegment.interview_id == interview.id,
                    RecordingSegment.device_key == device,
                    RecordingSegment.role == role,
                    RecordingSegment.source == source,
                )
            )
            or 0
        ) + 1
        key = f"interviews/{interview.id}/{role}-{device}-{source.value}-{number}"
        seg = RecordingSegment(
            workspace_id=interview.workspace_id,
            interview_id=interview.id,
            device_key=device,
            role=role,
            source=source,
            kind=track.kind,
            segment_no=number,
            track_sid=sid,
            storage_key=key,  # уточняется по результату Egress (расширение файла)
            started_at=now,  # уточняется вебхуком egress (серверные часы медиасервера)
            status=SegmentStatus.RECORDING,
        )
        db.add(seg)
        try:
            seg.egress_id = await media.start_track_egress(
                room=interview.livekit_room, track_sid=sid, filepath=storage.egress_filepath(key)
            )
        except Exception as exc:
            log.exception("start_track_egress failed for %s", sid)
            seg.status, seg.error, seg.ended_at = SegmentStatus.FAILED, str(exc)[:500], utcnow()
        await db.flush()


async def _stop_segment(media: MediaServer, seg: RecordingSegment) -> None:
    """Просим Egress остановиться; итоговые данные файла придут вебхуком egress_ended."""
    seg.status = SegmentStatus.COMPLETED  # предварительно; размер и длительность уточнит вебхук
    seg.ended_at = utcnow()
    if seg.egress_id:
        try:
            await media.stop_egress(seg.egress_id)
        except Exception:
            log.warning("stop_egress failed for %s (already ended?)", seg.egress_id)


async def stop_all_segments(db: AsyncSession, media: MediaServer, interview: Interview) -> None:
    for seg in (
        await db.scalars(
            select(RecordingSegment).where(
                RecordingSegment.interview_id == interview.id, RecordingSegment.status == SegmentStatus.RECORDING
            )
        )
    ).all():
        await _stop_segment(media, seg)


async def on_egress_event(db: AsyncSession, storage: StorageBackend, event: MediaEvent) -> uuid.UUID | None:
    """egress_started / egress_updated / egress_ended -> уточняем сегмент. Возвращает id интервью, если нашли."""
    if not event.egress_id:
        return None
    seg = await db.scalar(
        select(RecordingSegment).where(RecordingSegment.egress_id == event.egress_id).with_for_update()
    )
    if seg is None:
        return None
    file = event.file
    if file is not None:
        if file.started_at:
            seg.started_at = file.started_at
        if file.ended_at:
            seg.ended_at = file.ended_at
        if file.duration_ms is not None:
            seg.duration_ms = file.duration_ms
        if file.size_bytes is not None:
            seg.size_bytes = file.size_bytes
        if file.filename:
            seg.storage_key = storage.key_from_egress_path(file.filename)
            seg.mime_type = mimetypes.guess_type(file.filename)[0] or seg.mime_type
    if event.event == "egress_ended":
        if event.egress_ok is False:
            seg.status, seg.error = SegmentStatus.FAILED, event.egress_error or "egress failed"
        else:
            seg.status = SegmentStatus.COMPLETED
            if seg.ended_at is None:
                seg.ended_at = utcnow()
    return seg.interview_id
