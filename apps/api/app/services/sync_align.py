"""Точное совмещение записи с устройства со шкалой сервера по общему звуку (RECORDING_AND_SYNC.md, §4).

Идея: микрофон один и тот же. Его звук есть и в файле, записанном на устройстве, и в файле, который записал сервер из
WebRTC-потока. Обобщённая взаимная корреляция с фазовым взвешиванием (GCC-PHAT) находит сдвиг между двумя записями
одного сигнала с точностью до долей миллисекунды, а сдвиги по нескольким окнам дают дрейф и проверку согласованности.

Модуль чистый (numpy, без ввода-вывода): звук расшифровывает вызывающий код (`media_tools.decode_audio`).
"""

from dataclasses import dataclass, field

import numpy as np

RATE = 16_000
WINDOW_S = 15.0  # длина окна сопоставления
SEARCH_S = 4.0  # насколько грубая оценка может ошибаться в каждую сторону
MAX_WINDOWS = 8
MIN_PSR = 6.0  # отношение пика корреляции к фону, ниже — окно не используем
PHAT_BETA = 0.8  # 1.0 — классический PHAT; меньше — меньше усиливаются шумовые полосы
BAND_HZ = (100.0, 5000.0)  # полоса речи: вне неё в спектре только «края» окна, а не сигнал
SILENCE_RMS = 0.003  # окна тише этого не берём: корреляция тишины ничего не говорит
DRIFT_WARN_PPM = 200.0


@dataclass(frozen=True)
class ReferenceAudio:
    """Звук файла, записанного сервером: когда файл начался по серверным часам и сами отсчёты."""

    start_ms: float
    samples: np.ndarray
    ref_id: str = ""


@dataclass(frozen=True)
class WindowFit:
    local_ms: float  # положение окна в локальном файле
    shift_ms: float  # на сколько реальное положение отличается от ожидаемого по грубой оценке
    psr: float  # отношение пика к фону
    ref_id: str = ""


@dataclass
class AlignResult:
    offset_ms: float  # прибавить к грубой оценке старта файла (значение в середине записи)
    drift_ppm: float  # дрейф локальных часов относительно записи сервера
    error_ms: float  # разброс сдвигов по окнам вокруг прямой (устойчивая оценка)
    confidence: float  # 0…1: доля удачных окон и их чёткость
    windows_used: int
    windows_total: int
    warnings: list[str] = field(default_factory=list)
    fits: list[WindowFit] = field(default_factory=list)


def _taper(length: int, fade: float = 0.05) -> np.ndarray:
    """Окно Тьюки: ровное в середине, плавные края по `fade` длины с каждой стороны."""
    edge = max(int(length * fade), 1)
    window = np.ones(length, dtype=np.float32)
    ramp = (0.5 - 0.5 * np.cos(np.linspace(0, np.pi, edge, dtype=np.float32))).astype(np.float32)
    window[:edge] = ramp
    window[-edge:] = ramp[::-1]
    return window


def gcc_phat(ref: np.ndarray, sig: np.ndarray, margin: int) -> tuple[float, float]:
    """-> (сдвиг в отсчётах, PSR). `ref` длиннее `sig` на `margin` с каждой стороны; 0 — «лежит ровно по центру»."""
    rate = RATE
    n = 1 << int(np.ceil(np.log2(len(ref) + len(sig))))
    # Плавные края: резкий обрез окна даёт в спектре «гребёнку» одинаковой фазы, которая после выравнивания (PHAT)
    # складывается в ложный пик там, где края двух окон совпали.
    spectrum = np.fft.rfft(ref * _taper(len(ref)), n) * np.conj(np.fft.rfft(sig * _taper(len(sig)), n))
    freqs = np.fft.rfftfreq(n, 1 / rate)
    spectrum[(freqs < BAND_HZ[0]) | (freqs > BAND_HZ[1])] = 0.0
    magnitude = np.abs(spectrum)
    spectrum /= np.maximum(magnitude, 1e-3 * float(magnitude.mean()) + 1e-20) ** PHAT_BETA
    cc = np.fft.irfft(spectrum, n)[: 2 * margin + 1]  # индекс k — «sig начинается в ref[k]»
    k = int(np.argmax(cc))
    peak = float(cc[k])
    if 0 < k < len(cc) - 1:  # параболическая интерполяция вершины
        left, mid, right = float(cc[k - 1]), peak, float(cc[k + 1])
        denom = left - 2 * mid + right
        frac = 0.5 * (left - right) / denom if denom != 0 else 0.0
    else:
        frac = 0.0
    side = np.concatenate([cc[: max(0, k - 40)], cc[k + 41 :]])
    psr = (peak - float(side.mean())) / max(float(side.std()), 1e-12) if len(side) > 10 else 0.0
    return (k + frac) - margin, psr


def _pick_windows(local: np.ndarray, rate: int, window: int, count: int) -> list[int]:
    """Начала окон (в отсчётах): равномерно по записи, в каждой доле выбираем самое громкое место."""
    if len(local) <= window:
        return [0] if len(local) >= rate * 2 else []
    step = rate  # шаг поиска громкого места — секунда
    starts = np.arange(0, len(local) - window + 1, step)
    energy = np.array([float(np.sqrt(np.mean(local[s : s + window] ** 2))) for s in starts])
    picked: list[int] = []
    parts = np.array_split(np.arange(len(starts)), min(count, len(starts)))
    for part in parts:
        if len(part) == 0:
            continue
        best = int(part[int(np.argmax(energy[part]))])
        if energy[best] >= SILENCE_RMS:
            picked.append(int(starts[best]))
    return picked


def _slice_reference(ref: ReferenceAudio, start_ms: float, length_ms: float, rate: int) -> np.ndarray | None:
    """Кусок звука сервера с серверного момента `start_ms`; вне файла — нули. None, если почти не пересекается."""
    first = round((start_ms - ref.start_ms) * rate / 1000)
    count = round(length_ms * rate / 1000)
    lo, hi = max(first, 0), min(first + count, len(ref.samples))
    if hi - lo < count * 0.6:
        return None
    out = np.zeros(count, dtype=np.float32)
    out[lo - first : hi - first] = ref.samples[lo:hi]
    return out


def _theil_sen(x: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    """Устойчивая прямая y = a + b·x: медиана попарных наклонов, пересечение по медиане остатков."""
    slopes = [(y[j] - y[i]) / (x[j] - x[i]) for i in range(len(x)) for j in range(i + 1, len(x)) if x[j] != x[i]]
    b = float(np.median(slopes)) if slopes else 0.0
    a = float(np.median(y - b * x))
    return a, b


def align(
    local: np.ndarray,
    local_start_ms: float,
    refs: list[ReferenceAudio],
    *,
    rate: int = RATE,
    window_s: float = WINDOW_S,
    search_s: float = SEARCH_S,
    max_windows: int = MAX_WINDOWS,
) -> AlignResult | None:
    """Совмещает локальную запись с записью(ями) сервера. None — нечем или не с чем (тишина, нет пересечения)."""
    window = round(window_s * rate)
    margin = round(search_s * rate)
    window = min(window, len(local))
    if window < rate * 2 or not refs:
        return None
    window_ms = window * 1000 / rate
    starts = _pick_windows(local, rate, window, max_windows)
    fits: list[WindowFit] = []
    tried = 0
    for s in starts:
        local_ms = s * 1000 / rate
        expected = local_start_ms + local_ms  # где это окно должно быть по грубой оценке
        sig = local[s : s + window]
        best = None
        for ref in refs:
            chunk = _slice_reference(ref, expected - search_s * 1000, window_ms + 2 * search_s * 1000, rate)
            if chunk is None:
                continue
            # окно внутри куска ожидается по центру; центр = margin отсчётов от начала
            lag, psr = gcc_phat(chunk, sig, margin)
            if best is None or psr > best.psr:
                best = WindowFit(local_ms=local_ms, shift_ms=lag * 1000 / rate, psr=psr, ref_id=ref.ref_id)
        if best is not None:
            tried += 1
            if best.psr >= MIN_PSR:
                fits.append(best)
    if not fits:
        return None

    x = np.array([f.local_ms for f in fits])
    y = np.array([f.shift_ms for f in fits])
    warnings: list[str] = []
    if len(fits) >= 3 and x.max() - x.min() >= 30_000:
        a, b = _theil_sen(x, y)
    else:
        a, b = float(np.median(y)), 0.0
    residuals = y - (a + b * x)
    spread = 1.4826 * float(np.median(np.abs(residuals - np.median(residuals)))) if len(fits) >= 3 else 0.0
    mid = (x.min() + x.max()) / 2 if len(fits) > 1 else x[0]
    drift_ppm = b * 1e6
    if abs(drift_ppm) > DRIFT_WARN_PPM:
        warnings.append("drift_high")
    if len(fits) >= 3 and float(np.max(np.abs(residuals))) > 40.0:
        warnings.append("inconsistent_windows")  # сдвиг скачет: вероятно, дефект записи на сервере
    quantisation = 1000 / rate
    confidence = min(1.0, len(fits) / max(tried, 1)) * min(1.0, float(np.median([f.psr for f in fits])) / 20.0)
    return AlignResult(
        offset_ms=a + b * mid,
        drift_ppm=drift_ppm,
        error_ms=max(spread, quantisation) + quantisation,
        confidence=round(confidence, 3),
        windows_used=len(fits),
        windows_total=len(starts),
        warnings=warnings,
        fits=fits,
    )
