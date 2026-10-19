from datetime import datetime

from pydantic import BaseModel, ConfigDict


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
