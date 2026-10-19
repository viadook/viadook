"""Аутентификация респондента: Bearer-токен его сессии (не cookie, поэтому CSRF неприменим), ACCESS.md."""

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request

from app.core.errors import UnauthorizedError
from app.deps import DbSession
from app.models import Interview, RespondentSession
from app.services import respondent as respondent_service


@dataclass
class RespondentContext:
    session: RespondentSession
    interview: Interview


async def get_respondent(request: Request, db: DbSession) -> RespondentContext:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise UnauthorizedError()
    session, interview = await respondent_service.authenticate(db, token.strip())
    return RespondentContext(session=session, interview=interview)


CurrentRespondent = Annotated[RespondentContext, Depends(get_respondent)]
