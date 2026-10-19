from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints


class ApiModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Problem(BaseModel):
    """Тело ошибки (application/problem+json), ADR 0013."""

    type: str
    title: str
    status: int
    code: str
    detail: str


class Page[T](BaseModel):
    items: list[T]
    next_cursor: str | None = None


UtcDatetime = datetime

Name200 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Title300 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
