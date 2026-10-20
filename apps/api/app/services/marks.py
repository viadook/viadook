"""Метки интервьюера (BR-23…BR-25). Время метки — время сервера."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.errors import ConflictError, ForbiddenError, NotFoundError
from app.deps import Principal
from app.models import Interview, InterviewStage, Mark
from app.models.enums import Actor, EventType, InterviewStatus, MarkKind
from app.services.access import ensure_interview_visible
from app.services.interview_state import add_event, lock_interview_for

MARKABLE = (InterviewStatus.RUNNING, InterviewStatus.PAUSED)


def _check_lead(interview: Interview, principal: Principal, *, allow_admin: bool = False) -> None:
    if interview.lead_user_id == principal.user_id or (allow_admin and principal.is_admin):
        return
    raise ForbiddenError("Only the lead interviewer can change marks", code="not_lead")


async def list_marks(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> list[Mark]:
    interview = await db.scalar(
        select(Interview).where(Interview.id == interview_id, Interview.workspace_id == principal.workspace_id)
    )
    if interview is None:
        raise NotFoundError()
    await ensure_interview_visible(db, principal, interview)
    rows = await db.scalars(
        select(Mark)
        .where(Mark.interview_id == interview_id, Mark.workspace_id == principal.workspace_id)
        .order_by(Mark.started_at)
    )
    return list(rows.all())


async def _stages_by_id(db: AsyncSession, interview: Interview) -> dict[uuid.UUID, InterviewStage]:
    rows = await db.scalars(select(InterviewStage).where(InterviewStage.interview_id == interview.id))
    return {s.id: s for s in rows.all()}


async def _open_intervals(db: AsyncSession, interview: Interview) -> list[Mark]:
    rows = await db.scalars(
        select(Mark)
        .where(Mark.interview_id == interview.id, Mark.kind == MarkKind.INTERVAL, Mark.ended_at.is_(None))
        .order_by(Mark.started_at)
    )
    return [m for m in rows.all() if m.stage_id is not None]


async def _close_mark(db: AsyncSession, interview: Interview, mark: Mark, now) -> None:
    mark.ended_at = now
    mark.updated_at = now
    await add_event(db, interview, EventType.MARK_UPDATED, Actor.INTERVIEWER, {"mark_id": str(mark.id), "ended": True})


def _new_mark(interview: Interview, principal: Principal, now, **fields) -> Mark:
    return Mark(
        workspace_id=interview.workspace_id,
        interview_id=interview.id,
        started_at=now,
        created_by=principal.user_id,
        created_at=now,
        updated_at=now,
        **fields,
    )


async def _start_stage(
    db: AsyncSession,
    interview: Interview,
    principal: Principal,
    stage: InterviewStage,
    stages: dict[uuid.UUID, InterviewStage],
    comment: str | None,
    now,
) -> Mark:
    """Правила таймеров этапов (BR-23): подэтап идёт вместе с группой, новая группа закрывает прежнюю.

    Группа = этап верхнего уровня. Запуск подэтапа открывает его группу (если она ещё не идёт) и закрывает
    соседний подэтап; запуск другой группы закрывает всё, что шло в прежней группе.
    """
    group_id = stage.parent_id or stage.id
    open_marks = await _open_intervals(db, interview)
    if any(m.stage_id == stage.id for m in open_marks):
        raise ConflictError("This stage is already running", code="stage_already_open")
    group_open = False
    for mark in open_marks:
        other = stages.get(mark.stage_id) if mark.stage_id else None
        if other is None:
            continue
        other_group = other.parent_id or other.id
        if other_group != group_id:
            await _close_mark(db, interview, mark, now)
        elif other.id == group_id:
            group_open = True
        elif stage.parent_id is not None:
            await _close_mark(db, interview, mark, now)  # соседний подэтап той же группы
    if stage.parent_id is not None and not group_open:
        group_mark = _new_mark(interview, principal, now, stage_id=group_id, kind=MarkKind.INTERVAL)
        db.add(group_mark)
        await db.flush()
        await add_event(
            db,
            interview,
            EventType.MARK_CREATED,
            Actor.INTERVIEWER,
            {"mark_id": str(group_mark.id), "kind": MarkKind.INTERVAL.value},
        )
    mark = _new_mark(interview, principal, now, stage_id=stage.id, kind=MarkKind.INTERVAL, comment=comment)
    db.add(mark)
    await db.flush()
    await add_event(
        db, interview, EventType.MARK_CREATED, Actor.INTERVIEWER, {"mark_id": str(mark.id), "kind": "interval"}
    )
    return mark


async def _current_stage_id(
    db: AsyncSession, interview: Interview, stages: dict[uuid.UUID, InterviewStage]
) -> uuid.UUID | None:
    """Самый глубокий идущий этап: к нему привязываются комментарии и точки (BR-23)."""
    open_marks = await _open_intervals(db, interview)
    best: InterviewStage | None = None
    for mark in open_marks:
        stage = stages.get(mark.stage_id) if mark.stage_id else None
        if stage is not None and (best is None or (stage.parent_id is not None and best.parent_id is None)):
            best = stage
    return best.id if best else None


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
    interview = await lock_interview_for(db, principal, interview_id)
    _check_lead(interview, principal)
    if interview.status not in MARKABLE:
        raise ConflictError("Marks can be created only while the interview is running or paused", code="invalid_state")
    stages = await _stages_by_id(db, interview)
    stage = stages.get(stage_id) if stage_id is not None else None
    if stage_id is not None and stage is None:
        raise NotFoundError("Stage not found", code="stage_not_found")
    if kind == MarkKind.INTERVAL and stage is None:
        raise ConflictError("An interval needs a stage", code="stage_required")
    now = utcnow()
    if kind == MarkKind.INTERVAL and stage is not None:
        return await _start_stage(db, interview, principal, stage, stages, comment, now)
    if stage is None:
        # Комментарий без этапа привязывается к идущему сейчас этапу (BR-23)
        stage_id = await _current_stage_id(db, interview, stages)
    if stage_id is None and not (label and label.strip()):
        # Свободная метка вне этапов должна иметь название (Вопрос 6)
        raise ConflictError("A free mark needs a label", code="label_required")
    mark = _new_mark(
        interview,
        principal,
        now,
        stage_id=stage_id,
        kind=kind,
        label=label.strip() if label and label.strip() else None,
        comment=comment,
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
    interview = await lock_interview_for(db, principal, mark.interview_id)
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
        stages = await _stages_by_id(db, interview)
        stage = stages.get(mark.stage_id) if mark.stage_id else None
        if stage is not None and stage.parent_id is None:
            # Остановка группы останавливает её подэтапы
            for child in await _open_intervals(db, interview):
                child_stage = stages.get(child.stage_id) if child.stage_id else None
                if child_stage is not None and child_stage.parent_id == stage.id:
                    await _close_mark(db, interview, child, now)
        await _close_mark(db, interview, mark, now)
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
