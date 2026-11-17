from functools import lru_cache
from typing import Annotated

from fastapi import Depends

from app.core.config import get_settings
from app.media.base import MediaServer


@lru_cache
def get_media_server() -> MediaServer:
    """Один экземпляр на процесс. Тесты подменяют через app.dependency_overrides[get_media_server]."""
    settings = get_settings()
    if settings.media_backend == "fake":
        from app.media.fake import FakeMediaServer

        return FakeMediaServer()
    from app.media.livekit import LiveKitMediaServer

    return LiveKitMediaServer(
        public_url=settings.livekit_public_url,
        api_url=settings.livekit_api_url,
        api_key=settings.livekit_api_key,
        api_secret=settings.livekit_api_secret,
        storage_settings=settings,
    )


Media = Annotated[MediaServer, Depends(get_media_server)]
