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


def probe_duration_ms(ffmpeg: str, path: Path) -> int | None:
    """Длительность из заголовка контейнера (после ремукса она есть)."""
    result = _run([ffmpeg, "-hide_banner", "-i", str(path)], timeout=60)
    if result is None:
        return None
    match = _DURATION.search(result.stderr.decode("utf-8", "replace"))
    if match is None:
        return None
    hours, minutes, seconds = match.groups()
    return round((int(hours) * 3600 + int(minutes) * 60 + float(seconds)) * 1000)


def remux_webm(ffmpeg: str, path: Path) -> bool:
    """Переписывает контейнер без перекодирования: появляются длительность и индекс перемотки (Cues в начале файла).

    MediaRecorder в Chrome пишет WebM без них, и такой файл не перематывается. Файл заменяется только при успехе.
    """
    tmp = path.with_name(path.name + ".remux.webm")
    result = _run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(path),
            "-c",
            "copy",
            "-cues_to_front",
            "1",
            str(tmp),
        ],
        timeout=600,
    )
    if result is None or result.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
        tmp.unlink(missing_ok=True)
        if result is not None:
            log.warning("remux failed: %s", result.stderr.decode("utf-8", "replace")[-300:])
        return False
    tmp.replace(path)
    return True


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
