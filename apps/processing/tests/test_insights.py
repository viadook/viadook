"""Отчёт анализа: сигналы звука, ход разговора, словарь, моменты, индекс затруднений по этапам (ANALYSIS_FORMAT.md §6)."""

import json
import subprocess
import wave
from pathlib import Path

import numpy as np
import pytest
from viadook_contracts.analysis_report import InsightReport, Transcript, TranscriptHit, TranscriptSegment

from viadook_processing import media_tools
from viadook_processing.experimental import audio, insights, lexicon
from viadook_processing.experimental.conversation import (
    ConversationConfig,
    build_turns,
    conversation_stats,
    interviewer_waits,
)
from viadook_processing.experimental.moments import (
    MomentConfig,
    RawSignal,
    backtrack_signals,
    build_moments,
    phrase_signals,
    stall_signals,
    z_run_signals,
)
from viadook_processing.experimental.runner import AnalysisError, JobSpec, error_detail, run_job
from viadook_processing.experimental.stats import bool_runs, moving_mean, robust_z

FFMPEG = media_tools.ffmpeg_path("ffmpeg") or "ffmpeg"
needs_ffmpeg = pytest.mark.skipif(media_tools.ffmpeg_path("ffmpeg") is None, reason="ffmpeg не установлен")
RATE = 16_000


# ---------- числовые помощники


def test_moving_mean_ignores_nan_and_needs_min_count():
    values = np.array([1, np.nan, 3, np.nan, np.nan, np.nan, 10], dtype=np.float32)
    smooth = moving_mean(values, 3, min_count=1)
    assert smooth[1] == pytest.approx(2.0)  # окно из [1, nan, 3]
    assert np.isnan(smooth[4])  # окно из одних NaN
    assert np.isnan(moving_mean(values, 3, min_count=2)[6])


def test_robust_z_uses_floor_for_flat_series():
    flat = np.zeros(100, dtype=np.float32)
    flat[50] = 1.0
    z = robust_z(flat, floor=0.5)
    assert z[50] == pytest.approx(2.0)  # σ = пол, а не 0
    assert np.isnan(robust_z(flat[:10], floor=0.5)[0])  # слишком мало значений — нормы нет


def test_bool_runs_merge_and_min_length():
    mask = np.array([0, 1, 1, 0, 1, 0, 0, 0, 1], dtype=bool)
    assert bool_runs(mask) == [(1, 3), (4, 5), (8, 9)]
    assert bool_runs(mask, merge_gap=1) == [(1, 5), (8, 9)]
    assert bool_runs(mask, merge_gap=1, min_length=3) == [(1, 5)]


# ---------- звук


def _harmonic(seconds: float, f0: float, amplitude: float = 0.3) -> np.ndarray:
    t = np.arange(int(seconds * RATE)) / RATE
    signal = np.zeros(len(t))
    for k in range(1, 8):
        signal += np.sin(2 * np.pi * f0 * k * t) / k
    return (amplitude * signal / 2).astype(np.float32)


def test_energy_vad_finds_speech_bursts_over_noise():
    rng = np.random.default_rng(0)
    samples = rng.normal(0, 0.002, 6 * RATE).astype(np.float32)
    samples[1 * RATE : 2 * RATE] += _harmonic(1.0, 130)
    samples[4 * RATE : int(5.5 * RATE)] += _harmonic(1.5, 130)
    mask = audio.energy_vad(audio.frame_rms_db(samples, RATE))
    spans = [(a * 0.02, b * 0.02) for a, b in audio.runs(mask)]
    assert len(spans) == 2
    assert spans[0][0] == pytest.approx(1.0, abs=0.1) and spans[0][1] == pytest.approx(2.0, abs=0.1)
    assert spans[1][0] == pytest.approx(4.0, abs=0.1)


@pytest.mark.parametrize("f0", [100, 130, 210, 300])
def test_f0_track_recovers_pitch_without_octave_errors(f0):
    samples = _harmonic(1.0, f0)
    mask = np.ones(len(samples) // 320 - 3, dtype=bool)
    track = audio.f0_track(samples, RATE, mask)
    voiced = track[np.isfinite(track)]
    assert len(voiced) > 0.8 * len(mask)
    assert np.median(voiced) == pytest.approx(f0, rel=0.03)


def test_f0_is_nan_on_noise_and_outside_mask():
    rng = np.random.default_rng(1)
    noise = rng.normal(0, 0.1, RATE).astype(np.float32)
    mask = np.ones(len(noise) // 320 - 3, dtype=bool)
    assert np.isnan(audio.f0_track(noise, RATE, mask)).mean() > 0.8
    assert np.isnan(audio.f0_track(_harmonic(1.0, 130), RATE, np.zeros(40, dtype=bool))).all()


def test_suppress_leak_drops_quiet_echo_but_keeps_real_overlap():
    frames = 400
    own = np.zeros(frames, dtype=bool)
    other = np.zeros(frames, dtype=bool)
    level = np.full(frames, -90.0, dtype=np.float32)
    own[0:100] = True  # собственная речь, громкая
    level[0:100] = -20
    other[150:250] = True
    own[150:200] = True  # эхо чужой речи в моём микрофоне, тихое
    level[150:200] = -50
    own[220:250] = True  # настоящее перебивание, громкое
    level[220:250] = -22
    cleaned = audio.suppress_leak(own, other, level)
    assert not cleaned[150:200].any()
    assert cleaned[220:250].all() and cleaned[0:100].all()


# ---------- ход разговора


def _mask(spans_ms: list[tuple[int, int]], total_ms: int) -> np.ndarray:
    mask = np.zeros(total_ms // 20, dtype=bool)
    for a, b in spans_ms:
        mask[a // 20 : b // 20] = True
    return mask


def test_turns_latency_and_interruptions():
    total = 60_000
    interviewer = _mask([(1000, 5000), (20_000, 24_000), (40_000, 44_000)], total)
    respondent = _mask([(6500, 12_000), (32_000, 36_000), (42_500, 47_000)], total)
    valid = np.ones(total // 20, dtype=bool)
    config = ConversationConfig()
    turns = build_turns(respondent, interviewer, valid, config)
    latencies = sorted(e.latency_ms for e in turns.exchanges)
    assert latencies == [1500, 8000]  # третий ответ начат поверх вопроса — это перебивание, а не ответ
    assert len(turns.respondent_interrupts) == 1
    stats = conversation_stats(respondent, interviewer, valid, turns, 0, total, config)
    assert stats.respondent_share == pytest.approx(14_000 / 26_000, abs=0.01)
    assert stats.slow_answers == 1 and stats.answer_count == 2
    assert (
        stats.answer_latency_median_ms == 4750 and stats.answer_latency_p90_ms == 7350
    )  # не максимум при двух ответах
    assert stats.respondent_interruptions == 1 and stats.interviewer_interruptions == 0
    assert stats.silence_ms == 35_500


def test_answer_after_pause_is_not_counted_as_late():
    total = 40_000
    interviewer = _mask([(1000, 4000)], total)
    respondent = _mask([(25_000, 30_000)], total)
    valid = np.ones(total // 20, dtype=bool)
    valid[10_000 // 20 : 20_000 // 20] = False  # пауза интервью между вопросом и ответом
    turns = build_turns(respondent, interviewer, valid, ConversationConfig())
    assert turns.exchanges == []


def test_interviewer_interrupting_respondent_is_counted():
    total = 30_000
    respondent = _mask([(2000, 12_000)], total)
    interviewer = _mask([(9000, 13_000)], total)
    turns = build_turns(respondent, interviewer, np.ones(total // 20, dtype=bool), ConversationConfig())
    assert len(turns.interviewer_interrupts) == 1


# ---------- словарь


def test_lexicon_finds_trouble_and_positive_phrases_and_handles_negation():
    kinds = {
        h.phrase: h.kind for h in lexicon.find_hits("Я не понимаю, куда нажать. Это неудобно, но потом стало удобно")
    }
    assert kinds["не понимаю"] == "confusion"
    assert kinds["куда нажать"] == "confusion"
    assert kinds["неудобно"] == "frustration"
    assert kinds["удобно"] == "positive"
    assert lexicon.find_hits("Это совсем не сложно и не долго") == []
    assert lexicon.find_hits("Не удобно") == []  # «не удобно» — не похвала
    assert any(h.kind == "confusion" for h in lexicon.find_hits("I don't understand where to click"))


def test_filler_count_includes_repeats():
    assert lexicon.count_fillers("Ну это, как бы, э-э я я не знаю") >= 3


# ---------- моменты


def test_stall_needs_idle_screen_and_minimum_length():
    quiet = np.zeros(60, dtype=bool)
    quiet[10:30] = True
    idle = np.ones(60, dtype=bool)
    idle[10:20] = False  # экран менялся первые 10 секунд молчания
    signals = stall_signals(quiet, idle, MomentConfig())
    assert [(s.start_ms, s.end_ms) for s in signals] == [(20_000, 30_000)]
    assert signals[0].params["screen_idle"] == 1
    assert stall_signals(quiet, None, MomentConfig())[0].params["seconds"] == 20


def test_backtrack_requires_series_of_returns():
    config = MomentConfig()
    assert backtrack_signals([10_000, 100_000], config) == []
    signals = backtrack_signals([10_000, 25_000, 100_000], config)
    assert len(signals) == 1 and signals[0].params["count"] == 2


def test_independent_signals_raise_moment_score_and_chains_are_cut():
    config = MomentConfig()
    one = [RawSignal("trouble_phrase", 10_000, 13_000, 0.65, {"phrase": "не понимаю"})]
    two = [*one, RawSignal("stall", 12_000, 24_000, 0.8, {"seconds": 12.0})]
    single = build_moments(one, [], [], lambda t: None, config)[0]
    both = build_moments(two, [], [], lambda t: None, config)[0]
    assert both.score > single.score
    assert set(both.modalities) == {"behavior", "speech"}
    chain = [RawSignal("trouble_phrase", i * 7000, i * 7000 + 3000, 0.65, {}) for i in range(14)]
    assert len(build_moments(chain, [], [], lambda t: None, config)) >= 2  # 94 с одной цепочкой не бывает


def test_moments_starting_at_the_same_second_get_distinct_ids():
    # Короткий признак открывает момент, длинный простой с той же секунды в него не влезает (> 60 с) и открывает второй.
    config = MomentConfig()
    signals = [
        RawSignal("voice_tension", 100_000, 104_000, 0.9, {}),
        RawSignal("stall", 100_000, 190_000, 0.9, {"seconds": 90.0}),
    ]
    moments = build_moments(signals, [], [], lambda t: None, config)
    assert len(moments) == 2
    assert len({m.id for m in moments}) == 2


def test_positive_only_cluster_is_positive_and_context_is_attached():
    config = MomentConfig()
    segments = [
        TranscriptSegment(
            track_id="m", speaker="interviewer", offset_ms=1000, end_offset_ms=4000, text="Как вам?", confidence=0.9
        ),
        TranscriptSegment(
            track_id="r",
            speaker="respondent",
            offset_ms=6000,
            end_offset_ms=8000,
            text="Очень удобно",
            confidence=0.9,
            hits=[TranscriptHit(kind="positive", phrase="удобно", offset_ms=7000)],
        ),
    ]
    moment = build_moments(phrase_signals(segments), segments, [("mk", 7500)], lambda t: "s1", config)[0]
    assert moment.polarity == "positive" and moment.stage_id == "s1"
    assert moment.respondent_quote == "Очень удобно" and moment.interviewer_question == "Как вам?"
    assert moment.mark_ids == ["mk"]


def test_silence_after_a_finished_answer_before_the_interviewer_speaks_is_a_wait_not_a_stall():
    total = 120
    res = np.zeros(total, dtype=np.float32)
    inter = np.zeros(total, dtype=np.float32)
    res[0:10] = 1  # ответ закончен на 10-й секунде
    inter[40:45] = 1  # ведущий заговорил первым
    inter[50:52] = 1  # вопрос
    res[100:105] = 1  # респондент замолчал посреди мысли и продолжил сам
    res[60:70] = 1
    quiet = (res < 0.3) & (inter < 0.3)
    waiting = interviewer_waits(quiet, res, inter, 0.3)
    assert waiting[10:40].all()  # после ответа заговорил ведущий: его пауза
    assert not waiting[52:60].any()  # после вопроса ведущего и ответ потом от респондента
    assert not waiting[70:100].any()  # респондент говорил до и после: он сам думал
    signals = stall_signals(quiet, None, MomentConfig(), waiting)
    first = next(s for s in signals if s.start_ms == 10_000)
    later = next(s for s in signals if s.start_ms == 70_000)
    assert first.params.get("after_answer") == 1 and "after_answer" not in later.params
    assert first.strength == pytest.approx(later.strength * MomentConfig().stall_after_answer_factor, rel=0.4)


def test_praise_next_to_a_difficulty_is_a_separate_moment_and_does_not_raise_its_score():
    config = MomentConfig()
    stall = RawSignal("stall", 100_000, 112_000, 0.8, {"seconds": 12.0})
    praise = RawSignal("positive_phrase", 111_000, 114_000, 0.5, {"phrase": "удобно"})
    alone = build_moments([stall], [], [], lambda t: None, config)
    both = build_moments([stall, praise], [], [], lambda t: None, config)
    assert [m.polarity for m in both] == ["difficulty", "positive"]
    assert both[0].score == alone[0].score and both[0].modalities == ["behavior"]


def test_moment_does_not_cross_a_stage_boundary():
    config = MomentConfig()
    stage_at = lambda t: "a" if t < 96_000 else "b"  # noqa: E731
    signals = [
        RawSignal("trouble_phrase", 90_000, 93_000, 0.65, {}),
        RawSignal("trouble_phrase", 99_000, 102_000, 0.65, {}),  # ближе 8 с, но уже другой этап
    ]
    moments = build_moments(signals, [], [], stage_at, config)
    assert [(m.stage_id, m.offset_ms) for m in moments] == [("a", 90_000), ("b", 99_000)]


def test_quote_and_question_come_from_the_moment_not_from_its_neighbours():
    segments = [
        TranscriptSegment(
            track_id="r",
            speaker="respondent",
            offset_ms=80_000,
            end_offset_ms=88_100,
            text="Всё было понятно.",
            confidence=0.9,
        ),
        TranscriptSegment(
            track_id="r",
            speaker="respondent",
            offset_ms=109_000,
            end_offset_ms=113_000,
            text="Не понимаю, где выбрать дату",
            confidence=0.9,
            hits=[TranscriptHit(kind="confusion", phrase="не понимаю", offset_ms=110_000)],
        ),
        TranscriptSegment(
            track_id="m",
            speaker="interviewer",
            offset_ms=140_000,
            end_offset_ms=142_000,
            text="Не торопитесь.",
            confidence=0.9,
        ),
    ]
    signals = [*phrase_signals(segments), RawSignal("stall", 113_000, 145_000, 0.9, {"seconds": 32.0})]
    (moment,) = build_moments(signals, segments, [], lambda t: None, MomentConfig())
    assert moment.respondent_quote == "Не понимаю, где выбрать дату"
    assert moment.interviewer_question == "Не торопитесь."  # до момента ведущий не говорил: берём его реплику внутри


def test_error_detail_hides_server_paths():
    windows = RuntimeError(r"Unable to open file at D:\Magistr\Работа в команде\infra\data\models\face_landmarker.task")
    assert error_detail(windows) == "RuntimeError: Unable to open file at face_landmarker.task"
    assert error_detail(ValueError("нет файла /srv/data/recordings/x/track.webm")) == "ValueError: нет файла track.webm"
    assert error_detail(ValueError("a/b — не путь")) == "ValueError: a/b — не путь"


def test_z_run_signals_report_extra_means():
    z = np.zeros(30, dtype=np.float32)
    z[10:18] = 3.0
    extra = {"brow": np.full(30, 0.4, dtype=np.float32)}
    (signal,) = z_run_signals("brow_tension", z, 2.0, 4, extra=extra)
    assert signal.params["seconds"] == 8 and signal.params["brow"] == 0.4


# ---------- сборка отчёта


SECONDS = 300
FRAMES = SECONDS * 50


def _scenario(*, screen: bool = True, face: bool = True, pauses=None, seconds: int = SECONDS):
    """Три этапа по 100 с. В среднем трудно: долгая заминка с неподвижным экраном, фразы затруднения, высокий тон."""
    rng = np.random.default_rng(7)
    interviewer, respondent = [], []
    for start in range(0, seconds, 20):
        hard = 100 <= start < 200
        if start in (120, 140):
            continue  # посреди трудного этапа ведущий молчит, респондент застрял
        question_end = start + 4
        interviewer.append((start * 1000, question_end * 1000))
        answer_start = question_end + (8 if hard else 1.5)
        length = 6 if hard else 10
        respondent.append((int(answer_start * 1000), int((answer_start + length) * 1000)))
    res_mask = _mask(respondent, seconds * 1000)
    int_mask = _mask(interviewer, seconds * 1000)
    f0 = (12 + rng.normal(0, 0.3, seconds)).astype(np.float32)
    f0[100:200] += 3.0
    rms = (-24 + rng.normal(0, 0.7, seconds)).astype(np.float32)
    rms[100:200] += 4.0
    activity = np.abs(rng.normal(0.05, 0.01, seconds)).astype(np.float32)
    activity[130:170] = 0.0  # экран стоит во время заминки
    brow = np.clip(0.2 + rng.normal(0, 0.02, seconds), 0, 1).astype(np.float32)
    brow[110:190] = 0.5
    face_result = None
    if face:
        from viadook_processing.experimental.face import FaceResult

        zeros = np.zeros(seconds, dtype=np.float32)
        face_result = FaceResult(
            presence=np.ones(seconds, dtype=np.float32),
            size_ratio=np.full(seconds, 0.3, dtype=np.float32),
            yaw=zeros,
            pitch=zeros,
            roll=zeros,
            head_motion=np.abs(rng.normal(10, 2, seconds)).astype(np.float32),
            gaze_off=np.abs(rng.normal(0.05, 0.03, seconds)).astype(np.float32),
            blend={
                "browDownLeft": brow,
                "browDownRight": brow,
                "mouthSmileLeft": np.full(seconds, 0.05, dtype=np.float32),
                "mouthSmileRight": np.full(seconds, 0.05, dtype=np.float32),
            },
        )
    transcript = [
        TranscriptSegment(
            track_id="m",
            speaker="respondent",
            offset_ms=112_000,
            end_offset_ms=116_000,
            text="не понимаю где здесь выбрать дату куда нажать",
            confidence=0.8,
            hits=[
                TranscriptHit(kind="confusion", phrase="не понимаю", offset_ms=112_500),
                TranscriptHit(kind="confusion", phrase="куда нажать", offset_ms=115_000),
            ],
        ),
        TranscriptSegment(
            track_id="m",
            speaker="interviewer",
            offset_ms=100_000,
            end_offset_ms=104_000,
            text="Оформите заказ",
            confidence=0.9,
        ),
    ]
    return insights.Inputs(
        interview_id="iv-1",
        duration_ms=seconds * 1000,
        language="ru",
        stages=[
            insights.StageSpan("a", ["Знакомство"], 0, 100_000),
            insights.StageSpan("b", ["Оформление заказа"], 100_000, 200_000),
            insights.StageSpan("c", ["Вопросы"], 200_000, seconds * 1000),
        ],
        pauses=pauses or [],
        marks=[("mk", 135_000)],
        respondent_mask=res_mask,
        interviewer_mask=int_mask,
        res_f0_st=f0,
        res_rms_db=rms,
        screen_activity=activity if screen else None,
        screen_revisits_ms=[150_000, 160_000, 175_000] if screen else [],
        screen_bursts_ms=[],
        face=face_result,
        transcript=transcript,
        transcript_used=True,
    )


def test_report_ranks_the_hard_stage_first_and_finds_its_moments():
    report = insights.build_report(_scenario())
    by_id = {s.stage_id: s for s in report.stages}
    assert by_id["b"].index is not None and by_id["b"].level == "high"
    assert by_id["a"].level == "usual" and by_id["c"].level == "usual"
    assert by_id["b"].index > 3 * max(by_id["a"].index or 0, by_id["c"].index or 0, 1)
    top = next(m for m in report.moments if m.id == report.top_moment_ids[0])
    assert top.stage_id == "b" and top.level in {"notable", "strong"}
    assert {s.kind for m in report.moments for s in m.signals} >= {"stall", "trouble_phrase", "slow_answer"}
    assert all(m.stage_id == "b" for m in report.moments if m.level == "strong")
    assert by_id["b"].conversation.slow_answers == 3
    assert any("mk" in m.mark_ids for m in report.moments)
    components = {c.key: c for c in by_id["b"].components}
    hesitation = components["hesitation"].score
    assert hesitation is not None and hesitation > 20
    assert (components["hesitation"].details["longest_stall_s"] or 0) >= 30
    assert components["voice"].details["f0_delta_st"] == pytest.approx(3, abs=0.5)
    # ряд для графика: на шкале стоит пик внутри трудного этапа
    peak = int(np.nanargmax(np.array(report.series.difficulty, dtype=float)))
    assert 100 <= peak < 200


def test_report_roundtrips_through_json_and_series_have_one_value_per_second():
    report = insights.build_report(_scenario())
    again = InsightReport.model_validate_json(report.model_dump_json())
    assert again == report
    assert len(report.series.difficulty) == SECONDS
    assert all(len(v) == SECONDS for v in report.series.components.values())
    json.dumps(report.model_dump())  # без NaN: иначе JSON невалиден


def test_missing_modalities_drop_out_instead_of_counting_as_zero():
    report = insights.build_report(_scenario(screen=False, face=False))
    stage = next(s for s in report.stages if s.stage_id == "b")
    scores = {c.key: c.score for c in stage.components}
    assert scores["screen"] is None and scores["face"] is None
    assert scores["hesitation"] is not None and stage.index is not None and stage.level in {"raised", "high"}
    assert stage.confidence < next(s for s in insights.build_report(_scenario()).stages if s.stage_id == "b").confidence


def test_short_interview_does_not_pretend_to_know_the_norm():
    report = insights.build_report(_scenario(seconds=40))
    assert all(s.index is None and s.insufficient_data for s in report.stages[:1])
    assert report.moments == [] and report.top_moment_ids == []


def test_paused_time_is_excluded_everywhere():
    pauses = [(120_000, 140_000)]
    report = insights.build_report(_scenario(pauses=pauses))
    assert all(v is None for v in report.series.difficulty[120:140])
    assert all(v is None for v in report.series.respondent_speech[120:140])
    stage = next(s for s in report.stages if s.stage_id == "b")
    assert stage.conversation.observed_ms == 80_000
    assert not any(120_000 <= s.offset_ms < 140_000 for m in report.moments for s in m.signals if s.kind == "stall")


# ---------- запуск на файлах


def _write_wav(path: Path, samples: np.ndarray) -> None:
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(RATE)
        handle.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())


def _encode(source: Path, target: Path) -> None:
    subprocess.run(  # noqa: S603
        [FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", str(source), "-c:a", "libopus", str(target)],
        check=True,
    )


@needs_ffmpeg
def test_run_job_on_real_files_writes_report_and_signals(tmp_path):
    rng = np.random.default_rng(3)
    total = 80
    interviewer = rng.normal(0, 0.001, total * RATE).astype(np.float32)
    respondent = rng.normal(0, 0.001, total * RATE).astype(np.float32)
    for start in range(2, total - 10, 15):
        interviewer[start * RATE : (start + 3) * RATE] += _harmonic(3, 110)
        respondent[(start + 5) * RATE : (start + 10) * RATE] += _harmonic(5, 180)
    paths = {}
    for name, data in (("int", interviewer), ("res", respondent)):
        wav = tmp_path / f"{name}.wav"
        _write_wav(wav, data)
        paths[name] = tmp_path / f"{name}.webm"
        _encode(wav, paths[name])
    manifest = {
        "interview": {"id": "iv-9", "duration_ms": total * 1000},
        "tracks": [
            {
                "id": "res",
                "role": "respondent",
                "source": "microphone",
                "primary": True,
                "offset_ms": 0,
                "duration_ms": total * 1000,
            },
            {
                "id": "int",
                "role": "interviewer",
                "source": "microphone",
                "primary": True,
                "offset_ms": 0,
                "duration_ms": total * 1000,
            },
        ],
        "stage_timeline": [{"stage_id": "s", "path": ["Весь"], "offset_ms": 0, "end_offset_ms": total * 1000}],
        "pauses": [],
        "marks": [],
    }
    events: list[dict] = []
    spec = JobSpec(
        manifest=manifest,
        paths={"res": str(paths["res"]), "int": str(paths["int"])},
        out_dir=str(tmp_path / "out"),
        models_dir=str(tmp_path / "no-models"),
        vad="energy",
        transcribe_enabled=False,
        face_enabled=False,
    )
    report = run_job(spec, events.append)
    states = {m.key: (m.state, m.reason) for m in report.modules}
    assert states["audio"][0] == "used" and states["screen"] == ("skipped", "no_track")
    assert states["face"] == ("skipped", "disabled") and states["transcript"] == ("skipped", "disabled")
    overall = report.overall
    assert overall.respondent_turns == overall.interviewer_turns == 5
    assert overall.answer_latency_median_ms == pytest.approx(2000, abs=400)
    assert (tmp_path / "out" / "report.json").is_file() and (tmp_path / "out" / "signals-voice.jsonl").is_file()
    assert not (tmp_path / "out" / "transcript.json").exists()
    first = json.loads((tmp_path / "out" / "signals-voice.jsonl").read_text(encoding="utf-8").splitlines()[7])
    assert first["modality"] == "voice" and "speech.active" in first["signals"]
    assert events[-1]["fraction"] == 1.0
    fractions = [e["fraction"] for e in events if e["event"] == "progress"]
    assert fractions == sorted(fractions)  # прогресс не идёт назад


@needs_ffmpeg
def test_run_job_without_usable_tracks_fails_with_code(tmp_path):
    manifest = {
        "interview": {"id": "iv-0", "duration_ms": 10_000},
        "tracks": [],
        "stage_timeline": [],
        "pauses": [],
        "marks": [],
    }
    spec = JobSpec(manifest=manifest, paths={}, out_dir=str(tmp_path / "out"), models_dir=str(tmp_path))
    with pytest.raises(AnalysisError) as error:
        run_job(spec, lambda _event: None)
    assert error.value.code == "no_usable_tracks"


def test_transcript_schema_accepts_minimal_document():
    from viadook_contracts.analysis_signals import ModelRef

    document = Transcript(
        interview_id="iv",
        language="ru",
        model=ModelRef(
            name="w", version="1", modality="speech", task="t", license="MIT", trained_on=None, calibrated=False
        ),
        segments=[],
    )
    assert Transcript.model_validate_json(document.model_dump_json()) == document


def test_report_schema_files_are_up_to_date():
    from viadook_contracts import analysis_report as report_module

    expected = {
        report_module.REPORT_SCHEMA_PATH: report_module._schema(
            InsightReport, "viadook analysis report (analysis/report.json)"
        ),
        report_module.TRANSCRIPT_SCHEMA_PATH: report_module._schema(
            Transcript, "viadook analysis transcript (analysis/transcript.json)"
        ),
    }
    for path, schema in expected.items():
        assert path.read_text(encoding="utf-8") == json.dumps(schema, ensure_ascii=False, indent=2) + "\n"


def test_alpha_ratio_is_invariant_to_gain_scaling():
    """Alpha Ratio (eGeMAPS) не зависит от скалярного усиления WebRTC AGC."""
    t = np.arange(2 * RATE) / RATE
    sig = (0.3 * np.sin(2 * np.pi * 250 * t) + 0.1 * np.sin(2 * np.pi * 2400 * t)).astype(np.float32)
    mask = np.ones(len(sig) // 320, dtype=bool)
    a1 = audio.alpha_ratio_per_second(sig, RATE, mask, 2)
    a2 = audio.alpha_ratio_per_second(sig * 0.25, RATE, mask, 2)
    assert np.isfinite(a1).all()
    assert np.allclose(a1, a2, atol=1e-3)


def test_energy_vad_short_gap_preserves_200ms_micropauses():
    """Тонкая маска фонации (close_gap_ms=80) сохраняет микропаузу 220 мс, которую стандартный VAD склеивает."""
    rng = np.random.default_rng(42)
    samples = rng.normal(0, 0.001, 4 * RATE).astype(np.float32)
    samples[int(0.5 * RATE) : int(1.5 * RATE)] += _harmonic(1.0, 150)
    samples[int(1.72 * RATE) : int(2.72 * RATE)] += _harmonic(1.0, 150)
    rms = audio.frame_rms_db(samples, RATE)
    standard = audio.energy_vad(rms)
    fine = audio.energy_vad(rms, close_gap_ms=80)
    assert len(audio.runs(standard)) == 1
    assert len(audio.runs(fine)) == 2
    pauses = audio.intra_speech_pause_ratio(fine, 4)
    assert float(np.nanmax(pauses)) > 0.0


def test_smile_near_difficulty_is_vetoed_as_not_positive():
    """Улыбка в окне ±8 с от затруднения (Hoque & Picard, 2011) не создаёт ложно-позитивный момент."""
    config = MomentConfig()
    stall = RawSignal("stall", 100_000, 112_000, 0.8, {"seconds": 12.0})
    nervous_smile = RawSignal("smile", 114_000, 117_000, 0.9, {"smile": 0.6})
    distant_smile = RawSignal("smile", 200_000, 204_000, 0.9, {"smile": 0.6})
    moments = build_moments([stall, nervous_smile, distant_smile], [], [], lambda t: None, config)
    assert [(m.polarity, m.offset_ms) for m in moments] == [("difficulty", 100_000), ("positive", 200_000)]


def test_mouth_tension_is_masked_during_speech_and_lexical_diversity_computed():
    inp = _scenario()
    assert inp.face is not None
    inp.face.blend["mouthPressLeft"] = np.full(SECONDS, 0.5, dtype=np.float32)
    inp.face.blend["mouthPressRight"] = np.full(SECONDS, 0.5, dtype=np.float32)
    inp.transcript.append(
        TranscriptSegment(
            track_id="m",
            speaker="respondent",
            offset_ms=120_000,
            end_offset_ms=125_000,
            text="кнопка не работает и я снова нажимаю назад чтобы найти нужную форму заказа",
            confidence=0.9,
        )
    )
    report = insights.build_report(inp)
    mt = report.series.tracks["face_mouth_tension"]
    sp = report.series.tracks["speech_respondent"]
    # Там, где респондент говорит (>=0.3), напряжение губ должно быть замаскировано (None)
    for sec in range(SECONDS):
        sp_val = sp[sec]
        if sp_val is not None and sp_val >= 0.3:
            assert mt[sec] is None
    stage_b = next(s for s in report.stages if s.stage_id == "b")
    words_comp = next(c for c in stage_b.components if c.key == "words")
    rttr = words_comp.details["lexical_diversity_rttr"]
    assert rttr is not None and rttr > 2.0
