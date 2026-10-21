"""Работа с ffmpeg (пропускается, если программы нет) и серверные часы для оценки сдвига."""

import subprocess

import numpy as np
import pytest

from app.core.clock import to_ms, utcnow
from app.services import media_tools

FFMPEG = media_tools.ffmpeg_path("ffmpeg") or "ffmpeg"
needs_ffmpeg = pytest.mark.skipif(media_tools.ffmpeg_path("ffmpeg") is None, reason="ffmpeg не установлен")


async def test_clock_endpoint_is_public_and_precise(anon):
    client = anon()
    before = to_ms(utcnow())
    response = await client.get("/clock")
    after = to_ms(utcnow())
    assert response.status_code == 200
    assert before - 1 <= response.json()["server_time_ms"] <= after + 1


def _make_webm(path, seconds=3):
    subprocess.run(  # noqa: S603
        [
            FFMPEG,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:duration={seconds}",
            "-c:a",
            "libopus",
            str(path),
        ],
        check=True,
    )


@needs_ffmpeg
def test_decode_audio_returns_mono_float_samples(tmp_path):
    source = tmp_path / "tone.webm"
    _make_webm(source)
    samples = media_tools.decode_audio(FFMPEG, source)
    assert samples is not None and samples.dtype == np.float32
    assert abs(len(samples) / media_tools.AUDIO_RATE - 3.0) < 0.1
    assert 0.1 < float(np.abs(samples).max()) <= 1.0
    assert media_tools.decode_audio(FFMPEG, tmp_path / "missing.webm") is None


@needs_ffmpeg
def test_remux_keeps_content_and_gives_duration(tmp_path):
    source = tmp_path / "rec.webm"
    _make_webm(source)
    before = media_tools.decode_audio(FFMPEG, source)
    assert media_tools.remux_webm(FFMPEG, source) is True
    after = media_tools.decode_audio(FFMPEG, source)
    assert before is not None and after is not None and abs(len(before) - len(after)) < 1000
    duration = media_tools.probe_duration_ms(FFMPEG, source)
    assert duration is not None and abs(duration - 3000) < 100
    assert not list(tmp_path.glob("*.remux.webm"))


@needs_ffmpeg
def test_remux_of_garbage_fails_and_keeps_file(tmp_path):
    broken = tmp_path / "broken.webm"
    broken.write_bytes(b"not a media file" * 10)
    assert media_tools.remux_webm(FFMPEG, broken) is False
    assert broken.read_bytes() == b"not a media file" * 10
