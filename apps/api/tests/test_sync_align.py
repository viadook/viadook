"""Совмещение по звуку: синтетический «голос», известные сдвиги и дрейф, искажения как у кодека и шума."""

import numpy as np
import pytest

from app.services.sync_align import RATE, ReferenceAudio, align, gcc_phat


def speech_like(seconds: float, seed: int = 1) -> np.ndarray:
    """Шум с медленно меняющейся огибающей и «слогами»: похоже на речь по статистике, без периодичности."""
    rng = np.random.default_rng(seed)
    n = round(seconds * RATE)
    noise = rng.standard_normal(n).astype(np.float32)
    spectrum = np.fft.rfft(noise)
    freqs = np.fft.rfftfreq(n, 1 / RATE)
    spectrum[(freqs < 120) | (freqs > 3800)] = 0  # телефонная полоса
    voiced = np.fft.irfft(spectrum, n)
    envelope = np.abs(np.convolve(rng.standard_normal(n // 800 + 2), np.ones(3) / 3, "same"))
    envelope = np.interp(np.arange(n), np.linspace(0, n, len(envelope)), envelope) ** 1.5
    out = voiced * envelope
    return (out / np.max(np.abs(out)) * 0.5).astype(np.float32)


def as_server_copy(
    x: np.ndarray, delay_ms: float, drift_ppm: float = 0.0, noise: float = 0.003, seed: int = 7
) -> np.ndarray:
    """Звук, каким его запишет сервер: тот же сигнал позже на delay_ms, с дрейфом, шумом и 16-битным округлением."""
    rng = np.random.default_rng(seed)
    t = np.arange(len(x) + round(delay_ms * RATE / 1000))
    src = (t - delay_ms * RATE / 1000) / (1 + drift_ppm * 1e-6)
    y = np.interp(src, np.arange(len(x)), x, left=0.0, right=0.0)
    y = y + rng.standard_normal(len(y)) * noise
    return (np.round(np.clip(y, -1, 1) * 32767) / 32767).astype(np.float32)


def test_gcc_phat_finds_fractional_lag():
    x = speech_like(10)
    margin = RATE * 2
    lag_true = 1234.4  # отсчётов
    ref_len = len(x) + 2 * margin
    shifted = np.interp(np.arange(ref_len) - margin - lag_true, np.arange(len(x)), x, left=0.0, right=0.0)
    lag, psr = gcc_phat(shifted.astype(np.float32), x, margin)
    assert lag == pytest.approx(lag_true, abs=0.2)
    assert psr > 20


@pytest.mark.parametrize("raw_error_ms", [-900.0, 0.0, 250.0, 2400.0])
def test_align_recovers_start_with_coarse_error(raw_error_ms):
    local = speech_like(90)
    true_start, server_start = 100_000.0, 98_000.0
    server = ReferenceAudio(server_start, as_server_copy(local, true_start - server_start), "srv")
    result = align(local, true_start + raw_error_ms, [server])
    assert result is not None
    assert result.offset_ms == pytest.approx(-raw_error_ms, abs=1.0)
    assert result.windows_used >= 5
    assert abs(result.drift_ppm) < 30
    assert result.error_ms < 3.0
    assert not result.warnings


def test_align_measures_drift():
    local = speech_like(240, seed=3)
    server = ReferenceAudio(0.0, as_server_copy(local, 5_000.0, drift_ppm=150.0), "srv")
    result = align(local, 5_000.0, [server])
    assert result is not None
    assert result.drift_ppm == pytest.approx(150.0, abs=40.0)
    assert "drift_high" not in result.warnings  # порог 200


def test_align_flags_server_jump():
    """Сервер «потерял» 300 мс посреди записи: окна по разные стороны расходятся — это видно предупреждением."""
    local = speech_like(120, seed=5)
    first = as_server_copy(local[: 60 * RATE], 1_000.0)
    second = as_server_copy(local[60 * RATE :], 1_000.0 + 300.0)
    server = np.concatenate([first[: 60 * RATE + 1000], np.zeros(0, dtype=np.float32)])
    refs = [
        ReferenceAudio(0.0, first, "a"),
        ReferenceAudio(60_000.0, second, "b"),
    ]
    result = align(local, 1_000.0, refs)
    assert result is not None
    assert server is not None
    assert "inconsistent_windows" in result.warnings or abs(result.drift_ppm) > 200


def test_align_gives_up_on_silence_and_unrelated_audio():
    local = speech_like(60, seed=2)
    other = ReferenceAudio(0.0, speech_like(80, seed=99), "x")
    assert align(local, 0.0, [other]) is None  # другой сигнал: пик не выше фона
    assert align(np.zeros(RATE * 30, dtype=np.float32), 0.0, [other]) is None
    assert align(local, 0.0, []) is None


def test_align_uses_segment_that_covers_each_window():
    """Серверная запись разбита на два файла с разрывом (обрыв): окна сопоставляются с тем файлом, где они лежат."""
    local = speech_like(120, seed=11)
    start = 50_000.0
    whole = as_server_copy(local, 2_000.0)  # сервер: старт на 2 с раньше локального
    cut = 55 * RATE
    a = ReferenceAudio(start - 2_000.0, whole[:cut], "a")
    b = ReferenceAudio(start - 2_000.0 + cut * 1000 / RATE + 4_000.0, whole[cut + 4 * RATE :], "b")
    # Вторая часть сдвинута на 4 с вперёд (разрыв) относительно шкалы, но исходное время внутри неё известно верно
    b_correct = ReferenceAudio(start - 2_000.0 + (cut + 4 * RATE) * 1000 / RATE, whole[cut + 4 * RATE :], "b")
    result = align(local, start + 80.0, [a, b_correct])
    assert result is not None
    assert result.offset_ms == pytest.approx(-80.0, abs=1.5)
    assert b is not None
