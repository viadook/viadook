from contextlib import asynccontextmanager
from types import SimpleNamespace

from pydantic import SecretStr

from app.core.config import Settings
from app.media.livekit import LiveKitMediaServer


async def test_egress_gets_the_internal_s3_endpoint_and_object_key(monkeypatch):
    captured = []

    async def start(request):
        captured.append(request)
        return SimpleNamespace(egress_id="egress-test")

    @asynccontextmanager
    async def client():
        yield SimpleNamespace(egress=SimpleNamespace(start_track_egress=start))

    settings = Settings(
        storage_backend="s3",
        s3_endpoint_url="http://localhost:59000",
        s3_public_endpoint_url="https://objects.example.invalid",
        s3_egress_endpoint_url="http://rustfs:9000",
        s3_bucket="recordings",
        s3_access_key="test-key",
        s3_secret_key=SecretStr("test-secret"),
    )
    media = LiveKitMediaServer(
        public_url="ws://localhost:7880",
        api_url="http://localhost:7880",
        api_key="test-key",
        api_secret="test-secret",
        storage_settings=settings,
    )
    monkeypatch.setattr(media, "_client", client)
    assert (
        await media.start_track_egress(room="room", track_sid="track", filepath="interviews/i/camera-1")
        == "egress-test"
    )
    output = captured[0].file
    assert output.filepath == "interviews/i/camera-1"
    assert output.WhichOneof("output") == "s3"
    assert output.s3.endpoint == "http://rustfs:9000"
    assert output.s3.bucket == "recordings" and output.s3.force_path_style
