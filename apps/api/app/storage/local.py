"""Файлы на локальном диске. Каталог общий с Egress (infra/docker-compose.yml: том /out)."""

import asyncio
import os
import shutil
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

    async def write(self, key: str, data: bytes) -> StoredObject:
        path = self._path(key)

        def _write() -> None:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(path.name + ".tmp")
            tmp.write_bytes(data)
            os.replace(tmp, path)  # читатель не увидит наполовину записанный кусок

        await asyncio.to_thread(_write)
        return StoredObject(key=key, size_bytes=len(data))

    def open(self, key: str):
        return self._path(key).open("rb")

    async def write_file(self, key: str, path: Path) -> StoredObject:
        target = self._path(key)

        def _write() -> int:
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_name(target.name + ".tmp")
            shutil.copyfile(path, tmp)
            os.replace(tmp, target)
            return target.stat().st_size

        return StoredObject(key=key, size_bytes=await asyncio.to_thread(_write))

    async def delete(self, keys: list[str]) -> None:
        paths = [self._path(key) for key in keys]

        def _delete() -> None:
            for path in paths:
                path.unlink(missing_ok=True)
            for parent in {p.parent for p in paths}:
                try:
                    if parent != self.root and not any(parent.iterdir()):
                        parent.rmdir()  # пустой каталог кусков
                except OSError:
                    pass

        await asyncio.to_thread(_delete)

    async def serve(
        self,
        obj: StoredObject,
        *,
        filename: str,
        media_type: str | None,
        inline: bool,
        range_header: str | None = None,
    ) -> Response:
        # FileResponse читает Range из ASGI scope.
        return FileResponse(
            self._path(obj.key),
            media_type=media_type,
            filename=filename,
            content_disposition_type="inline" if inline else "attachment",
            headers={"Cache-Control": "private, no-store"},
        )
