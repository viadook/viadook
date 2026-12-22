"""Состояние интервью и пауза: единственное место, где меняется `interviews.status` (BR-10…BR-16).

Сервер — источник правды. Входы: вебхуки медиасервера, периодическая сверка со списком участников, подсказки клиента.
Все изменения идут под блокировкой строки интервью (SELECT … FOR UPDATE); каждое порождает событие с растущим `seq`.
"""

import logging
import uuid
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.deps import Principal
from app.media.base import MediaServer, MediaTrack
from app.models import Interview, InterviewEvent, InterviewSource, Mark, RespondentSession
from app.models.enums import (
    ACTIVE_STATUSES,
    Actor,
    EventType,
    InterviewStatus,
    LossReason,
    MarkKind,
    Source,
    SourceState,
)
from app.services.access import ensure_interview_visible
from app.storage.base import StorageBackend

log = logging.getLogger(__name__)

INTERVIEWER_DEVICE = "computer"
RESPONDENT, INTERVIEWER = "respondent", "interviewer"


# --- идентификаторы участников комнаты --------------------------------------------------------------------------------
def respondent_identity(session_id: uuid.UUID, device: str) -> str:
    return f"r-{session_id}-{device}"


def interviewer_identity(user_id: uuid.UUID) -> str:
    return f"i-{user_id}"


def parse_identity(identity: str) -> tuple[str, str | None, str | None]:
    """-> (роль, id сессии/пользователя, устройство). Неизвестное -> ("other", None, None)."""
    if identity.startswith("r-") and identity.count("-") >= 2:
        rest = identity[2:]
        ref, _, device = rest.rpartition("-")
        return RESPONDENT, ref, device
    if identity.startswith("i-"):
        return INTERVIEWER, identity[2:], INTERVIEWER_DEVICE
    return "other", None, None


# --- наблюдение за комнатой -------------------------------------------------------------------------------------------
@dataclass
class Observation:
    """Что медиасервер показывает сейчас (только актуальные участники)."""

    respondent_devices: set[str] = field(default_factory=set)  # устройства респондента, присутствующие в комнате
    interviewer_present: bool = False
    tracks: dict[tuple[str, str, Source], MediaTrack] = field(default_factory=dict)  # (роль, устройство, источник)


async def observe(db: AsyncSession, media: MediaServer, interview: Interview) -> Observation:
    obs = Observation()
    if not interview.livekit_room:
        return obs
    current = {
        (s.device_key): s.id
        for s in (
            await db.scalars(
                select(RespondentSession).where(
                    RespondentSession.interview_id == interview.id, RespondentSession.superseded_at.is_(None)
                )
            )
        ).all()
    }
    for p in await media.list_participants(interview.livekit_room):
        role, ref, device = parse_identity(p.identity)
        if role == RESPONDENT and device is not None:
            if current.get(device) is None or str(current[device]) != ref:
                continue  # вытесненная (старая) сессия устройства не считается (BR-22)
            obs.respondent_devices.add(device)
        elif role == INTERVIEWER and interview.lead_user_id and ref == str(interview.lead_user_id):
            obs.interviewer_present = True
        else:
            continue
        for t in p.tracks:
            obs.tracks[(role, device or INTERVIEWER_DEVICE, t.source)] = t
    return obs


# --- события ----------------------------------------------------------------------------------------------------------
async def lock_interview(db: AsyncSession, interview_id: uuid.UUID, workspace_id: uuid.UUID | None = None) -> Interview:
    # populate_existing: после ожидания блокировки нужны свежие значения, а не копия из кэша сессии
    stmt = (
        select(Interview)
        .where(Interview.id == interview_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if workspace_id is not None:
        stmt = stmt.where(Interview.workspace_id == workspace_id)
    interview = await db.scalar(stmt)
    if interview is None:
        raise NotFoundError()
    return interview


async def lock_interview_for(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> Interview:
    """Блокировка интервью для запроса пользователя: чужое пространство и чужой клиент — 404."""
    interview = await lock_interview(db, interview_id, principal.workspace_id)
    await ensure_interview_visible(db, principal, interview)
    return interview


async def add_event(
    db: AsyncSession, interview: Interview, type_: EventType, actor: Actor, payload: dict[str, Any] | None = None
) -> InterviewEvent:
    """Вызывать только при удерживаемой блокировке интервью: иначе `seq` может задвоиться."""
    interview.event_seq += 1
    event = InterviewEvent(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        seq=interview.event_seq,
        at=utcnow(),
        type=type_,
        actor=actor,
        payload=payload or {},
    )
    db.add(event)
    return event


async def record_media_state(
    db: AsyncSession,
    principal: Principal,
    interview_id: uuid.UUID,
    participant: str,
    muted: bool,
) -> None:
    """Сохраняет Mute/Unmute как аналитическое событие, не меняя обязательные источники и паузы."""
    interview = await lock_interview_for(db, principal, interview_id)
    if interview.lead_user_id != principal.user_id:
        raise ForbiddenError("Only the lead interviewer can report media state", code="not_lead")
    if interview.status not in ACTIVE_STATUSES or interview.started_at is None:
        return
    actor = Actor.INTERVIEWER if participant == INTERVIEWER else Actor.RESPONDENT
    await add_event(
        db,
        interview,
        EventType.MEDIA_STATE_CHANGED,
        actor,
        {"participant": participant, "source": "microphone", "muted": muted, "origin": "livekit"},
    )


async def _sources(db: AsyncSession, interview_id: uuid.UUID) -> list[InterviewSource]:
    rows = await db.scalars(
        select(InterviewSource)
        .where(InterviewSource.interview_id == interview_id)
        .order_by(InterviewSource.device_key, InterviewSource.source)
    )
    return list(rows.all())


def _lost_payload(sources: list[InterviewSource]) -> list[dict[str, str | None]]:
    return [
        {"device": s.device_key, "source": s.source.value, "reason": s.reason}
        for s in sources
        if s.state != SourceState.LIVE
    ]


# --- сверка: применяем наблюдение к состоянию -------------------------------------------------------------------------
async def apply_observation(
    db: AsyncSession,
    media: MediaServer,
    storage: StorageBackend,
    interview: Interview,
    obs: Observation,
    *,
    immediate: bool,
    actor: Actor = Actor.MEDIA,
    hints: dict[tuple[str, Source], LossReason] | None = None,
) -> None:
    """Обновляет состояния источников, статус (пауза/продолжение) и запись. Интервью должно быть заблокировано.

    immediate=True — потерю источника объявляем сразу (вебхук или явное сообщение клиента);
    иначе нужно две сверки подряд (гашение дребезга).
    """
    if interview.status not in ACTIVE_STATUSES:
        return
    hints = hints or {}
    now = utcnow()
    sources = await _sources(db, interview.id)
    for src in sources:
        track = obs.tracks.get((RESPONDENT, src.device_key, src.source))
        present = src.device_key in obs.respondent_devices
        if track is not None and not track.muted:
            src.missing_checks = 0
            src.track_sid = track.sid
            if src.state != SourceState.LIVE:
                src.state, src.reason, src.updated_at = SourceState.LIVE, None, now
                await add_event(
                    db, interview, EventType.SOURCE_LIVE, actor, {"device": src.device_key, "source": src.source.value}
                )
            continue
        if src.state != SourceState.LIVE:
            continue  # absent/lost остаются как есть
        src.missing_checks += 1
        if not (immediate or src.missing_checks >= 2):
            continue
        if track is not None:
            reason = LossReason.MUTED
        else:
            reason = hints.get((src.device_key, src.source)) or (
                LossReason.USER_STOPPED if present else LossReason.DISCONNECTED
            )
        src.state, src.reason, src.updated_at = SourceState.LOST, reason.value, now
        await add_event(
            db,
            interview,
            EventType.SOURCE_LOST,
            actor,
            {"device": src.device_key, "source": src.source.value, "reason": reason.value},
        )

    all_live = all(s.state == SourceState.LIVE for s in sources)
    if interview.status == InterviewStatus.RUNNING and not all_live:
        interview.status = InterviewStatus.PAUSED
        await add_event(db, interview, EventType.INTERVIEW_PAUSED, actor, {"lost": _lost_payload(sources)})
    elif interview.status == InterviewStatus.PAUSED and all_live:
        interview.status = InterviewStatus.RUNNING
        await add_event(db, interview, EventType.INTERVIEW_RESUMED, actor, {})

    if interview.status in (InterviewStatus.RUNNING, InterviewStatus.PAUSED):
        from app.services.recording import ensure_recordings

        await ensure_recordings(db, media, storage, interview, obs, sources)


async def sync_interview(
    db: AsyncSession,
    media: MediaServer,
    storage: StorageBackend,
    interview_id: uuid.UUID,
    *,
    immediate: bool = False,
    actor: Actor = Actor.MEDIA,
    hints: dict[tuple[str, Source], LossReason] | None = None,
) -> None:
    """Опросить медиасервер и применить результат под блокировкой. Нет интервью/не идёт — тихо выходим."""
    interview = await db.get(Interview, interview_id)
    if interview is None or interview.status not in ACTIVE_STATUSES:
        return
    obs = await observe(db, media, interview)
    locked = await lock_interview(db, interview_id)
    await apply_observation(db, media, storage, locked, obs, immediate=immediate, actor=actor, hints=hints)


# --- команды ведущего -------------------------------------------------------------------------------------------------
def _require_lead(interview: Interview, principal: Principal) -> None:
    if interview.lead_user_id != principal.user_id:
        raise ForbiddenError("Only the lead interviewer can do this", code="not_lead")


async def open_room(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> Interview:
    interview = await lock_interview_for(db, principal, interview_id)
    if interview.archived_at is not None:
        raise ConflictError("Interview is archived", code="invalid_state")
    if interview.status in ACTIVE_STATUSES:
        if interview.lead_user_id == principal.user_id:
            return interview  # повторное открытие тем же ведущим — идемпотентно
        raise ConflictError("Interview is already in progress with another lead", code="interview_in_progress")
    if interview.status != InterviewStatus.PLANNED:
        raise ConflictError("Interview is finished", code="invalid_state")
    interview.status = InterviewStatus.WAITING
    interview.lead_user_id = principal.user_id
    interview.opened_at = utcnow()
    interview.livekit_room = interview.livekit_room or f"interview-{interview.id}"
    await add_event(
        db, interview, EventType.INTERVIEW_OPENED, Actor.INTERVIEWER, {"lead_user_id": str(principal.user_id)}
    )
    return interview


async def start(
    db: AsyncSession, media: MediaServer, storage: StorageBackend, principal: Principal, interview_id: uuid.UUID
) -> Interview:
    peek = await db.scalar(
        select(Interview).where(Interview.id == interview_id, Interview.workspace_id == principal.workspace_id)
    )
    if peek is None:
        raise NotFoundError()
    await ensure_interview_visible(db, principal, peek)
    _require_lead(peek, principal)
    if peek.status != InterviewStatus.WAITING:
        raise ConflictError("Interview can be started only from the waiting state", code="invalid_state")
    obs = await observe(db, media, peek)
    interview = await lock_interview_for(db, principal, interview_id)
    if interview.status != InterviewStatus.WAITING:
        raise ConflictError("Interview can be started only from the waiting state", code="invalid_state")
    await apply_observation(db, media, storage, interview, obs, immediate=True, actor=Actor.INTERVIEWER)
    sources = await _sources(db, interview.id)
    missing = _lost_payload(sources)
    if missing:
        raise ConflictError("Not all required sources are live", code="source_missing", extra={"missing": missing})
    interview.status = InterviewStatus.RUNNING
    interview.started_at = utcnow()
    await add_event(db, interview, EventType.INTERVIEW_STARTED, Actor.INTERVIEWER, {})
    await add_event(db, interview, EventType.RECORDING_STARTED, Actor.SYSTEM, {})
    from app.services.recording import ensure_recordings

    await ensure_recordings(db, media, storage, interview, obs, sources)
    return interview


async def finish(
    db: AsyncSession, media: MediaServer, principal: Principal, interview_id: uuid.UUID
) -> tuple[Interview, str | None]:
    """Завершить интервью. Возвращает (интервью, комната для отложенного закрытия)."""
    interview = await lock_interview_for(db, principal, interview_id)
    if not (interview.lead_user_id == principal.user_id or principal.is_admin):
        raise ForbiddenError("Only the lead interviewer or an admin can finish", code="not_lead")
    if interview.status not in ACTIVE_STATUSES:
        raise ConflictError("Interview is not in progress", code="invalid_state")
    now = utcnow()
    from app.services.recording import stop_all_segments

    await stop_all_segments(db, media, interview)
    for mark in (
        await db.scalars(
            select(Mark).where(
                Mark.interview_id == interview.id, Mark.kind == MarkKind.INTERVAL, Mark.ended_at.is_(None)
            )
        )
    ).all():
        mark.ended_at = now  # BR-24: незакрытый интервал закрывается при завершении
    if interview.started_at is not None:
        await add_event(db, interview, EventType.RECORDING_STOPPED, Actor.SYSTEM, {})
    interview.status = InterviewStatus.FINISHED
    interview.ended_at = now
    await add_event(db, interview, EventType.INTERVIEW_FINISHED, Actor.INTERVIEWER, {})
    return interview, interview.livekit_room


# --- реакция на вебхуки и сообщения клиента ---------------------------------------------------------------------------
async def on_participant_event(
    db: AsyncSession,
    media: MediaServer,
    storage: StorageBackend,
    interview_id: uuid.UUID,
    event: str,
    identity: str | None,
) -> None:
    interview = await db.get(Interview, interview_id)
    if interview is None or interview.status not in ACTIVE_STATUSES or identity is None:
        return
    role, _, device = parse_identity(identity)
    if role == "other":
        return
    locked = await lock_interview(db, interview_id)
    if locked.status not in ACTIVE_STATUSES:
        return
    kinds = {
        (RESPONDENT, "participant_joined"): EventType.RESPONDENT_JOINED,
        (RESPONDENT, "participant_left"): EventType.RESPONDENT_LEFT,
        (RESPONDENT, "participant_connection_aborted"): EventType.RESPONDENT_DROPPED,
        (INTERVIEWER, "participant_joined"): EventType.INTERVIEWER_JOINED,
        (INTERVIEWER, "participant_left"): EventType.INTERVIEWER_LEFT,
        (INTERVIEWER, "participant_connection_aborted"): EventType.INTERVIEWER_LEFT,
    }
    kind = kinds.get((role, event))
    if kind is not None:
        await add_event(db, locked, kind, Actor.MEDIA, {"device": device})
    obs = await observe(db, media, locked)
    await apply_observation(db, media, storage, locked, obs, immediate=event != "participant_joined")


async def report_source(
    db: AsyncSession,
    media: MediaServer,
    storage: StorageBackend,
    session: RespondentSession,
    source: Source,
    reason: LossReason,
) -> None:
    """Респондент сообщает причину остановки источника. Подсказка: состояние решает сервер по данным медиа."""
    await sync_interview(
        db,
        media,
        storage,
        session.interview_id,
        immediate=True,
        actor=Actor.RESPONDENT,
        hints={(session.device_key, source): reason},
    )
