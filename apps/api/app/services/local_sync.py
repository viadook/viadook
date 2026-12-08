"""Точное совмещение записей с устройств со шкалой сервера после конца интервью (RECORDING_AND_SYNC.md, §4).

Сдвиг по общему звуку применяется к записям устройств без демонстрации экрана. Устройства с экраном
сохраняют общую шкалу браузера для всех своих локальных дорожек.
"""

import asyncio
import logging
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

import numpy as np
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import to_ms, utcnow
from app.core.config import Settings
from app.models import Interview, InterviewSource, LocalRecording, RecordingSegment
from app.models.enums import (
    InterviewStatus,
    LocalRecordingStatus,
    RecordingOrigin,
    SegmentStatus,
    Source,
    SyncMethod,
)
from app.services import media_tools
from app.services.sync_align import RATE, ReferenceAudio, align
from app.storage.base import StorageBackend
from app.storage.files import local_copy

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 3
# Столько после конца интервью ждём, пока Egress допишет файлы серверных записей (опору совмещения)
REFERENCE_WAIT = timedelta(minutes=10)

Decoder = Callable[[str, Path], np.ndarray | None]


async def _reference_segments(db: AsyncSession, rec: LocalRecording, seg: RecordingSegment) -> list[RecordingSegment]:
    """Серверные записи того же микрофона (того же устройства и роли)."""
    return list(
        (
            await db.scalars(
                select(RecordingSegment)
                .where(
                    RecordingSegment.interview_id == rec.interview_id,
                    RecordingSegment.role == seg.role,
                    RecordingSegment.device_key == seg.device_key,
                    RecordingSegment.source == Source.MICROPHONE,
                    RecordingSegment.origin == RecordingOrigin.SERVER_EGRESS.value,
                    RecordingSegment.status == SegmentStatus.COMPLETED,
                    RecordingSegment.storage_key.is_not(None),
                    RecordingSegment.started_at.is_not(None),
                )
                .order_by(RecordingSegment.segment_no)
            )
        ).all()
    )


async def _references_written(storage: StorageBackend, refs: list[RecordingSegment]) -> bool:
    """Все файлы серверных записей уже есть и не пусты."""
    for ref in refs:
        stored = await storage.stat(ref.storage_key) if ref.storage_key else None
        if stored is None or stored.size_bytes == 0:
            return False
    return True


async def _still_waiting(db: AsyncSession, rec: LocalRecording) -> bool:
    """Ждём файлы опоры не дольше REFERENCE_WAIT после конца интервью, дальше совмещаем с тем, что есть."""
    interview = await db.get(Interview, rec.interview_id)
    ended_at = interview.ended_at if interview is not None else None
    return ended_at is not None and utcnow() - ended_at < REFERENCE_WAIT


def _decode(storage: StorageBackend, key: str, ffmpeg: str, decode: Decoder):
    with local_copy(storage, key) as path:
        return decode(ffmpeg, path) if path is not None else None


async def align_recording(
    db: AsyncSession,
    storage: StorageBackend,
    settings: Settings,
    rec: LocalRecording,
    seg: RecordingSegment,
    *,
    decode: Decoder = media_tools.decode_audio,
) -> bool:
    """Одна попытка совмещения. True — сдвиг найден и применён."""
    rec.sync_attempts += 1
    rec.sync_checked_at = utcnow()
    ffmpeg = media_tools.ffmpeg_path(settings.ffmpeg_path) or settings.ffmpeg_path
    if not seg.storage_key or await storage.stat(seg.storage_key) is None:
        rec.sync_details = {**(rec.sync_details or {}), "align": "no_local_file"}
        return False
    refs_db = await _reference_segments(db, rec, seg)
    if not refs_db:
        rec.sync_attempts = MAX_ATTEMPTS  # опоры нет и не появится
        rec.sync_details = {**(rec.sync_details or {}), "align": "no_reference"}
        return False
    if not await _references_written(storage, refs_db) and await _still_waiting(db, rec):
        # Сегмент получает COMPLETED при остановке, а Egress дописывает файл позже: попытку не засчитываем.
        rec.sync_attempts -= 1
        rec.sync_details = {**(rec.sync_details or {}), "align": "waiting_reference"}
        return False

    local_audio = await asyncio.to_thread(_decode, storage, seg.storage_key, ffmpeg, decode)
    if local_audio is None:
        rec.sync_details = {**(rec.sync_details or {}), "align": "no_audio"}
        return False
    refs: list[ReferenceAudio] = []
    for ref in refs_db:
        samples = (
            await asyncio.to_thread(_decode, storage, ref.storage_key, ffmpeg, decode) if ref.storage_key else None
        )
        if samples is not None and ref.started_at is not None:
            refs.append(ReferenceAudio(float(to_ms(ref.started_at)), samples, str(ref.id)))
    started = float(to_ms(seg.started_at)) if seg.started_at else rec.client_started_ms
    result = await asyncio.to_thread(align, local_audio, started, refs)
    if result is None:
        rec.sync_details = {**(rec.sync_details or {}), "align": "no_match"}
        return False

    shift = timedelta(milliseconds=result.offset_ms)
    if seg.started_at is not None:
        seg.started_at = seg.started_at + shift
    if seg.ended_at is not None:
        seg.ended_at = seg.ended_at + shift
    if seg.duration_ms is None:
        seg.duration_ms = round(len(local_audio) * 1000 / RATE)
    rec.sync_method = SyncMethod.AUDIO_XCORR.value
    rec.sync_offset_ms = result.offset_ms
    rec.sync_drift_ppm = result.drift_ppm
    rec.sync_error_ms = result.error_ms
    rec.sync_confidence = result.confidence
    details: dict[str, Any] = {
        **(rec.sync_details or {}),
        "align": "ok",
        "windows_used": result.windows_used,
        "windows_total": result.windows_total,
        "warnings": result.warnings,
        "references": sorted({f.ref_id for f in result.fits}),
        "shifts_ms": [round(f.shift_ms, 2) for f in result.fits],
    }
    rec.sync_details = details
    rec.updated_at = utcnow()
    log.info(
        "aligned %s: offset %.1f ms, drift %.1f ppm, error %.2f ms",
        rec.id,
        result.offset_ms,
        result.drift_ppm,
        result.error_ms,
    )
    return True


async def align_pending(
    db: AsyncSession, storage: StorageBackend, settings: Settings, *, decode: Decoder = media_tools.decode_audio
) -> int:
    """Совмещает готовые записи завершённых интервью. Возвращает число записей, для которых сдвиг применён."""
    # Экран без общего звука не может следовать сдвигу к часам Egress. Проверяем профиль, чтобы
    # сохранить одну шкалу даже тогда, когда первый кусок экрана приходит после окончания интервью.
    device_has_screen = (
        select(InterviewSource.id)
        .where(
            InterviewSource.interview_id == RecordingSegment.interview_id,
            InterviewSource.workspace_id == RecordingSegment.workspace_id,
            InterviewSource.device_key == RecordingSegment.device_key,
            InterviewSource.source == Source.SCREEN,
        )
        .exists()
    )
    rows = (
        await db.execute(
            select(LocalRecording, RecordingSegment)
            .join(RecordingSegment, RecordingSegment.id == LocalRecording.segment_id)
            .join(Interview, Interview.id == LocalRecording.interview_id)
            .where(
                LocalRecording.status.in_([LocalRecordingStatus.READY, LocalRecordingStatus.INCOMPLETE]),
                LocalRecording.has_sync_audio.is_(True),
                LocalRecording.sync_method == SyncMethod.CLIENT_CLOCK.value,
                LocalRecording.sync_attempts < MAX_ATTEMPTS,
                Interview.status == InterviewStatus.FINISHED,
                or_(RecordingSegment.role != "respondent", ~device_has_screen),
            )
            .with_for_update(of=LocalRecording, skip_locked=True)
        )
    ).all()
    done = 0
    for rec, seg in rows:
        try:
            done += await align_recording(db, storage, settings, rec, seg, decode=decode)
        except Exception:
            # попытка уже засчитана в начале align_recording: второй раз не прибавляем
            log.exception("align failed for %s", rec.id)
    return done
