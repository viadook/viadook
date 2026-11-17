"""Потоковая сборка и временные локальные копии для инструментов, которым нужен путь."""

import hashlib
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

from app.storage.base import AssembledObject, StorageBackend


def assemble_to(storage: StorageBackend, key: str, parts: list[str], target: Path) -> AssembledObject:
    digest, size = hashlib.sha256(), 0
    with target.open("wb") as out:
        for part in parts:
            with storage.open(part) as source:
                while block := source.read(1024 * 1024):
                    out.write(block)
                    digest.update(block)
                    size += len(block)
    return AssembledObject(key=key, size_bytes=size, sha256=digest.hexdigest())


def materialize_to(storage: StorageBackend, key: str, target: Path) -> Path | None:
    local = storage.local_path(key)
    if local is not None:
        return local
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        with storage.open(key) as source, target.open("wb") as out:
            shutil.copyfileobj(source, out, length=1024 * 1024)
    except FileNotFoundError:
        return None
    return target


@contextmanager
def local_copy(storage: StorageBackend, key: str) -> Iterator[Path | None]:
    with tempfile.TemporaryDirectory(prefix="recording-") as tmp:
        yield materialize_to(storage, key, Path(tmp) / ("track" + PurePosixPath(key).suffix))
