"""Общие проверки прав (ACCESS.md): роль и круг клиентов берутся из Principal, то есть из сессии."""

import uuid

from sqlalchemy import ColumnElement, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ForbiddenError, NotFoundError
from app.deps import Principal


def require_admin(principal: Principal) -> None:
    if not principal.is_admin:
        raise ForbiddenError("Administrator role is required")


def client_scope(principal: Principal, client_id_column) -> ColumnElement[bool]:
    """Условие «клиент доступен»: администратору все клиенты, интервьюеру только его команды (ADR 0016)."""
    if principal.client_ids is None:
        return true()
    return client_id_column.in_(principal.client_ids)


def can_see_client(principal: Principal, client_id: uuid.UUID) -> bool:
    return principal.client_ids is None or client_id in principal.client_ids


def ensure_client_visible(principal: Principal, client_id: uuid.UUID) -> None:
    """Чужой клиент выглядит как несуществующий (404), чтобы не раскрывать его наличие."""
    if not can_see_client(principal, client_id):
        raise NotFoundError()


async def ensure_interview_visible(db: AsyncSession, principal: Principal, interview) -> None:
    """Интервью доступно, если доступен клиент его проекта."""
    if principal.client_ids is None:
        return
    from app.models import Project  # здесь, чтобы не создавать цикл импорта

    client_id = await db.scalar(
        select(Project.client_id).where(
            Project.id == interview.project_id, Project.workspace_id == principal.workspace_id
        )
    )
    if client_id is None or client_id not in principal.client_ids:
        raise NotFoundError()
