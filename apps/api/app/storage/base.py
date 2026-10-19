"""Интерфейс хранилища файлов записи (ADR 0004)."""

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from fastapi import Response


@dataclass(frozen=True)
class StoredObject:
    key: str
    size_bytes: int


class StorageBackend(Protocol):
    def egress_filepath(self, key: str) -> str:
        """Путь, который передаётся Egress для записи (LiveKit сам добавляет расширение)."""
        ...

    def key_from_egress_path(self, path: str) -> str:
        """Обратное преобразование: путь из результата Egress -> ключ хранения."""
        ...

    async def stat(self, key: str) -> StoredObject | None: ...

    def local_path(self, key: str) -> Path | None:
        """Путь к файлу на диске, если хранилище локальное (для сборки архива); иначе None."""
        ...

    def serve(self, key: str, *, filename: str, media_type: str | None, inline: bool) -> Response:
        """HTTP-ответ с файлом; обязан поддерживать Range (перемотка в плеере)."""
        ...
