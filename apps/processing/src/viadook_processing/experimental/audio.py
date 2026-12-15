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
F0_MIN_HZ = 55.0  # eGeMAPS (Eyben et al., 2016): нижняя граница мужского голоса
F0_MAX_HZ = 600.0  # не обрезает пики женского и эмоционально напряжённого голоса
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


def energy_vad(rms_db: np.ndarray, config: VadConfig | None = None, *, close_gap_ms: int | None = None) -> np.ndarray:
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
    gap_ms = config.close_gap_ms if close_gap_ms is None else close_gap_ms
    return clean_mask(
        mask,
        close_gap_frames=gap_ms // FRAME_MS,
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


def speech_rate_per_second(
    rms_db: np.ndarray,
    speech_mask: np.ndarray,
    seconds: int,
    *,
    min_prominence_db: float = 3.0,
    min_peak_gap_frames: int = 5,
    window_s: int = 3,
) -> np.ndarray:
    """Оценка темпа речи (слогов/с) по пикам огибающей громкости в речевых кадрах; NaN, когда речи нет."""
    per = 1000 // FRAME_MS
    out = np.full(seconds, np.nan, dtype=np.float32)
    usable_frames = min(len(rms_db), len(speech_mask), seconds * per)
    if usable_frames < 5:
        return out
    env = rms_db[:usable_frames].astype(np.float64)
    mask = speech_mask[:usable_frames].astype(bool)
    # лёгкое сглаживание по 3 кадрам (60 мс), чтобы убрать дрожание на согласных
    smooth = np.convolve(env, np.array([0.25, 0.5, 0.25]), mode="same")
    peaks = np.zeros(usable_frames, dtype=np.float32)
    last_peak = -min_peak_gap_frames
    for i in range(1, usable_frames - 1):
        if not mask[i]:
            continue
        if smooth[i] > smooth[i - 1] and smooth[i] >= smooth[i + 1]:
            lo = max(0, i - min_peak_gap_frames)
            hi = min(usable_frames, i + min_peak_gap_frames + 1)
            local_min = float(np.min(smooth[lo:hi]))
            if smooth[i] - local_min >= min_prominence_db and i - last_peak >= min_peak_gap_frames:
                peaks[i] = 1.0
                last_peak = i
    usable_s = usable_frames // per
    if usable_s == 0:
        return out
    sec_peaks = peaks[: usable_s * per].reshape(usable_s, per).sum(axis=1)
    sec_speech = mask[: usable_s * per].reshape(usable_s, per).mean(axis=1).astype(np.float64)
    half = window_s // 2
    for s in range(usable_s):
        a, b = max(0, s - half), min(usable_s, s + half + 1)
        speech_time = float(sec_speech[a:b].sum())
        if speech_time >= 0.35 and sec_speech[s] >= 0.1:
            out[s] = min(12.0, float(sec_peaks[a:b].sum()) / speech_time)
    return out


def intra_speech_pause_ratio(
    speech_mask: np.ndarray,
    seconds: int,
    *,
    min_pause_ms: int = 200,
    max_pause_ms: int = 1500,
) -> np.ndarray:
    """Доля внутриречевых микропауз (200–1500 мс между речевыми отрезками) по секундам; NaN в долгой тишине."""
    per = 1000 // FRAME_MS
    out = np.full(seconds, np.nan, dtype=np.float32)
    usable_frames = min(len(speech_mask), seconds * per)
    if usable_frames == 0:
        return out
    mask = speech_mask[:usable_frames].astype(bool)
    min_f = max(1, min_pause_ms // FRAME_MS)
    max_f = max(min_f, max_pause_ms // FRAME_MS)
    micro_pause = np.zeros(usable_frames, dtype=bool)
    spans = runs(mask)
    for (_, prev_end), (next_start, _) in itertools.pairwise(spans):
        gap = next_start - prev_end
        if min_f <= gap <= max_f:
            micro_pause[prev_end:next_start] = True
    usable_s = usable_frames // per
    if usable_s == 0:
        return out
    active = (mask | micro_pause)[: usable_s * per].reshape(usable_s, per).any(axis=1)
    ratio = micro_pause[: usable_s * per].reshape(usable_s, per).mean(axis=1).astype(np.float32)
    out[:usable_s] = np.where(active, ratio, np.nan)
    return out


def alpha_ratio_per_second(
    samples: np.ndarray,
    rate: int,
    frame_mask: np.ndarray,
    seconds: int,
    *,
    win_ms: int = 25,
) -> np.ndarray:
    """Alpha Ratio (eGeMAPS, Eyben et al., 2016): 10·log10(E[50–1000 Гц] / E[1000–5000 Гц]) по секундам речи.

    Отношение спектральных полос математически инвариантно к скалярному усилению микрофона (WebRTC AGC),
    в отличие от сырого RMS (Chowdhury, 2026). При голосовом напряжении высокочастотная энергия растёт,
    поэтому Alpha Ratio снижается.
    """
    hop = rate * FRAME_MS // 1000
    win = max(16, rate * win_ms // 1000)
    frames = len(frame_mask)
    if frames == 0 or len(samples) < win:
        return np.full(seconds, np.nan, dtype=np.float32)
    fft_size = 1 << (win - 1).bit_length()
    freqs = np.fft.rfftfreq(fft_size, d=1.0 / rate)
    lo_band = (freqs >= 50.0) & (freqs <= 1000.0)
    hi_band = (freqs > 1000.0) & (freqs <= 5000.0)
    if not lo_band.any() or not hi_band.any():
        return np.full(seconds, np.nan, dtype=np.float32)
    window = np.hanning(win).astype(np.float64)
    ratios = np.full(frames, np.nan, dtype=np.float32)
    indices = np.flatnonzero(frame_mask)
    for first in range(0, len(indices), 2000):
        batch = indices[first : first + 2000]
        starts = batch * hop
        valid = (starts >= 0) & (starts + win <= len(samples))
        batch, starts = batch[valid], starts[valid]
        if batch.size == 0:
            continue
        mat = np.stack([samples[s : s + win] for s in starts]).astype(np.float64)
        mat -= mat.mean(axis=1, keepdims=True)
        mat *= window
        power = np.abs(np.fft.rfft(mat, n=fft_size, axis=1)) ** 2
        e_lo = power[:, lo_band].sum(axis=1)
        e_hi = power[:, hi_band].sum(axis=1)
        ok = (e_lo > _EPS) & (e_hi > _EPS)
        with np.errstate(divide="ignore", invalid="ignore"):
            vals = np.where(ok, 10.0 * np.log10(np.maximum(e_lo, _EPS) / np.maximum(e_hi, _EPS)), np.nan)
        ratios[batch] = vals.astype(np.float32)
    return per_second(ratios, FRAME_MS, seconds, "median")
