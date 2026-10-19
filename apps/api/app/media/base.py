"""Интерфейс медиасервера (ADR 0002). Реализации: LiveKitMediaServer и FakeMediaServer (тесты, работа без Docker)."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal, Protocol

from app.models.enums import Source, TrackKind

TokenRole = Literal["interviewer", "respondent", "observer"]


@dataclass(frozen=True)
class MediaTrack:
    sid: str
    source: Source
    kind: TrackKind
    muted: bool = False
    mime_type: str | None = None


@dataclass(frozen=True)
class MediaParticipant:
    identity: str
    tracks: tuple[MediaTrack, ...] = ()


@dataclass(frozen=True)
class FileResult:
    filename: str
    started_at: datetime | None
    ended_at: datetime | None
    duration_ms: int | None
    size_bytes: int | None


@dataclass(frozen=True)
class MediaEvent:
    """Разобранный вебхук медиасервера (только то, что нужно сервису состояния).

    event: participant_joined, participant_left, participant_connection_aborted, track_published,
    track_unpublished, egress_started, egress_updated, egress_ended, room_finished и т.д.
    """

    event: str
    room: str | None = None
    identity: str | None = None
    track_sid: str | None = None
    egress_id: str | None = None
    egress_ok: bool | None = None  # для egress_ended: завершился успешно
    egress_error: str | None = None
    file: FileResult | None = None
    created_at: datetime | None = None
    raw: dict = field(default_factory=dict)


class MediaServer(Protocol):
    @property
    def public_url(self) -> str: ...

    def room_token(
        self,
        *,
        room: str,
        identity: str,
        name: str,
        role: TokenRole,
        sources: tuple[Source, ...] = (),
        ttl_seconds: int = 600,
    ) -> str:
        """Токен входа в комнату с минимальными правами (ACCESS.md)."""
        ...

    async def list_participants(self, room: str) -> list[MediaParticipant]:
        """Участники комнаты без служебных (egress)."""
        ...

    async def start_track_egress(self, *, room: str, track_sid: str, filepath: str) -> str: ...

    async def stop_egress(self, egress_id: str) -> None: ...

    async def delete_room(self, room: str) -> None: ...

    def parse_webhook(self, body: bytes, authorization: str | None) -> MediaEvent:
        """Проверяет подпись и разбирает вебхук; при ошибке бросает ValueError."""
        ...
