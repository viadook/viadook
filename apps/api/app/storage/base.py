"""Интерфейс хранилища файлов записи."""

from contextlib import AbstractContextManager
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Protocol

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

    async def write_file(self, key: str, path: Path) -> StoredObject:
        """Публикует готовый файл потоково, не загружая его целиком в память."""
        ...

    def open(self, key: str) -> AbstractContextManager[BinaryIO]:
        """Блокирующее потоковое чтение; отсутствующий объект → FileNotFoundError. Вызывать вне event loop."""
        ...

    async def delete(self, keys: list[str]) -> None:
        """Удаляет объекты; отсутствующие пропускает."""
        ...

    def local_path(self, key: str) -> Path | None:
        """Путь к файлу на диске, если хранилище локальное (для сборки архива); иначе None."""
        ...

    async def serve(
        self,
        obj: StoredObject,
        *,
        filename: str,
        media_type: str | None,
        inline: bool,
        range_header: str | None = None,
    ) -> Response:
        """HTTP-ответ с файлом; обязан поддерживать Range (перемотка в плеере)."""
        ...
