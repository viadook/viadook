"""Звук дорожки: громкость, где идёт речь, основной тон. Только numpy; тяжёлые модели не нужны.

Шаг кадров — 20 мс. Речь определяется по энергии с адаптивным порогом (уровень шума берётся из самой записи) и
гистерезисом; если установлена Silero VAD (в составе faster-whisper), её можно подставить через `vad_mask`.
"""

import itertools
import warnings
from dataclasses import dataclass

import numpy as np

FRAME_MS = 20
WINDOW_MS = 40
F0_WINDOW_MS = 50
OCTAVE_COST = 0.03
F0_MIN_HZ = 70.0
F0_MAX_HZ = 400.0
_EPS = 1e-10


@dataclass(frozen=True)
class VadConfig:
    enter_db: float = 12.0  # речь начинается, когда кадр громче шума на столько дБ
    stay_db: float = 7.0  # и продолжается, пока громче шума на столько
    floor_db: float = -55.0  # ниже этого уровня речи не бывает, как бы тихо ни было вокруг
    min_speech_ms: int = 160
    close_gap_ms: int = 240  # паузы короче этого внутри речи не считаются паузами
    noise_percentile: float = 10.0


def frame_rms_db(samples: np.ndarray, rate: int) -> np.ndarray:
    """Громкость каждого кадра (окно 40 мс, шаг 20 мс) в дБFS; тишина ограничена снизу −100 дБ."""
    hop = rate * FRAME_MS // 1000
    win = rate * WINDOW_MS // 1000
    if len(samples) < win:
        return np.full(0, -100.0, dtype=np.float32)
    count = 1 + (len(samples) - win) // hop
    power = np.empty(count, dtype=np.float64)
    squares = np.square(samples.astype(np.float64))
    cumulative = np.concatenate(([0.0], np.cumsum(squares)))
    starts = np.arange(count) * hop
    power[:] = (cumulative[starts + win] - cumulative[starts]) / win
    return (10.0 * np.log10(np.maximum(power, _EPS))).astype(np.float32).clip(-100.0, 0.0)


def runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """Отрезки [начало, конец) подряд идущих True."""
    if mask.size == 0:
        return []
    padded = np.concatenate(([False], mask, [False]))
    edges = np.flatnonzero(padded[1:] != padded[:-1])
    return [(int(a), int(b)) for a, b in zip(edges[0::2], edges[1::2], strict=True)]


def clean_mask(mask: np.ndarray, *, close_gap_frames: int, min_frames: int) -> np.ndarray:
    """Склеивает близкие отрезки речи и выбрасывает слишком короткие (щелчки, дыхание)."""
    result = mask.copy()
    spans = runs(result)
    for (_, prev_end), (next_start, _) in itertools.pairwise(spans):
        if next_start - prev_end <= close_gap_frames:
            result[prev_end:next_start] = True
    for start, end in runs(result):
        if end - start < min_frames:
            result[start:end] = False
    return result


def energy_vad(rms_db: np.ndarray, config: VadConfig | None = None) -> np.ndarray:
    """Кадры, где идёт речь. Порог — относительно уровня шума записи, но не ниже абсолютного пола."""
    config = config or VadConfig()
    if rms_db.size == 0:
        return np.zeros(0, dtype=bool)
    noise = float(np.percentile(rms_db, config.noise_percentile))
    enter = max(noise + config.enter_db, config.floor_db)
    stay = max(noise + config.stay_db, config.floor_db)
    strong = rms_db >= enter
    weak = rms_db >= stay
    # гистерезис: включённые кадры расширяются на соседние выше нижнего порога
    mask = np.zeros_like(strong)
    for start, end in runs(weak):
        if strong[start:end].any():
            mask[start:end] = True
    return clean_mask(
        mask,
        close_gap_frames=config.close_gap_ms // FRAME_MS,
        min_frames=config.min_speech_ms // FRAME_MS,
    )


def suppress_leak(own: np.ndarray, other: np.ndarray, own_level_db: np.ndarray, margin_db: float = 12.0) -> np.ndarray:
    """Убирает из речи дорожки кадры, где она лишь слышит собеседника (колонки → микрофон).

    Если оба «говорят» одновременно, кадр остаётся у того, чей микрофон ловит голос не тише обычного уровня его
    собственной речи минус `margin_db`. Настоящие перебивания (оба громкие) сохраняются.
    """
    solo = own & ~other
    if int(solo.sum()) < 50:  # нет «чистой» речи, по которой можно судить об обычном уровне
        return own
    usual = float(np.median(own_level_db[solo]))
    return own & (~other | (own_level_db >= usual - margin_db))


def vad_mask_from_samples(speech: list[tuple[int, int]], rate: int, frames: int) -> np.ndarray:
    """Кадры по отрезкам речи в отсчётах (формат Silero VAD)."""
    mask = np.zeros(frames, dtype=bool)
    hop = rate * FRAME_MS // 1000
    for start, end in speech:
        mask[min(frames, start // hop) : min(frames, -(-end // hop))] = True
    return mask


def f0_track(samples: np.ndarray, rate: int, frame_mask: np.ndarray, *, chunk_frames: int = 3000) -> np.ndarray:
    """Основной тон кадров в Гц; NaN там, где кадр не отмечен в маске или не звонкий.

    Метод — автокорреляция по Boersma (1993): окно 50 мс с центром в кадре, корреляция сигнала делится на корреляцию
    самого окна (иначе длинные лаги занижены и выбирается октава выше), берётся наибольший пик с небольшой платой за
    октаву, параболическая интерполяция и медианный фильтр по трём кадрам. Считается только по кадрам речи.
    """
    hop = rate * FRAME_MS // 1000
    win = rate * F0_WINDOW_MS // 1000
    centre_shift = (rate * WINDOW_MS // 1000) // 2 - win // 2  # кадр громкости 40 мс; окно тона 50 мс с тем же центром
    frames = len(frame_mask)
    out = np.full(frames, np.nan, dtype=np.float32)
    lag_min = int(rate / F0_MAX_HZ)
    lag_max = min(win - 2, int(rate / F0_MIN_HZ))
    fft_size = 1 << (2 * win - 1).bit_length()
    window = np.hanning(win).astype(np.float64)
    window_acf = np.fft.irfft(np.abs(np.fft.rfft(window, n=fft_size)) ** 2, n=fft_size)[: lag_max + 2]
    window_acf = window_acf / window_acf[0]
    indices = np.flatnonzero(frame_mask)
    for first in range(0, len(indices), chunk_frames):
        batch = indices[first : first + chunk_frames]
        starts = batch * hop + centre_shift
        valid = (starts >= 0) & (starts + win <= len(samples))
        batch, starts = batch[valid], starts[valid]
        if batch.size == 0:
            continue
        frames_matrix = np.stack([samples[s : s + win] for s in starts]).astype(np.float64)
        frames_matrix -= frames_matrix.mean(axis=1, keepdims=True)
        frames_matrix *= window
        spectrum = np.fft.rfft(frames_matrix, n=fft_size, axis=1)
        acf = np.fft.irfft(np.abs(spectrum) ** 2, n=fft_size, axis=1)[:, : lag_max + 2]
        energy = acf[:, 0]
        norm = (acf / np.maximum(energy[:, None], _EPS)) / window_acf[None, :]
        for k, frame in enumerate(batch):
            if energy[k] < 1e-8:
                continue
            row = norm[k, : lag_max + 2]
            segment = row[lag_min : lag_max + 1]
            peaks = np.flatnonzero((segment[1:-1] >= segment[:-2]) & (segment[1:-1] >= segment[2:])) + 1
            if peaks.size == 0 or segment[peaks].max() < 0.5:
                continue
            # небольшая «плата за октаву» в пользу короткого лага: при равных пиках берётся основной тон
            score = segment[peaks] - OCTAVE_COST * np.log2((lag_min + peaks) / lag_min)
            lag = lag_min + int(peaks[int(score.argmax())])
            a, b, c = row[lag - 1], row[lag], row[lag + 1]
            denominator = a - 2 * b + c
            shift = 0.5 * (a - c) / denominator if abs(denominator) > _EPS else 0.0
            out[frame] = rate / (lag + float(np.clip(shift, -1, 1)))
    if frames >= 3:
        smooth = out.copy()
        stack = np.stack([out[:-2], out[1:-1], out[2:]])
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # кадры, где все три соседа без тона
            smooth[1:-1] = np.where(np.isnan(stack).sum(axis=0) >= 2, np.nan, np.nanmedian(stack, axis=0))
        out = smooth
    return out


def per_second(values: np.ndarray, hop_ms: int, seconds: int, how: str = "mean") -> np.ndarray:
    """Сворачивает кадровый ряд в посекундный. NaN игнорируются; секунда без значений → NaN."""
    per = 1000 // hop_ms
    out = np.full(seconds, np.nan, dtype=np.float32)
    usable = min(seconds, len(values) // per)
    if usable == 0:
        return out
    block = values[: usable * per].reshape(usable, per).astype(np.float64)
    valid = ~np.isnan(block)
    counts = valid.sum(axis=1)
    safe = np.where(valid, block, 0.0)
    if how == "mean":
        with np.errstate(invalid="ignore", divide="ignore"):
            res = safe.sum(axis=1) / counts
    elif how == "median":
        res = np.array([np.median(r[v]) if v.any() else np.nan for r, v in zip(block, valid, strict=True)])
    elif how == "max":
        res = np.where(counts > 0, np.where(valid, block, -np.inf).max(axis=1), np.nan)
    else:
        raise ValueError(how)
    out[:usable] = np.where(counts > 0, res, np.nan).astype(np.float32)
    return out


def hz_to_semitones(f0_hz: np.ndarray, reference_hz: float = 100.0) -> np.ndarray:
    with np.errstate(invalid="ignore", divide="ignore"):
        return (12.0 * np.log2(f0_hz / reference_hz)).astype(np.float32)
