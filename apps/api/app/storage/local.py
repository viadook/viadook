"""Файлы на локальном диске. Каталог общий с Egress (infra/docker-compose.yml: том /out)."""

import asyncio
import hashlib
import os
from pathlib import Path, PurePosixPath

from fastapi import Response
from starlette.responses import FileResponse

from app.storage.base import AssembledObject, StoredObject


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

    async def assemble(self, key: str, parts: list[str]) -> AssembledObject:
        target = self._path(key)
        sources = [self._path(part) for part in parts]

        def _assemble() -> tuple[int, str]:
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_name(target.name + ".tmp")
            digest, total = hashlib.sha256(), 0
            with tmp.open("wb") as out:
                for source in sources:
                    with source.open("rb") as part:
                        while block := part.read(1024 * 1024):
                            out.write(block)
                            digest.update(block)
                            total += len(block)
            os.replace(tmp, target)
            return total, digest.hexdigest()

        size, sha = await asyncio.to_thread(_assemble)
        return AssembledObject(key=key, size_bytes=size, sha256=sha)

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

    def serve(self, key: str, *, filename: str, media_type: str | None, inline: bool) -> Response:
        return FileResponse(
            self._path(key),
            media_type=media_type,
            filename=filename,
            content_disposition_type="inline" if inline else "attachment",
        )
