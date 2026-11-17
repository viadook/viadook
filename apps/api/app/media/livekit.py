"""LiveKit: токены, список участников, track egress, вебхуки (livekit-api)."""

from datetime import UTC, datetime, timedelta

from livekit import api
from livekit.protocol import egress as egress_pb
from livekit.protocol import models as models_pb

from app.core.config import Settings
from app.media.base import FileResult, MediaEvent, MediaParticipant, MediaTrack, TokenRole
from app.models.enums import Source, TrackKind

_SOURCE_FROM_LK = {
    models_pb.TrackSource.CAMERA: Source.CAMERA,
    models_pb.TrackSource.MICROPHONE: Source.MICROPHONE,
    models_pb.TrackSource.SCREEN_SHARE: Source.SCREEN,
}
_LK_SOURCE_NAME = {Source.CAMERA: "camera", Source.MICROPHONE: "microphone", Source.SCREEN: "screen_share"}


def _dt_from_ns(ns: int | None) -> datetime | None:
    return datetime.fromtimestamp(ns / 1e9, tz=UTC) if ns else None


def convert_track(track: models_pb.TrackInfo) -> MediaTrack | None:
    source = _SOURCE_FROM_LK.get(track.source)
    if source is None:  # звук экрана и неизвестные источники не записываем
        return None
    kind = TrackKind.VIDEO if track.type == models_pb.TrackType.VIDEO else TrackKind.AUDIO
    return MediaTrack(sid=track.sid, source=source, kind=kind, muted=track.muted, mime_type=track.mime_type or None)


def convert_file(info: egress_pb.FileInfo) -> FileResult:
    return FileResult(
        filename=info.filename,
        started_at=_dt_from_ns(info.started_at),
        ended_at=_dt_from_ns(info.ended_at),
        duration_ms=info.duration // 1_000_000 if info.duration else None,
        size_bytes=info.size or None,
    )


class LiveKitMediaServer:
    def __init__(
        self, *, public_url: str, api_url: str, api_key: str, api_secret: str, storage_settings: Settings | None = None
    ) -> None:
        self._public_url = public_url
        self._api_url = api_url
        self._key = api_key
        self._secret = api_secret
        self._receiver = api.WebhookReceiver(api.TokenVerifier(api_key, api_secret))
        self._storage_settings = storage_settings

    @property
    def public_url(self) -> str:
        return self._public_url

    def _client(self) -> api.LiveKitAPI:
        return api.LiveKitAPI(self._api_url, self._key, self._secret)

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
        publish = role in ("interviewer", "respondent")
        grants = api.VideoGrants(
            room_join=True,
            room=room,
            can_publish=publish,
            can_subscribe=True,
            can_publish_data=False,
            can_publish_sources=[_LK_SOURCE_NAME[s] for s in sources] if publish and sources else None,
            hidden=role == "observer",
        )
        return (
            api.AccessToken(self._key, self._secret)
            .with_identity(identity)
            .with_name(name)
            .with_grants(grants)
            .with_ttl(timedelta(seconds=ttl_seconds))
            .to_jwt()
        )

    async def list_participants(self, room: str) -> list[MediaParticipant]:
        async with self._client() as lk:
            resp = await lk.room.list_participants(api.ListParticipantsRequest(room=room))
        result = []
        for p in resp.participants:
            if p.identity.startswith("EG_"):  # служебный участник Egress
                continue
            tracks = tuple(t for t in (convert_track(t) for t in p.tracks) if t)
            result.append(MediaParticipant(identity=p.identity, tracks=tracks))
        return result

    async def start_track_egress(self, *, room: str, track_sid: str, filepath: str) -> str:
        output = api.DirectFileOutput(filepath=filepath, disable_manifest=True)
        settings = self._storage_settings
        if settings is not None and settings.storage_backend == "s3":
            output.s3.CopyFrom(
                api.S3Upload(
                    access_key=settings.s3_access_key,
                    secret=settings.s3_secret_key.get_secret_value(),
                    bucket=settings.s3_bucket,
                    region=settings.s3_region,
                    endpoint=settings.s3_egress_endpoint_url or settings.s3_endpoint_url or "",
                    force_path_style=True,
                )
            )
        async with self._client() as lk:
            info = await lk.egress.start_track_egress(
                api.TrackEgressRequest(
                    room_name=room,
                    track_id=track_sid,
                    file=output,
                )
            )
        return info.egress_id

    async def stop_egress(self, egress_id: str) -> None:
        async with self._client() as lk:
            await lk.egress.stop_egress(api.StopEgressRequest(egress_id=egress_id))

    async def delete_room(self, room: str) -> None:
        async with self._client() as lk:
            await lk.room.delete_room(api.DeleteRoomRequest(room=room))

    def parse_webhook(self, body: bytes, authorization: str | None) -> MediaEvent:
        try:
            ev = self._receiver.receive(body.decode(), authorization or "")
        except Exception as exc:  # неверная подпись или формат
            raise ValueError(f"invalid webhook: {exc}") from exc
        track = ev.track.sid if ev.HasField("track") else None
        info = ev.egress_info if ev.HasField("egress_info") else None
        file = convert_file(info.file_results[0]) if info and info.file_results else None
        ok = None
        if info is not None:
            ok = info.status == egress_pb.EgressStatus.EGRESS_COMPLETE
        return MediaEvent(
            event=ev.event,
            room=ev.room.name or None,
            identity=ev.participant.identity or None,
            track_sid=track,
            egress_id=info.egress_id if info else None,
            egress_ok=ok,
            egress_error=(info.error or None) if info else None,
            file=file,
            created_at=_dt_from_ns(ev.created_at * 1_000_000_000) if ev.created_at else None,
        )
