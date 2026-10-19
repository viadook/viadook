"""Единый источник времени (UTC). В тестах подменяется через set_clock, чтобы проверять сроки и порядок событий."""

from collections.abc import Callable
from datetime import UTC, datetime

_now: Callable[[], datetime] = lambda: datetime.now(UTC)  # noqa: E731


def utcnow() -> datetime:
    return _now()


def set_clock(fn: Callable[[], datetime] | None) -> None:
    global _now
    _now = fn or (lambda: datetime.now(UTC))


def to_ms(dt: datetime) -> int:
    """Unix-время в миллисекундах — единица шкалы времени интервью (manifest.json)."""
    return int(dt.timestamp() * 1000)
