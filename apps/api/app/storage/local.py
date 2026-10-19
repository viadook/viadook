"""Файлы на локальном диске. Каталог общий с Egress (infra/docker-compose.yml: том /out)."""

import asyncio
from pathlib import Path, PurePosixPath

from fastapi import Response
from starlette.responses import FileResponse

from app.storage.base import StoredObject


class LocalStorage:
    def __init__(self, root: Path, egress_out_dir: str) -> None:
        self.root = root.resolve()
        self.egress_out_dir = egress_out_dir.rstrip("/")

    def _path(self, key: str) -> Path:
        # Ключ приходит только из БД, но проверяем выход за каталог на случай ошибок (AGENTS.md, правило 11)
        path = (self.root / PurePosixPath(key)).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError("storage key escapes the root")
        return path

    def egress_filepath(self, key: str) -> str:
        return f"{self.egress_out_dir}/{key}"

    def key_from_egress_path(self, path: str) -> str:
        prefix = self.egress_out_dir + "/"
        return path[len(prefix) :] if path.startswith(prefix) else path.lstrip("/")

    def local_path(self, key: str) -> Path | None:
        path = self._path(key)
        return path if path.is_file() else None

    async def stat(self, key: str) -> StoredObject | None:
        path = self._path(key)
        if not await asyncio.to_thread(path.is_file):
            return None
        return StoredObject(key=key, size_bytes=(await asyncio.to_thread(path.stat)).st_size)

    def serve(self, key: str, *, filename: str, media_type: str | None, inline: bool) -> Response:
        return FileResponse(
            self._path(key),
            media_type=media_type,
            filename=filename,
            content_disposition_type="inline" if inline else "attachment",
        )
