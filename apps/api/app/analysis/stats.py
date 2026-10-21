"""Небольшие численные помощники для посекундных рядов (NaN = данных нет)."""

import numpy as np

MAD_TO_SIGMA = 1.4826


def moving_mean(values: np.ndarray, window: int, min_count: int = 1) -> np.ndarray:
    """Скользящее среднее по центру окна нечётной ширины; NaN игнорируются, мало значений в окне → NaN."""
    window = window if window % 2 else window + 1
    finite = np.isfinite(values)
    kernel = np.ones(window)
    total = np.convolve(np.where(finite, values, 0.0), kernel, mode="same")
    count = np.convolve(finite.astype(np.float64), kernel, mode="same")
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(count >= min_count, total / np.maximum(count, 1.0), np.nan).astype(np.float32)


def robust_z(values: np.ndarray, floor: float, min_values: int = 30) -> np.ndarray:
    """Отклонение от обычного уровня самого ряда в робастных σ (медиана и MAD); σ не меньше `floor`.

    Пол нужен, чтобы ровный ряд не давал огромных z от шума. Если значений меньше `min_values`, нормы нет → NaN.
    """
    finite = values[np.isfinite(values)]
    if finite.size < min_values:
        return np.full(values.shape, np.nan, dtype=np.float32)
    median = float(np.median(finite))
    sigma = max(MAD_TO_SIGMA * float(np.median(np.abs(finite - median))), floor)
    return ((values - median) / sigma).astype(np.float32)


def bool_runs(mask: np.ndarray, *, merge_gap: int = 0, min_length: int = 1) -> list[tuple[int, int]]:
    """Отрезки [начало, конец) из подряд идущих True; близкие (щель ≤ merge_gap) склеиваются, короткие выбрасываются."""
    if mask.size == 0:
        return []
    padded = np.concatenate(([False], mask.astype(bool), [False]))
    edges = np.flatnonzero(padded[1:] != padded[:-1])
    spans = [[int(a), int(b)] for a, b in zip(edges[0::2], edges[1::2], strict=True)]
    merged: list[list[int]] = []
    for span in spans:
        if merged and span[0] - merged[-1][1] <= merge_gap:
            merged[-1][1] = span[1]
        else:
            merged.append(span)
    return [(a, b) for a, b in merged if b - a >= min_length]


def nan_mean(values: np.ndarray) -> float | None:
    finite = values[np.isfinite(values)]
    return float(finite.mean()) if finite.size else None


def clip01(value: float) -> float:
    return max(0.0, min(1.0, value))
