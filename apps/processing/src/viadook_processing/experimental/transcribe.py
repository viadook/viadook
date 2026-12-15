"""Расшифровка речи дорожки: faster-whisper (MIT) с встроенным Silero VAD (MIT), слова со временем.

Звук подаётся готовым массивом (ffmpeg → float32, 16 кГц), поэтому PyAV не нужен. Модель ищется в каталоге моделей
анализа (`scripts/download_analysis_models.py`); без неё расшифровка пропускается, остальной анализ работает.
"""

import itertools
import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from viadook_contracts.analysis_report import Speaker, TranscriptHit, TranscriptSegment

from viadook_processing.experimental import lexicon
from viadook_processing.experimental.optional import import_faster_whisper

RATE = 16_000


@dataclass(frozen=True)
class TranscribeConfig:
    language: str | None = "ru"  # None — определить автоматически
    beam_size: int = 5
    cpu_threads: int = 4
    compute_type: str = "int8"
    min_logprob: float = -1.2  # реплики с меньшей средней уверенностью отбрасываются как галлюцинации
    max_compression: float = 2.4
    max_no_speech: float = 0.6
    split_gap_s: float = 1.0  # пауза между словами, по которой реплика режется на две
    # подсказка сохранять естественные хезитации и междометия, которые Whisper иначе часто вычищает
    initial_prompt: str | None = (
        "Разговорная речь с паузами и междометиями: эээ, ммм, ам, ну, типа, как бы, вот, короче."
    )


def load_model(model_dir: Path, config: TranscribeConfig) -> Any | None:
    faster_whisper = import_faster_whisper()
    if faster_whisper is None or not (model_dir / "model.bin").is_file():
        return None
    return faster_whisper.WhisperModel(
        str(model_dir), device="cpu", compute_type=config.compute_type, cpu_threads=config.cpu_threads
    )


def speech_timestamps(audio: np.ndarray) -> list[tuple[int, int]] | None:
    """Речь по Silero VAD в отсчётах; None, если библиотеки нет."""
    if import_faster_whisper() is None:
        return None
    from faster_whisper.vad import VadOptions, get_speech_timestamps  # pyright: ignore[reportMissingImports]

    options = VadOptions(threshold=0.5, min_speech_duration_ms=200, min_silence_duration_ms=300, speech_pad_ms=100)
    return [(int(c["start"]), int(c["end"])) for c in get_speech_timestamps(audio, options, RATE)]


def transcribe_track(
    model: Any,
    audio: np.ndarray,
    *,
    track_id: str,
    speaker: Speaker,
    offset_ms: int,
    config: TranscribeConfig,
    progress: Callable[[float], None] | None = None,
) -> list[TranscriptSegment]:
    segments, _info = model.transcribe(
        audio,
        language=config.language,
        beam_size=config.beam_size,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
        word_timestamps=True,
        condition_on_previous_text=False,
        initial_prompt=config.initial_prompt if config.language == "ru" else None,
    )
    total = max(1.0, len(audio) / RATE)
    result: list[TranscriptSegment] = []
    previous = ""
    for seg in segments:
        if progress is not None:
            progress(min(1.0, seg.end / total))
        text = seg.text.strip()
        if (
            not text
            or seg.avg_logprob < config.min_logprob
            or seg.compression_ratio > config.max_compression
            or (seg.no_speech_prob > config.max_no_speech and seg.avg_logprob < -0.8)
            or text == previous  # зацикливание модели
        ):
            continue
        previous = text
        words = [w for w in (seg.words or []) if w.word.strip()]
        confidence = float(min(1.0, max(0.0, math.exp(seg.avg_logprob))))
        for piece in _split_at_gaps(words, config.split_gap_s) if words else [None]:
            piece_words = piece or []
            piece_text = "".join(w.word for w in piece_words).strip() if piece else text
            start_s = piece_words[0].start if piece_words else seg.start
            end_s = (
                piece_words[-1].start + min(piece_words[-1].end - piece_words[-1].start, 1.0)
                if piece_words
                else seg.end
            )
            first_ms = offset_ms + round(start_s * 1000)
            result.append(
                TranscriptSegment(
                    track_id=track_id,
                    speaker=speaker,
                    offset_ms=first_ms,
                    end_offset_ms=max(offset_ms + round(end_s * 1000), first_ms + 1),
                    text=piece_text,
                    confidence=confidence,
                    hits=_hits(piece_words, piece_text, offset_ms, start_s),
                    fillers=lexicon.count_fillers(piece_text),
                )
            )
    return result


def _split_at_gaps(words: list[Any], gap_s: float) -> list[list[Any]]:
    """Whisper склеивает слова через долгое молчание (VAD вырезает тишину); режем реплику по паузам между словами."""
    pieces: list[list[Any]] = [[words[0]]]
    for previous, word in itertools.pairwise(words):
        if word.start - previous.end >= gap_s:
            pieces.append([])
        pieces[-1].append(word)
    return pieces


def _hits(words: list[Any], text: str, offset_ms: int, segment_start: float) -> list[TranscriptHit]:
    """Попадания словаря с временем начала. Время берётся по словам; без пословных меток — по началу реплики."""
    if not words:
        return [
            TranscriptHit(kind=h.kind, phrase=h.phrase, offset_ms=offset_ms + round(segment_start * 1000))
            for h in lexicon.find_hits(text)
        ]
    joined = ""
    starts: list[tuple[int, float]] = []  # (позиция слова в строке, время начала)
    for w in words:
        starts.append((len(joined), float(w.start)))
        joined += lexicon.normalize(w.word.strip()) + " "
    hits: list[TranscriptHit] = []
    for hit in lexicon.find_hits(joined):
        when = next((t for pos, t in reversed(starts) if pos <= hit.start), segment_start)
        hits.append(TranscriptHit(kind=hit.kind, phrase=hit.phrase, offset_ms=offset_ms + round(when * 1000)))
    return hits


def keep_spoken(
    segments: list[TranscriptSegment], speech_mask: np.ndarray, frame_ms: int, min_share: float = 0.25
) -> list[TranscriptSegment]:
    """Оставляет реплики, время которых действительно попало на речь этого человека (по маске речи на общей шкале).

    Отсекает «призраков» Whisper (слова с неверным временем после вырезанной тишины) и чужой голос, который микрофон
    поймал из колонок: маска уже очищена от такой утечки.
    """
    kept: list[TranscriptSegment] = []
    for seg in segments:
        a, b = seg.offset_ms // frame_ms, max(seg.offset_ms // frame_ms + 1, seg.end_offset_ms // frame_ms)
        window = speech_mask[a:b]
        if window.size and float(window.mean()) >= min_share:
            kept.append(seg)
    return kept
