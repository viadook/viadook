"""Метки интервьюера (BR-23…BR-25). Время метки — время сервера."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.deps import Principal
from app.models import Interview, InterviewStage, Mark
from app.models.enums import Actor, EventType, InterviewStatus, MarkKind
from app.services.interview_state import add_event, lock_interview

MARKABLE = (InterviewStatus.RUNNING, InterviewStatus.PAUSED)


def _check_lead(interview: Interview, principal: Principal, *, allow_admin: bool = False) -> None:
    if interview.lead_user_id == principal.user_id or (allow_admin and principal.is_admin):
        return
    raise ForbiddenError("Only the lead interviewer can change marks", code="not_lead")


async def list_marks(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> list[Mark]:
    exists = await db.scalar(
        select(Interview.id).where(Interview.id == interview_id, Interview.workspace_id == principal.workspace_id)
    )
    if exists is None:
        raise NotFoundError()
    rows = await db.scalars(
        select(Mark)
        .where(Mark.interview_id == interview_id, Mark.workspace_id == principal.workspace_id)
        .order_by(Mark.started_at)
    )
    return list(rows.all())


async def create_mark(
    db: AsyncSession,
    principal: Principal,
    interview_id: uuid.UUID,
    *,
    kind: MarkKind,
    stage_id: uuid.UUID | None,
    label: str | None,
    comment: str | None,
) -> Mark:
    interview = await lock_interview(db, interview_id, principal.workspace_id)
    _check_lead(interview, principal)
    if interview.status not in MARKABLE:
        raise ConflictError("Marks can be created only while the interview is running or paused", code="invalid_state")
    if stage_id is not None:
        stage = await db.scalar(
            select(InterviewStage.id).where(
                InterviewStage.id == stage_id,
                InterviewStage.interview_id == interview_id,
                InterviewStage.workspace_id == principal.workspace_id,
            )
        )
        if stage is None:
            raise NotFoundError("Stage not found", code="stage_not_found")
    if stage_id is None and not (label and label.strip()):
        # Свободная метка без этапа должна иметь название (Вопрос 6)
        raise ConflictError("A free mark needs a label", code="label_required")
    now = utcnow()
    mark = Mark(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        stage_id=stage_id,
        kind=kind,
        label=label.strip() if label else None,
        comment=comment,
        started_at=now,
        ended_at=None,
        created_by=principal.user_id,
        created_at=now,
        updated_at=now,
    )
    db.add(mark)
    await db.flush()
    await add_event(
        db, interview, EventType.MARK_CREATED, Actor.INTERVIEWER, {"mark_id": str(mark.id), "kind": kind.value}
    )
    return mark


async def _get_mark_locked(db: AsyncSession, principal: Principal, mark_id: uuid.UUID) -> tuple[Mark, Interview]:
    mark = await db.scalar(select(Mark).where(Mark.id == mark_id, Mark.workspace_id == principal.workspace_id))
    if mark is None:
        raise NotFoundError()
    interview = await lock_interview(db, mark.interview_id, principal.workspace_id)
    await db.refresh(mark)
    return mark, interview


async def end_interval(db: AsyncSession, principal: Principal, mark_id: uuid.UUID) -> Mark:
    mark, interview = await _get_mark_locked(db, principal, mark_id)
    _check_lead(interview, principal)
    if mark.kind != MarkKind.INTERVAL:
        raise ConflictError("Only interval marks can be ended", code="invalid_state")
    if interview.status not in MARKABLE:
        raise ConflictError("Interview is not running", code="invalid_state")
    if mark.ended_at is None:
        now = utcnow()
        mark.ended_at = now
        mark.updated_at = now
        await add_event(
            db, interview, EventType.MARK_UPDATED, Actor.INTERVIEWER, {"mark_id": str(mark.id), "ended": True}
        )
    return mark


async def update_mark(
    db: AsyncSession,
    principal: Principal,
    mark_id: uuid.UUID,
    *,
    comment: str | None,
    label: str | None,
    fields: set[str],
) -> Mark:
    """Правка комментария/названия: ведущему и после завершения; администратору — тоже (ACCESS.md)."""
    mark, interview = await _get_mark_locked(db, principal, mark_id)
    _check_lead(interview, principal, allow_admin=True)
    if "comment" in fields:
        mark.comment = comment
    if "label" in fields:
        mark.label = label.strip() if label else None
    mark.updated_at = utcnow()
    await add_event(db, interview, EventType.MARK_UPDATED, Actor.INTERVIEWER, {"mark_id": str(mark.id)})
    return mark
