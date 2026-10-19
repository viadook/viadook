"""Общие проверки прав (ACCESS.md): роль берётся из Principal, то есть из сессии."""

from app.core.errors import ForbiddenError
from app.deps import Principal


def require_admin(principal: Principal) -> None:
    if not principal.is_admin:
        raise ForbiddenError("Administrator role is required")
