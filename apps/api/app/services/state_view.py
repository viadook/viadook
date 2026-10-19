"""Сборка ответов GET …/state для интервьюера и респондента (ADR 0014)."""

import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.models import Interview, InterviewEvent, InterviewSource, Mark, User
from app.models.enums import EventType, InterviewStatus, SourceState
from app.schemas.room import (
    EventOut,
    InterviewerStateOut,
    LeadOut,
    MarkOut,
    PauseOut,
    RespondentStateOut,
    SourceOut,
)


async def _sources(db: AsyncSession, interview_id: uuid.UUID, device: str | None = None) -> list[InterviewSource]:
    stmt = select(InterviewSource).where(InterviewSource.interview_id == interview_id)
    if device is not None:
        stmt = stmt.where(InterviewSource.device_key == device)
    rows = await db.scalars(stmt.order_by(InterviewSource.device_key, InterviewSource.source))
    return list(rows.all())


async def _pause(db: AsyncSession, interview: Interview, sources: list[InterviewSource]) -> PauseOut | None:
    if interview.status != InterviewStatus.PAUSED:
        return None
    since: datetime | None = await db.scalar(
        select(InterviewEvent.at)
        .where(InterviewEvent.interview_id == interview.id, InterviewEvent.type == EventType.INTERVIEW_PAUSED)
        .order_by(InterviewEvent.seq.desc())
        .limit(1)
    )
    lost = [SourceOut.model_validate(_src(s)) for s in sources if s.state != SourceState.LIVE]
    return PauseOut(since=since, lost=lost)


def _src(s: InterviewSource) -> dict:
    return {"device": s.device_key, "source": s.source, "state": s.state, "reason": s.reason}


async def interviewer_state(db: AsyncSession, interview: Interview, after: int) -> InterviewerStateOut:
    sources = await _sources(db, interview.id)
    events = (
        await db.scalars(
            select(InterviewEvent)
            .where(InterviewEvent.interview_id == interview.id, InterviewEvent.seq > after)
            .order_by(InterviewEvent.seq)
            .limit(500)
        )
    ).all()
    marks = (await db.scalars(select(Mark).where(Mark.interview_id == interview.id).order_by(Mark.started_at))).all()
    lead = None
    if interview.lead_user_id:
        user = await db.get(User, interview.lead_user_id)
        if user:
            lead = LeadOut(id=user.id, name=user.display_name)
    return InterviewerStateOut(
        interview_id=interview.id,
        status=interview.status,
        lead=lead,
        started_at=interview.started_at,
        ended_at=interview.ended_at,
        server_time=utcnow(),
        sources=[SourceOut.model_validate(_src(s)) for s in sources],
        pause=await _pause(db, interview, sources),
        events=[EventOut.model_validate(e) for e in events],
        last_seq=interview.event_seq,
        marks=[MarkOut.model_validate(m) for m in marks],
    )


async def respondent_state(db: AsyncSession, interview: Interview, device: str) -> RespondentStateOut:
    all_sources = await _sources(db, interview.id)
    mine = [s for s in all_sources if s.device_key == device]
    return RespondentStateOut(
        status=interview.status,
        sources=[SourceOut.model_validate(_src(s)) for s in mine],
        pause=await _pause(db, interview, all_sources),
        last_seq=interview.event_seq,
        server_time=utcnow(),
    )
