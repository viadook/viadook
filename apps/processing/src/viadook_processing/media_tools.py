"""Обёртки над внешней программой ffmpeg (отдельный процесс, в код не линкуется; docs/LICENSES.md).

Все функции блокирующие: вызывать через asyncio.to_thread. Если ffmpeg недоступен, они возвращают None/False, и
вызывающий код продолжает работу без этого шага.
"""

import logging
import re
import shutil
import subprocess
from pathlib import Path

import numpy as np

log = logging.getLogger(__name__)

AUDIO_RATE = 16_000  # для совмещения хватает: шаг 62,5 мкс, с интерполяцией точнее
_DURATION = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")


def ffmpeg_path(configured: str) -> str | None:
    return shutil.which(configured)


def _run(args: list[str], timeout: float) -> subprocess.CompletedProcess[bytes] | None:
    try:
        return subprocess.run(args, capture_output=True, timeout=timeout, check=False)  # noqa: S603
    except (OSError, subprocess.TimeoutExpired):
        log.warning("ffmpeg failed to run: %s", args[:2], exc_info=True)
        return None


def decode_audio(ffmpeg: str, path: Path, rate: int = AUDIO_RATE) -> np.ndarray | None:
    """Звук файла как моно float32 в диапазоне [-1, 1]; None, если звука нет или расшифровка не удалась."""
    result = _run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(rate),
            "-f",
            "s16le",
            "-",
        ],
        timeout=900,
    )
    if result is None or result.returncode != 0 or len(result.stdout) < 2:
        return None
    return np.frombuffer(result.stdout, dtype="<i2").astype(np.float32) / 32768.0
