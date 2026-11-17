"""Что происходит на экране респондента: насколько часто меняется картинка и возвращается ли он на уже виденные экраны.

Кадры берутся 2 раза в секунду и сжимаются до 72×64 в оттенках серого. Это не распознавание интерфейса: по числам
видно «экран стоит» (простой), «экран бурлит» и «вернулся туда, где уже был» (хэш кадра, 64 бита).
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from viadook_processing.experimental.video import iter_frames

WIDTH, HEIGHT, FPS = 72, 64, 2


@dataclass(frozen=True)
class ScreenConfig:
    change_threshold: int = (
        10  # пиксель считается изменившимся, если яркость изменилась больше, чем на столько (из 255)
    )
    stable_below: float = 0.003  # доля изменившихся пикселей, ниже которой экран «стоит»
    stable_frames: int = 2  # столько кадров подряд (1 с) нужно, чтобы состояние считалось устойчивым
    burst_at: float = 0.2  # доля изменений, с которой кадр считается резкой сменой (переход, загрузка страницы)
    burst_gap_ms: int = 2000
    revisit_hamming: int = 4  # на сколько бит из 64 хэши могут отличаться у «того же» экрана
    revisit_min_age_ms: int = 15_000  # вернуться можно на экран, виденный не менее чем столько назад


@dataclass
class ScreenResult:
    activity: np.ndarray  # по секундам: наибольшая доля изменившейся картинки за секунду; NaN — кадров нет
    revisits_ms: list[int] = field(default_factory=list)
    bursts_ms: list[int] = field(default_factory=list)


def dhash(frame: np.ndarray) -> int:
    """64-битный хэш различий соседних блоков 8×8 пикселей (по 9 блоков в 8 строках)."""
    blocks = frame.reshape(8, 8, 9, 8).mean(axis=(1, 3))  # 8 строк × 9 блоков
    bits = (blocks[:, 1:] > blocks[:, :-1]).ravel()
    value = 0
    for bit in bits:
        value = (value << 1) | int(bit)
    return value


def analyze_screen(
    ffmpeg: str,
    path: Path,
    seconds: int,
    config: ScreenConfig | None = None,
    progress: Callable[[float], None] | None = None,
) -> ScreenResult:
    config = config or ScreenConfig()
    activity = np.full(max(seconds, 0), np.nan, dtype=np.float32)
    result = ScreenResult(activity)
    previous: np.ndarray | None = None
    stable_run = 0
    states: list[tuple[int, int]] = []  # (время, хэш) устойчивых состояний экрана
    last_burst = -(10**9)
    total = max(1, seconds * FPS)
    for index, frame in enumerate(
        iter_frames(ffmpeg, path, fps=FPS, width=WIDTH, height=HEIGHT, pix_fmt="gray", channels=1)
    ):
        t_ms = index * 1000 // FPS
        second = t_ms // 1000
        if previous is None:
            previous = frame
            continue
        changed = float((np.abs(frame.astype(np.int16) - previous.astype(np.int16)) > config.change_threshold).mean())
        previous = frame
        if second < len(activity):
            current = activity[second]
            activity[second] = changed if np.isnan(current) else max(current, changed)
        if changed >= config.burst_at and t_ms - last_burst >= config.burst_gap_ms:
            result.bursts_ms.append(t_ms)
            last_burst = t_ms
        stable_run = stable_run + 1 if changed < config.stable_below else 0
        if stable_run == config.stable_frames:
            value = dhash(frame)
            if not (
                states and (states[-1][1] ^ value).bit_count() <= config.revisit_hamming
            ):  # тот же экран — не новое
                if any(
                    t_ms - when >= config.revisit_min_age_ms and (old ^ value).bit_count() <= config.revisit_hamming
                    for when, old in states[:-1]
                ):
                    result.revisits_ms.append(t_ms)
                states.append((t_ms, value))
        if progress is not None and index % 120 == 0:
            progress(min(1.0, index / total))
    return result
