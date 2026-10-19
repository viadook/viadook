from functools import lru_cache
from typing import Annotated

from fastapi import Depends

from app.core.config import get_settings
from app.storage.base import StorageBackend
from app.storage.local import LocalStorage


@lru_cache
def get_storage() -> StorageBackend:
    settings = get_settings()
    return LocalStorage(settings.recordings_dir, settings.egress_out_dir)


Storage = Annotated[StorageBackend, Depends(get_storage)]
