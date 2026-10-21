"""Чтение кадров видео через внешнюю программу ffmpeg (потоком, без файлов на диске)."""

import re
import subprocess
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import numpy as np

_SIZE = re.compile(r"Video:.*?,\s*(\d{2,5})x(\d{2,5})")


def probe_size(ffmpeg: str, path: Path) -> tuple[int, int] | None:
    """Размер кадра первой видеодорожки; None, если видео нет."""
    try:
        result = subprocess.run(  # noqa: S603
            [ffmpeg, "-hide_banner", "-i", str(path)], capture_output=True, timeout=60, check=False
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    match = _SIZE.search(result.stderr.decode("utf-8", "replace"))
    return (int(match.group(1)), int(match.group(2))) if match else None


@contextmanager
def _decoder(args: list[str]) -> Iterator[subprocess.Popen[bytes]]:
    process = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)  # noqa: S603
    try:
        yield process
    finally:
        if process.stdout is not None:
            process.stdout.close()
        process.kill()
        process.wait()


def iter_frames(
    ffmpeg: str,
    path: Path,
    *,
    fps: float,
    width: int,
    height: int,
    pix_fmt: str,
    channels: int,
    max_seconds: float | None = None,
) -> Iterator[np.ndarray]:
    """Кадры `fps` в секунду размера width×height; форма (height, width) для gray и (height, width, 3) для rgb24."""
    args = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin"]
    if max_seconds is not None:
        args += ["-t", str(max_seconds)]
    args += ["-i", str(path), "-an", "-vf", f"fps={fps},scale={width}:{height}:flags=area", "-pix_fmt", pix_fmt]
    args += ["-f", "rawvideo", "-"]
    size = width * height * channels
    shape = (height, width) if channels == 1 else (height, width, channels)
    with _decoder(args) as process:
        assert process.stdout is not None
        while True:
            buffer = process.stdout.read(size)
            if len(buffer) < size:
                return
            yield np.frombuffer(buffer, dtype=np.uint8).reshape(shape)
