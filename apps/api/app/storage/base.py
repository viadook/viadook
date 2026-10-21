"""Интерфейс хранилища файлов записи."""

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from fastapi import Response


@dataclass(frozen=True)
class StoredObject:
    key: str
    size_bytes: int


@dataclass(frozen=True)
class AssembledObject(StoredObject):
    sha256: str  # хэш склеенного содержимого (до возможной обработки контейнера)


class StorageBackend(Protocol):
    def egress_filepath(self, key: str) -> str:
        """Путь, который передаётся Egress для записи (LiveKit сам добавляет расширение)."""
        ...

    def key_from_egress_path(self, path: str) -> str:
        """Обратное преобразование: путь из результата Egress -> ключ хранения."""
        ...

    async def stat(self, key: str) -> StoredObject | None: ...

    async def write(self, key: str, data: bytes) -> StoredObject:
        """Сохраняет небольшой объект целиком (кусок записи с устройства); запись атомарна."""
        ...

    async def assemble(self, key: str, parts: list[str]) -> AssembledObject:
        """Склеивает объекты `parts` по порядку в `key`, потоково, и считает SHA-256 результата."""
        ...

    async def delete(self, keys: list[str]) -> None:
        """Удаляет объекты; отсутствующие пропускает."""
        ...

    def local_path(self, key: str) -> Path | None:
        """Путь к файлу на диске, если хранилище локальное (для сборки архива); иначе None."""
        ...

    def serve(self, key: str, *, filename: str, media_type: str | None, inline: bool) -> Response:
        """HTTP-ответ с файлом; обязан поддерживать Range (перемотка в плеере)."""
        ...
