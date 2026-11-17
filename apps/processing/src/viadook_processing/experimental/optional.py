"""Необязательные тяжёлые зависимости анализа (группа `analysis`): MediaPipe и faster-whisper.

Обе библиотеки при импорте требуют пакеты, которые мы не ставим: `cv2` (OpenCV, нужен только для рисования) и `av`
(PyAV; его колёса несут libx264/libx265 под GPL, что запрещено правилом о лицензиях). Мы ими не пользуемся: звук и кадры
читаем сами через ffmpeg. Поэтому при отсутствии настоящих модулей подставляем пустые заглушки; любой вызов через
заглушку падает с понятной ошибкой.
"""

import importlib
import sys
import types
from pathlib import Path
from typing import Any


class _Unavailable(types.ModuleType):
    def __getattr__(self, name: str) -> Any:
        raise ImportError(f"модуль {self.__name__!r} намеренно не установлен (см. docs/LICENSES.md); вызван {name!r}")


def _stub_if_missing(name: str) -> None:
    if name in sys.modules:
        return
    try:
        importlib.import_module(name)
    except ImportError:
        sys.modules[name] = _Unavailable(name)


def import_mediapipe() -> Any | None:
    _stub_if_missing("cv2")
    try:
        import mediapipe  # pyright: ignore[reportMissingImports]
    except ImportError:
        return None
    return mediapipe


def import_faster_whisper() -> Any | None:
    _stub_if_missing("av")
    try:
        import faster_whisper  # pyright: ignore[reportMissingImports]
    except ImportError:
        return None
    return faster_whisper


def face_model_path(models_dir: Path) -> Path:
    return models_dir / "face_landmarker.task"


def whisper_model_dir(models_dir: Path, name: str) -> Path:
    return models_dir / f"whisper-{name}"
