"""Заглушка медиасервера для тестов и работы без Docker: всё состояние в памяти, управляется из теста."""

import json
import uuid
from dataclasses import dataclass, field
from datetime import datetime

from app.media.base import FileResult, MediaEvent, MediaParticipant, MediaTrack, TokenRole
from app.models.enums import Source, TrackKind

_KIND = {Source.CAMERA: TrackKind.VIDEO, Source.MICROPHONE: TrackKind.AUDIO, Source.SCREEN: TrackKind.VIDEO}


def _file_result(f: dict | None) -> FileResult | None:
    if not f:
        return None

    def when(key: str) -> datetime | None:
        return datetime.fromisoformat(f[key]) if f.get(key) else None

    return FileResult(
        filename=f["filename"],
        started_at=when("started_at"),
        ended_at=when("ended_at"),
        duration_ms=f.get("duration_ms"),
        size_bytes=f.get("size_bytes"),
    )


@dataclass
class FakeEgress:
    egress_id: str
    room: str
    track_sid: str
    filepath: str
    stopped: bool = False


@dataclass
class FakeMediaServer:
    public_url: str = "ws://fake-livekit"
    # комната -> identity -> sid -> трек
    rooms: dict[str, dict[str, dict[str, MediaTrack]]] = field(default_factory=dict)
    egresses: list[FakeEgress] = field(default_factory=list)
    deleted_rooms: list[str] = field(default_factory=list)
    issued_tokens: list[dict] = field(default_factory=list)

    # --- управление из теста ---
    def join(self, room: str, identity: str) -> None:
        self.rooms.setdefault(room, {}).setdefault(identity, {})

    def leave(self, room: str, identity: str) -> None:
        self.rooms.get(room, {}).pop(identity, None)

    def publish(self, room: str, identity: str, source: Source, *, muted: bool = False) -> str:
        self.join(room, identity)
        sid = f"TR_{uuid.uuid4().hex[:12]}"
        self.rooms[room][identity][sid] = MediaTrack(sid=sid, source=source, kind=_KIND[source], muted=muted)
        return sid

    def unpublish(self, room: str, identity: str, source: Source) -> None:
        tracks = self.rooms.get(room, {}).get(identity, {})
        for sid in [s for s, t in tracks.items() if t.source == source]:
            del tracks[sid]

    def set_muted(self, room: str, identity: str, source: Source, muted: bool) -> None:
        tracks = self.rooms[room][identity]
        for sid, t in list(tracks.items()):
            if t.source == source:
                tracks[sid] = MediaTrack(sid=sid, source=t.source, kind=t.kind, muted=muted)

    def active_egresses(self) -> list[FakeEgress]:
        return [e for e in self.egresses if not e.stopped]

    # --- интерфейс MediaServer ---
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
        self.issued_tokens.append(
            {"room": room, "identity": identity, "name": name, "role": role, "sources": sources, "ttl": ttl_seconds}
        )
        return f"fake-token:{role}:{identity}"

    async def list_participants(self, room: str) -> list[MediaParticipant]:
        return [MediaParticipant(identity=i, tracks=tuple(t.values())) for i, t in self.rooms.get(room, {}).items()]

    async def start_track_egress(self, *, room: str, track_sid: str, filepath: str) -> str:
        eg = FakeEgress(f"EG_{uuid.uuid4().hex[:10]}", room, track_sid, filepath)
        self.egresses.append(eg)
        return eg.egress_id

    async def stop_egress(self, egress_id: str) -> None:
        for e in self.egresses:
            if e.egress_id == egress_id:
                e.stopped = True

    async def delete_room(self, room: str) -> None:
        self.deleted_rooms.append(room)
        self.rooms.pop(room, None)

    def parse_webhook(self, body: bytes, authorization: str | None) -> MediaEvent:
        if authorization != "fake-signature":
            raise ValueError("bad signature")
        d = json.loads(body)
        f = d.get("file")
        return MediaEvent(
            event=d["event"],
            room=d.get("room"),
            identity=d.get("identity"),
            track_sid=d.get("track_sid"),
            egress_id=d.get("egress_id"),
            egress_ok=d.get("egress_ok"),
            file=_file_result(f),
            raw=d,
        )
