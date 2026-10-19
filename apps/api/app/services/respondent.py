"""Респондент без аккаунта: ссылка, согласие, сессия, токен комнаты (BR-17…BR-22, ACCESS.md)."""

import re
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import Settings
from app.core.errors import ConflictError, GoneError, NotFoundError, UnauthorizedError, ValidationFailed
from app.core.security import hash_token, new_token
from app.media.base import MediaServer
from app.models import Interview, RespondentLink, RespondentSession
from app.models.enums import ACTIVE_STATUSES, Device, InterviewStatus, Source
from app.schemas.room import RespondentDeviceOut, RespondentLinkInfoOut, RoomTokenOut
from app.services.interview_state import lock_interview, respondent_identity

CONSENT_VERSION = "2026-10-v1"
_MOBILE_UA = re.compile(r"Android|iPhone|iPad|iPod|Mobile", re.I)


def required_by_device(interview: Interview) -> dict[str, list[Source]]:
    return {d["device"]: [Source(s) for s in d["sources"]] for d in interview.required_sources["devices"]}


async def resolve_link(db: AsyncSession, token: str) -> tuple[RespondentLink, Interview]:
    link = await db.scalar(select(RespondentLink).where(RespondentLink.token_hash == hash_token(token)))
    if link is None or link.revoked_at is not None:
        raise NotFoundError("Link is invalid", code="link_invalid")
    interview = await db.scalar(
        select(Interview).where(Interview.id == link.interview_id, Interview.workspace_id == link.workspace_id)
    )
    if interview is None or interview.archived_at is not None:
        raise NotFoundError("Link is invalid", code="link_invalid")
    if link.expires_at <= utcnow() and interview.status != InterviewStatus.FINISHED:
        raise GoneError("Link has expired", code="link_expired")
    return link, interview


async def link_info(db: AsyncSession, token: str) -> RespondentLinkInfoOut:
    _, interview = await resolve_link(db, token)
    return RespondentLinkInfoOut(
        interview_title=interview.title,
        status=interview.status,
        devices=[RespondentDeviceOut(device=d, sources=s) for d, s in required_by_device(interview).items()],
        consent_version=CONSENT_VERSION,
        profile_key=interview.device_profile_key,
    )


async def create_session(
    db: AsyncSession,
    token: str,
    *,
    device: Device,
    consent: bool,
    consent_version: str,
    user_agent: str | None,
) -> tuple[str, RespondentSession, Interview]:
    link, interview = await resolve_link(db, token)
    if interview.status == InterviewStatus.FINISHED:
        raise GoneError("Interview is finished", code="interview_finished")
    if not consent or consent_version != CONSENT_VERSION:
        raise ValidationFailed("Consent to recording is required", code="consent_required")
    needed = required_by_device(interview).get(device.value)
    if needed is None:
        raise ValidationFailed("This device is not part of the interview profile", code="unsupported_device")
    if Source.SCREEN in needed and user_agent and _MOBILE_UA.search(user_agent):
        # Мобильные браузеры не умеют захват экрана (Вопрос 14)
        raise ValidationFailed("Screen capture is not available on mobile browsers", code="unsupported_device")

    interview = await lock_interview(db, interview.id)
    now = utcnow()
    for old in (
        await db.scalars(
            select(RespondentSession).where(
                RespondentSession.interview_id == interview.id,
                RespondentSession.device_key == device.value,
                RespondentSession.superseded_at.is_(None),
            )
        )
    ).all():
        old.superseded_at = now  # BR-22
    raw = new_token()
    session = RespondentSession(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        link_id=link.id,
        device_key=device.value,
        token_hash=hash_token(raw),
        consent_at=now,
        consent_version=consent_version,
        user_agent=(user_agent or "")[:300] or None,
        created_at=now,
        last_seen_at=now,
    )
    db.add(session)
    await db.flush()
    return raw, session, interview


async def authenticate(db: AsyncSession, token: str) -> tuple[RespondentSession, Interview]:
    session = await db.scalar(select(RespondentSession).where(RespondentSession.token_hash == hash_token(token)))
    if session is None:
        raise UnauthorizedError()
    if session.superseded_at is not None:
        raise UnauthorizedError("Session was replaced by a newer one", code="session_superseded")
    interview = await db.scalar(
        select(Interview).where(Interview.id == session.interview_id, Interview.workspace_id == session.workspace_id)
    )
    if interview is None or interview.archived_at is not None:
        raise UnauthorizedError()
    session.last_seen_at = utcnow()
    return session, interview


def issue_room_token(
    media: MediaServer, settings: Settings, session: RespondentSession, interview: Interview
) -> RoomTokenOut:
    if interview.status == InterviewStatus.FINISHED:
        raise GoneError("Interview is finished", code="interview_finished")
    if interview.status not in ACTIVE_STATUSES or not interview.livekit_room:
        raise ConflictError("The interviewer has not opened the room yet", code="room_not_open")
    identity = respondent_identity(session.id, session.device_key)
    sources = tuple(required_by_device(interview)[session.device_key])
    token = media.room_token(
        room=interview.livekit_room,
        identity=identity,
        name=f"Респондент ({session.device_key})",
        role="respondent",
        sources=sources,
        ttl_seconds=int(timedelta(minutes=settings.livekit_token_ttl_minutes).total_seconds()),
    )
    return RoomTokenOut(url=media.public_url, token=token, identity=identity, room=interview.livekit_room)
