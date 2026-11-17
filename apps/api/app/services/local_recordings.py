"""Запись на устройстве участника: приём кусков, склейка, ремукс (LOCAL_RECORDING.md).

Серверная запись остаётся основой и запасным вариантом; запись с устройства даёт качество источника, а не канала.
Права: респондент пишет только своё устройство, интервьюер — только камеру и микрофон своего компьютера; чужое — 404.
"""

import asyncio
import hashlib
import logging
import tempfile
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import to_ms, utcnow
from app.core.config import Settings
from app.core.errors import ConflictError, GoneError, NotFoundError, ValidationFailed
from app.models import Interview, LocalRecording, LocalRecordingChunk, RecordingSegment
from app.models.enums import (
    InterviewStatus,
    LocalRecordingStatus,
    RecordingOrigin,
    SegmentStatus,
    Source,
    SyncMethod,
    TrackKind,
)
from app.schemas.recordings import LocalRecordingComplete, LocalRecordingIn, LocalRecordingOut
from app.services import media_tools
from app.services.interview_state import lock_interview
from app.storage.base import StorageBackend
from app.storage.files import assemble_to

log = logging.getLogger(__name__)

RESPONDENT, INTERVIEWER = "respondent", "interviewer"
INTERVIEWER_SOURCES = (Source.CAMERA, Source.MICROPHONE)
VIDEO_SOURCES = (Source.CAMERA, Source.SCREEN)
_CONTAINERS = {"webm": ".webm", "mp4": ".mp4", "ogg": ".ogg"}


@dataclass(frozen=True)
class Uploader:
    """Кто загружает: респондент (устройство его сессии) или интервьюер (аккаунт)."""

    interview: Interview
    role: str
    device_key: str
    respondent_session_id: uuid.UUID | None = None
    user_id: uuid.UUID | None = None


def kind_for(source: Source) -> TrackKind:
    return TrackKind.VIDEO if source in VIDEO_SOURCES else TrackKind.AUDIO


def allowed_sources(who: Uploader) -> tuple[Source, ...]:
    if who.role == INTERVIEWER:
        return INTERVIEWER_SOURCES
    from app.services.respondent import required_by_device

    return tuple(required_by_device(who.interview).get(who.device_key, []))


def _container(mime_type: str, kind: TrackKind) -> str:
    base = mime_type.split(";", 1)[0].strip().lower()
    major, _, minor = base.partition("/")
    if major != kind.value or minor not in _CONTAINERS:
        raise ValidationFailed("Unsupported recording format", code="unsupported_format")
    return _CONTAINERS[minor]


def _key_prefix(interview_id: uuid.UUID) -> str:
    return f"interviews/{interview_id}"


def chunk_key(interview_id: uuid.UUID, recording_id: uuid.UUID, index: int) -> str:
    return f"{_key_prefix(interview_id)}/local/{recording_id}/chunk-{index:06d}"


def _ranges(indexes: list[int]) -> list[list[int]]:
    out: list[list[int]] = []
    for i in sorted(indexes):
        if out and i == out[-1][1] + 1:
            out[-1][1] = i
        else:
            out.append([i, i])
    return out


def _check_accepting(interview: Interview, settings: Settings) -> None:
    if interview.archived_at is not None:
        raise NotFoundError()
    if interview.status == InterviewStatus.PLANNED:
        raise ConflictError("The interview has not started", code="interview_not_started")
    if interview.status == InterviewStatus.FINISHED and interview.ended_at is not None:
        if utcnow() - interview.ended_at > timedelta(hours=settings.local_upload_grace_hours):
            raise GoneError("The upload window has closed", code="upload_window_closed")


async def _load(db: AsyncSession, who: Uploader, recording_id: uuid.UUID, *, lock: bool = False):
    stmt = (
        select(LocalRecording, RecordingSegment)
        .join(RecordingSegment, RecordingSegment.id == LocalRecording.segment_id)
        .where(
            LocalRecording.id == recording_id,
            LocalRecording.interview_id == who.interview.id,
            LocalRecording.workspace_id == who.interview.workspace_id,
            RecordingSegment.role == who.role,
        )
    )
    if who.role == RESPONDENT:
        # Сессия могла смениться (BR-22), поэтому владелец — устройство, а не конкретная сессия
        stmt = stmt.where(RecordingSegment.device_key == who.device_key)
    else:
        stmt = stmt.where(LocalRecording.user_id == who.user_id)
    if lock:
        stmt = stmt.with_for_update(of=LocalRecording).execution_options(populate_existing=True)
    row = (await db.execute(stmt)).first()
    if row is None:
        raise NotFoundError()
    return row[0], row[1]


async def _received(db: AsyncSession, recording_id: uuid.UUID) -> list[int]:
    return list(
        (
            await db.scalars(select(LocalRecordingChunk.idx).where(LocalRecordingChunk.recording_id == recording_id))
        ).all()
    )


async def to_out(db: AsyncSession, settings: Settings, rec: LocalRecording, seg: RecordingSegment) -> LocalRecordingOut:
    return LocalRecordingOut(
        id=rec.id,
        segment_id=seg.id,
        source=seg.source,
        kind=seg.kind,
        segment_no=seg.segment_no,
        status=rec.status,
        chunk_count=rec.chunk_count,
        received_chunks=rec.received_chunks,
        received_bytes=rec.received_bytes,
        received_ranges=_ranges(await _received(db, rec.id)),
        chunk_max_bytes=settings.local_chunk_max_bytes,
        started_at=seg.started_at,
        duration_ms=seg.duration_ms,
        size_bytes=seg.size_bytes,
    )


def _from_ms(ms: float) -> datetime:
    return datetime.fromtimestamp(ms / 1000, UTC)


async def start(db: AsyncSession, settings: Settings, who: Uploader, body: LocalRecordingIn) -> LocalRecordingOut:
    if not settings.local_recording_enabled:
        raise ConflictError("Local recording is disabled", code="local_recording_disabled")
    if body.source not in allowed_sources(who):
        raise ValidationFailed("This source is not part of the interview", code="source_not_allowed")
    kind = kind_for(body.source)
    ext = _container(body.mime_type, kind)
    if abs(body.started_at_ms - to_ms(utcnow())) > settings.clock_max_skew_seconds * 1000:
        raise ValidationFailed("The device clock is too far from the server clock", code="clock_invalid")

    interview = await lock_interview(db, who.interview.id, who.interview.workspace_id)
    _check_accepting(interview, settings)
    number = (
        await db.scalar(
            select(func.coalesce(func.max(RecordingSegment.segment_no), 0)).where(
                RecordingSegment.interview_id == interview.id,
                RecordingSegment.role == who.role,
                RecordingSegment.device_key == who.device_key,
                RecordingSegment.source == body.source,
                RecordingSegment.origin == RecordingOrigin.CLIENT_LOCAL.value,
            )
        )
        or 0
    ) + 1
    key = f"{_key_prefix(interview.id)}/{who.role}-{who.device_key}-{body.source.value}-local-{number}{ext}"
    now = utcnow()
    seg = RecordingSegment(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        device_key=who.device_key,
        role=who.role,
        source=body.source,
        kind=kind,
        segment_no=number,
        origin=RecordingOrigin.CLIENT_LOCAL.value,
        storage_key=key,
        mime_type=body.mime_type.split(";", 1)[0].strip().lower(),
        codec=body.mime_type.partition("codecs=")[2].strip('" ') or None,
        status=SegmentStatus.RECORDING,
        started_at=_from_ms(body.started_at_ms),
    )
    db.add(seg)
    await db.flush()
    rec = LocalRecording(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        segment_id=seg.id,
        respondent_session_id=who.respondent_session_id,
        user_id=who.user_id,
        status=LocalRecordingStatus.UPLOADING,
        mime_type=body.mime_type,
        has_sync_audio=body.has_sync_audio or body.source == Source.MICROPHONE,
        client_started_ms=body.started_at_ms,
        clock_offset_ms=body.clock_offset_ms,
        clock_rtt_ms=body.clock_rtt_ms,
        received_chunks=0,
        received_bytes=0,
        sync_attempts=0,
        created_at=now,
        updated_at=now,
    )
    db.add(rec)
    await db.flush()
    return await to_out(db, settings, rec, seg)


async def list_mine(db: AsyncSession, settings: Settings, who: Uploader) -> list[LocalRecordingOut]:
    stmt = (
        select(LocalRecording, RecordingSegment)
        .join(RecordingSegment, RecordingSegment.id == LocalRecording.segment_id)
        .where(
            LocalRecording.interview_id == who.interview.id,
            LocalRecording.workspace_id == who.interview.workspace_id,
            RecordingSegment.role == who.role,
        )
        .order_by(LocalRecording.created_at)
    )
    if who.role == RESPONDENT:
        stmt = stmt.where(RecordingSegment.device_key == who.device_key)
    else:
        stmt = stmt.where(LocalRecording.user_id == who.user_id)
    return [await to_out(db, settings, rec, seg) for rec, seg in (await db.execute(stmt)).all()]


@dataclass(frozen=True)
class ChunkResult:
    index: int
    duplicate: bool
    received_chunks: int
    received_bytes: int


async def put_chunk(
    db: AsyncSession,
    storage: StorageBackend,
    settings: Settings,
    who: Uploader,
    recording_id: uuid.UUID,
    index: int,
    data: bytes,
    claimed_sha256: str | None,
) -> ChunkResult:
    rec, _ = await _load(db, who, recording_id, lock=True)
    if index < 0 or index >= settings.local_recording_max_chunks:
        raise ValidationFailed("Chunk index is out of range", code="chunk_index_invalid")
    if not data or len(data) > settings.local_chunk_max_bytes:
        raise ValidationFailed("Chunk size is out of range", code="chunk_size_invalid")
    digest = hashlib.sha256(data).hexdigest()
    if claimed_sha256 and claimed_sha256.lower() != digest:
        raise ValidationFailed("Chunk checksum does not match", code="checksum_mismatch")

    existing = await db.get(LocalRecordingChunk, (rec.id, index))
    if existing is not None:
        if existing.sha256 != digest:
            raise ConflictError("A different chunk with this index was already received", code="chunk_conflict")
        return ChunkResult(index, True, rec.received_chunks, rec.received_bytes)  # повтор после обрыва ответа
    if rec.status != LocalRecordingStatus.UPLOADING:
        raise ConflictError("The recording is already closed", code="recording_closed")
    _check_accepting(who.interview, settings)
    if rec.received_bytes + len(data) > settings.local_recording_max_bytes:
        raise ValidationFailed("The recording is too large", code="recording_too_large")

    await storage.write(chunk_key(rec.interview_id, rec.id, index), data)
    db.add(
        LocalRecordingChunk(recording_id=rec.id, idx=index, size_bytes=len(data), sha256=digest, created_at=utcnow())
    )
    rec.received_chunks += 1
    rec.received_bytes += len(data)
    rec.updated_at = utcnow()
    await db.flush()
    return ChunkResult(index, False, rec.received_chunks, rec.received_bytes)


async def _finalize(
    db: AsyncSession,
    storage: StorageBackend,
    settings: Settings,
    rec: LocalRecording,
    seg: RecordingSegment,
    indexes: list[int],
    *,
    status: LocalRecordingStatus,
    duration_ms: int | None,
    claimed_sha256: str | None,
) -> None:
    """Склеивает куски `indexes` (по порядку), переписывает контейнер и закрывает запись."""
    assert seg.storage_key is not None
    parts = [chunk_key(rec.interview_id, rec.id, i) for i in sorted(indexes)]
    # Готовим файл во временной папке и публикуем только после проверки хэша и ремукса.
    # Это одинаково работает с диском и S3 и не переписывает уже опубликованный объект.
    with tempfile.TemporaryDirectory(prefix="recording-finalize-") as tmp:
        path = Path(tmp) / ("track.webm" if seg.storage_key.endswith(".webm") else "track.mp4")
        assembled = await asyncio.to_thread(assemble_to, storage, seg.storage_key, parts, path)
        if claimed_sha256 and claimed_sha256.lower() != assembled.sha256:
            raise ValidationFailed("File checksum does not match", code="checksum_mismatch")
        ffmpeg = media_tools.ffmpeg_path(settings.ffmpeg_path)
        if ffmpeg is not None and seg.storage_key.endswith(".webm"):
            if await asyncio.to_thread(media_tools.remux_webm, ffmpeg, path) or duration_ms is None:
                probed = await asyncio.to_thread(media_tools.probe_duration_ms, ffmpeg, path)
                if probed is not None and probed > 0:
                    duration_ms = probed
        stored = await storage.write_file(seg.storage_key, path)
        size = stored.size_bytes
    now = utcnow()
    seg.size_bytes = size
    seg.duration_ms = duration_ms
    if duration_ms is not None and seg.started_at is not None:
        seg.ended_at = seg.started_at + timedelta(milliseconds=duration_ms)
    seg.status = SegmentStatus.COMPLETED
    rec.status = status
    rec.sha256 = assembled.sha256
    rec.completed_at = now
    rec.updated_at = now
    rec.sync_method = SyncMethod.CLIENT_CLOCK.value
    rec.sync_details = {
        "clock_offset_ms": rec.clock_offset_ms,
        "clock_rtt_ms": rec.clock_rtt_ms,
        "uncertainty_ms": (rec.clock_rtt_ms / 2) if rec.clock_rtt_ms is not None else None,
    }
    await db.flush()


async def complete(
    db: AsyncSession,
    storage: StorageBackend,
    settings: Settings,
    who: Uploader,
    recording_id: uuid.UUID,
    body: LocalRecordingComplete,
) -> LocalRecordingOut:
    rec, seg = await _load(db, who, recording_id, lock=True)
    if rec.status in (LocalRecordingStatus.READY, LocalRecordingStatus.INCOMPLETE):
        return await to_out(db, settings, rec, seg)  # повтор после обрыва ответа
    if rec.status == LocalRecordingStatus.FAILED:
        raise ConflictError("The recording failed", code="recording_closed")
    _check_accepting(who.interview, settings)
    if body.chunk_count > settings.local_recording_max_chunks:
        # Больше кусков сервер не принимает; без этой проверки огромное число раздуло бы множество номеров ниже
        raise ConflictError("Chunk list does not match the recording", code="chunk_count_mismatch")
    chunks = list(
        (await db.scalars(select(LocalRecordingChunk).where(LocalRecordingChunk.recording_id == rec.id))).all()
    )
    have = {c.idx for c in chunks}
    missing = sorted(set(range(body.chunk_count)) - have)
    if missing:
        raise ConflictError("Some chunks are missing", code="chunks_missing", extra={"missing": missing[:1000]})
    if have - set(range(body.chunk_count)) or sum(c.size_bytes for c in chunks) != body.total_bytes:
        raise ConflictError("Chunk list does not match the recording", code="chunk_count_mismatch")
    await _finalize(
        db,
        storage,
        settings,
        rec,
        seg,
        sorted(have),
        status=LocalRecordingStatus.READY,
        duration_ms=body.duration_ms,
        claimed_sha256=body.sha256,
    )
    rec.chunk_count = body.chunk_count
    return await to_out(db, settings, rec, seg)


async def close_stale(db: AsyncSession, storage: StorageBackend, settings: Settings) -> int:
    """Записи, которые перестали получать куски после конца интервью: склеиваем непрерывное начало (INCOMPLETE).

    Файл WebM читается до последнего целого кластера, поэтому начало записи пригодно. Если нет и первого куска — FAILED.
    """
    limit = utcnow() - timedelta(minutes=settings.local_stale_minutes)
    rows = (
        await db.execute(
            select(LocalRecording, RecordingSegment, Interview)
            .join(RecordingSegment, RecordingSegment.id == LocalRecording.segment_id)
            .join(Interview, Interview.id == LocalRecording.interview_id)
            .where(
                LocalRecording.status == LocalRecordingStatus.UPLOADING,
                LocalRecording.updated_at < limit,
                Interview.status == InterviewStatus.FINISHED,
                # Плохой канал копит куски до конца интервью, остаток уходит после него: тишину считаем и от конца
                or_(Interview.ended_at.is_(None), Interview.ended_at < limit),
            )
            .with_for_update(of=LocalRecording, skip_locked=True)
        )
    ).all()
    closed = 0
    for rec, seg, _ in rows:
        have = sorted(await _received(db, rec.id))
        prefix = 0
        while prefix < len(have) and have[prefix] == prefix:
            prefix += 1
        if prefix == 0:
            rec.status, seg.status = LocalRecordingStatus.FAILED, SegmentStatus.FAILED
            seg.error = "no chunks received"
            rec.completed_at = rec.updated_at = utcnow()
        else:
            await _finalize(
                db,
                storage,
                settings,
                rec,
                seg,
                list(range(prefix)),
                status=LocalRecordingStatus.INCOMPLETE,
                duration_ms=None,
                claimed_sha256=None,
            )
            rec.chunk_count = prefix
        closed += 1
    return closed


async def uploader_for_interviewer(db: AsyncSession, principal, interview_id: uuid.UUID) -> Uploader:
    """Интервьюер или администратор пишет свой компьютер; чужое пространство и чужой клиент — 404."""
    from app.services.access import ensure_interview_visible

    interview = await db.scalar(
        select(Interview).where(Interview.id == interview_id, Interview.workspace_id == principal.workspace_id)
    )
    if interview is None:
        raise NotFoundError()
    await ensure_interview_visible(db, principal, interview)
    return Uploader(interview=interview, role=INTERVIEWER, device_key="computer", user_id=principal.user_id)


async def cleanup_completed(db: AsyncSession, storage: StorageBackend) -> int:
    """Удаляет временные чанки только уже зафиксированных готовых записей; сбой безопасно повторяется."""
    recordings = (
        await db.scalars(
            select(LocalRecording)
            .where(
                LocalRecording.status.in_(
                    (LocalRecordingStatus.READY, LocalRecordingStatus.INCOMPLETE, LocalRecordingStatus.FAILED)
                ),
                LocalRecording.chunks_cleaned_at.is_(None),
            )
            .order_by(LocalRecording.completed_at)
            .limit(50)
            .with_for_update(skip_locked=True)
        )
    ).all()
    for rec in recordings:
        indexes = (
            await db.scalars(select(LocalRecordingChunk.idx).where(LocalRecordingChunk.recording_id == rec.id))
        ).all()
        await storage.delete([chunk_key(rec.interview_id, rec.id, index) for index in indexes])
        rec.chunks_cleaned_at = utcnow()
    await db.flush()
    return len(recordings)
