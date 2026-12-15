"""Сборка отчёта: посекундные сигналы → индекс затруднений по этапам, моменты для просмотра, ход разговора.

Идея индекса (ADR 0020). Индекс не измеряет «эмоцию» и не сравнивает людей. Он отвечает на вопрос интервьюера: «где
этому респонденту было труднее, чем обычно для него же». Для этого:
1. из записей берутся наблюдаемые сигналы пяти групп (заминки, слова, голос, лицо и взгляд, экран);
2. каждый сигнал сглаживается (15 с) и переводится в отклонение от обычного уровня самого респондента в этом интервью
   (медиана и робастный разброс, MAD) — получается z; у каждого сигнала задан нижний предел разброса в его единицах;
3. z → балл 0…1 (0 при z ≤ 0,5, 1 при z ≥ 3), составляющая = среднее баллов её сигналов;
4. сводный уровень секунды = шумовое «ИЛИ» доступных составляющих, 1 − Π(1 − доверие·балл): независимые признаки
   складываются, а один сильный не тонет среди спокойных; индекс этапа = средний сводный уровень по этапу × 100.
Отсутствие данных не равно нулю: составляющая без данных выпадает из расчёта, а охват и доверие показываются рядом.
"""

import json
import math
import re
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from typing import Any

import numpy as np
from viadook_contracts.analysis_report import (
    ComponentKey,
    ComponentScore,
    ConversationStats,
    InsightReport,
    ModuleStatus,
    Series,
    StageInsight,
    StageLevel,
    TranscriptSegment,
)
from viadook_contracts.analysis_signals import ModelRef, Provenance

from viadook_processing.experimental.audio import FRAME_MS
from viadook_processing.experimental.conversation import (
    ConversationConfig,
    Turns,
    build_turns,
    conversation_stats,
    interviewer_waits,
)
from viadook_processing.experimental.face import FaceResult
from viadook_processing.experimental.moments import (
    MomentConfig,
    RawSignal,
    backtrack_signals,
    build_moments,
    phrase_signals,
    share_run_signals,
    slow_answer_signals,
    stall_signals,
    z_run_signals,
)
from viadook_processing.experimental.stats import bool_runs, clip01, moving_mean, nan_mean, robust_z

PIPELINE = "viadook-insights"
PIPELINE_VERSION = "1"
COMPONENTS: tuple[ComponentKey, ...] = ("hesitation", "words", "voice", "face", "screen")


@dataclass(frozen=True)
class InsightConfig:
    smooth_s: int = 15
    event_smooth_s: int = 5
    # доверие к составляющей как к признаку затруднения (экспертная оценка до пилота, ADR 0020)
    trust: tuple[tuple[str, float], ...] = (
        ("hesitation", 0.9),
        ("words", 0.85),
        ("screen", 0.5),
        ("voice", 0.35),  # у людей сдвиги голоса при нагрузке разные, микрофон и автоусиление добавляют шума
        ("face", 0.3),  # взгляд респондента и так на прототипе, брови двусмысленны; см. report/research (локально)
    )
    quiet_free_s: int = 3  # молчание короче — обычный ритм разговора, заминкой не считается
    quiet_ramp_s: int = 10  # и растёт до полной заминки на этой длине сверх свободной
    # нижние пределы разброса (σ) для каждого сигнала в его единицах
    floors: tuple[tuple[str, float], ...] = (
        ("stall", 0.2),  # доля «молчит и ничего не делает» в окне
        ("trouble", 2.0),  # фраз затруднения в минуту
        ("fillers", 4.0),  # слов-паразитов в минуту
        ("f0", 0.8),  # полутонов
        ("rms", 2.5),  # дБ
        ("alpha_effort", 2.0),  # дБ (инвертированный Alpha Ratio eGeMAPS, инвариантный к AGC)
        ("speech_slow", 1.0),  # слогов/с (инвертированный темп речи, Fan 2019 / Chowdhury 2026)
        ("pause_ratio", 0.10),  # доля внутриречевых микропауз 200–1500 мс (Khawaja 2014)
        ("brow", 0.06),
        ("head_motion", 5.0),  # градусов в секунду
        ("gaze_off", 0.15),
        ("revisits", 3.0),  # возвратов на виденный экран в минуту
        ("bursts", 6.0),  # резких смен экрана в минуту
    )
    score_from_z: float = 0.5
    score_to_z: float = 3.0
    min_valid_s: int = 60  # короче — «обычный уровень» построить не из чего
    min_stage_valid_s: int = 20
    min_component_coverage: float = 0.3
    full_confidence_s: int = 90
    # по симуляции без затруднений (scripts/simulate_index_null.py) ложно «повышенный» у ≈ 5 % этапов, «высокий» < 1 %;
    # предварительные, уточняются по разметке пилота (ANALYSIS_FORMAT.md §7.7)
    raised_index: float = 12.0
    high_index: float = 20.0
    idle_below: float = 0.003
    face_min_presence: float = 0.6
    quiet_speech_below: float = 0.3
    voice_min_speech: float = 0.5
    voice_max_interviewer: float = 0.2
    conversation: ConversationConfig = field(default_factory=ConversationConfig)
    moments: MomentConfig = field(default_factory=MomentConfig)


@dataclass
class StageSpan:
    stage_id: str
    path: list[str]
    start_ms: int
    end_ms: int


@dataclass
class Inputs:
    interview_id: str
    duration_ms: int
    language: str
    stages: list[StageSpan]
    pauses: list[tuple[int, int]]
    marks: list[tuple[str, int]]
    respondent_mask: np.ndarray | None = None  # кадры 20 мс на общей шкале
    interviewer_mask: np.ndarray | None = None
    res_f0_st: np.ndarray | None = None  # по секундам, полутоны от 100 Гц
    res_rms_db: np.ndarray | None = None
    res_speech_rate: np.ndarray | None = None
    res_pause_ratio: np.ndarray | None = None
    res_alpha_ratio: np.ndarray | None = None  # eGeMAPS Alpha Ratio (дБ), инвариантный к WebRTC AGC
    device_tracks: dict[str, np.ndarray] = field(default_factory=dict)
    screen_activity: np.ndarray | None = None
    screen_revisits_ms: list[int] = field(default_factory=list)
    screen_bursts_ms: list[int] = field(default_factory=list)
    face: FaceResult | None = None
    transcript: list[TranscriptSegment] = field(default_factory=list)
    transcript_used: bool = False
    modules: list[ModuleStatus] = field(default_factory=list)
    models: list[ModelRef] = field(default_factory=list)
    manifest_sha256: str = ""
    consent: bool | None = None
    now: datetime | None = None


def _seconds(duration_ms: int) -> int:
    return max(1, math.ceil(duration_ms / 1000))


def _mask_share(mask: np.ndarray | None, seconds: int) -> np.ndarray | None:
    """Доля каждой секунды, занятая речью."""
    if mask is None:
        return None
    per = 1000 // FRAME_MS
    out = np.zeros(seconds, dtype=np.float32)
    usable = min(seconds, len(mask) // per)
    if usable:
        out[:usable] = mask[: usable * per].reshape(usable, per).mean(axis=1)
    return out


def _fit_optional(values: np.ndarray | None, seconds: int) -> np.ndarray | None:
    return None if values is None else _fit(values, seconds)


def _fit(values: np.ndarray, seconds: int) -> np.ndarray:
    out = np.full(seconds, np.nan, dtype=np.float32)
    n = min(seconds, len(values))
    out[:n] = values[:n]
    return out


def _score(z: np.ndarray, config: InsightConfig) -> np.ndarray:
    span = config.score_to_z - config.score_from_z
    return np.clip((z - config.score_from_z) / span, 0.0, 1.0).astype(np.float32)


def _count_series(times_ms: list[int], seconds: int) -> np.ndarray:
    counts = np.zeros(seconds, dtype=np.float32)
    for t in times_ms:
        if 0 <= t // 1000 < seconds:
            counts[t // 1000] += 1
    return counts


def _valid_seconds(pauses: list[tuple[int, int]], seconds: int) -> np.ndarray:
    valid = np.ones(seconds, dtype=bool)
    for start, end in pauses:
        valid[max(0, start // 1000) : min(seconds, -(-end // 1000))] = False
    return valid


def _frame_valid(pauses: list[tuple[int, int]], frames: int) -> np.ndarray:
    valid = np.ones(frames, dtype=bool)
    for start, end in pauses:
        valid[max(0, start // FRAME_MS) : min(frames, -(-end // FRAME_MS))] = False
    return valid


def _stage_at_factory(stages: list[StageSpan]):
    def stage_at(t_ms: int) -> str | None:
        best: StageSpan | None = None
        for stage in stages:
            if stage.start_ms <= t_ms < stage.end_ms and (best is None or len(stage.path) > len(best.path)):
                best = stage
        return best.stage_id if best else None

    return stage_at


@dataclass
class _Subseries:
    component: ComponentKey
    name: str
    values: np.ndarray  # сглаженный ряд (NaN — нет данных)


def _build_subseries(
    inp: Inputs, config: InsightConfig, seconds: int, valid: np.ndarray
) -> tuple[list[_Subseries], dict]:
    """Все сглаженные сигналы по группам плюс вспомогательные ряды для деталей и моментов."""
    w = config.smooth_s
    aux: dict[str, Any] = {}
    subs: list[_Subseries] = []
    nan = np.full(seconds, np.nan, dtype=np.float32)

    res = _mask_share(inp.respondent_mask, seconds)
    inter = _mask_share(inp.interviewer_mask, seconds)
    screen = _fit_optional(inp.screen_activity, seconds)
    aux["res_share"], aux["int_share"], aux["screen"] = res, inter, screen
    inter_filled = inter if inter is not None else np.zeros(seconds, dtype=np.float32)

    # --- заминки: долгое молчание респондента (ведущий тоже молчит); экран стоит — полная заминка, меняется — слабая
    if res is not None:
        quiet = valid & (res < config.quiet_speech_below) & (inter_filled < config.quiet_speech_below)
        if screen is not None:
            known = np.isfinite(screen)
            idle = known & (np.nan_to_num(screen, nan=1.0) < config.idle_below)
            factor = np.where(known, np.where(idle, 1.0, 0.25), 0.6)
        else:
            idle = None
            factor = np.full(seconds, 0.6)
        waiting = interviewer_waits(quiet, res, inter_filled, config.quiet_speech_below)
        factor = np.where(waiting, factor * config.moments.stall_after_answer_factor, factor)
        weight = np.zeros(seconds)
        for start, end in bool_runs(quiet):
            base = clip01((end - start - config.quiet_free_s) / config.quiet_ramp_s)
            weight[start:end] = base * factor[start:end]
        weight = np.where(valid, weight, np.nan).astype(np.float32)
        aux["quiet"], aux["idle"], aux["quiet_wait"] = quiet, idle, waiting
        subs.append(_Subseries("hesitation", "stall", moving_mean(weight, w, min_count=3)))
        aux["stall_weight"] = weight

    # --- слова: фразы затруднения и слова-паразиты в речи респондента (по минуте)
    if inp.transcript_used:
        trouble, fillers = [], []
        for seg in inp.transcript:
            if seg.speaker != "respondent":
                continue
            fillers.extend([seg.offset_ms] * seg.fillers)
            trouble.extend(h.offset_ms for h in seg.hits if h.kind != "positive")
        for name, times in (("trouble", trouble), ("fillers", fillers)):
            rate = np.where(valid, _count_series(times, seconds), np.nan).astype(np.float32)
            subs.append(_Subseries("words", name, moving_mean(rate, w, min_count=3) * 60))

    # --- голос: только секунды, где говорит респондент, а ведущий молчит (иначе в записи его голос от колонок)
    if res is not None and inp.res_f0_st is not None and inp.res_rms_db is not None:
        usable = valid & (res >= config.voice_min_speech) & (inter_filled < config.voice_max_interviewer)
        f0 = np.where(usable, _fit(inp.res_f0_st, seconds), np.nan).astype(np.float32)
        rms = np.where(usable, _fit(inp.res_rms_db, seconds), np.nan).astype(np.float32)
        aux["f0_raw"], aux["rms_raw"] = f0, rms
        subs.append(_Subseries("voice", "f0", moving_mean(f0, w, min_count=3)))
        subs.append(_Subseries("voice", "rms", moving_mean(rms, w, min_count=3)))
        if inp.res_alpha_ratio is not None:
            alpha = np.where(usable, _fit(inp.res_alpha_ratio, seconds), np.nan).astype(np.float32)
            aux["alpha_raw"] = alpha
            # Рост голосового усилия → падение Alpha Ratio (Eyben et al., 2016)
            subs.append(_Subseries("voice", "alpha_effort", moving_mean(-alpha, w, min_count=3)))
        if inp.res_speech_rate is not None:
            srate = np.where(usable, _fit(inp.res_speech_rate, seconds), np.nan).astype(np.float32)
            # Замедление темпа речи связано с когнитивной нагрузкой (Fan 2019 Precision=0.70; Chowdhury 2026)
            subs.append(_Subseries("voice", "speech_slow", moving_mean(-srate, w, min_count=3)))
        if inp.res_pause_ratio is not None:
            pratio = np.where(
                valid & (inter_filled < config.voice_max_interviewer), _fit(inp.res_pause_ratio, seconds), np.nan
            ).astype(np.float32)
            subs.append(_Subseries("voice", "pause_ratio", moving_mean(pratio, w, min_count=3)))
        aux["f0_event"] = moving_mean(f0, config.event_smooth_s, min_count=2)
        aux["rms_event"] = moving_mean(rms, config.event_smooth_s, min_count=2)

    # --- лицо и взгляд: только секунды, где лицо видно
    if inp.face is not None:
        face = inp.face
        seen = valid & (np.nan_to_num(_fit(face.presence, seconds), nan=0.0) >= config.face_min_presence)

        def mask_face(series: np.ndarray | None) -> np.ndarray:
            fitted = nan if series is None else _fit(series, seconds)
            return np.where(seen, fitted, np.nan).astype(np.float32)

        brow_l, brow_r = face.blend.get("browDownLeft"), face.blend.get("browDownRight")
        brow_only = mask_face(None if brow_l is None or brow_r is None else (brow_l + brow_r) / 2)
        # Barrett et al. (2019, Table 1 / Fig. 2): паттерн замешательства включает AU4 (browDown) + AU7 (eyeSquint)
        sq_l, sq_r = face.blend.get("eyeSquintLeft"), face.blend.get("eyeSquintRight")
        if sq_l is not None and sq_r is not None:
            squint = mask_face((sq_l + sq_r) / 2)
            brow = np.where(
                np.isfinite(brow_only) & np.isfinite(squint),
                0.65 * brow_only + 0.35 * squint,
                brow_only,
            ).astype(np.float32)
        else:
            brow = brow_only

        smile_l, smile_r = face.blend.get("mouthSmileLeft"), face.blend.get("mouthSmileRight")
        smile_only = mask_face(None if smile_l is None or smile_r is None else (smile_l + smile_r) / 2)
        # Признак улыбки Дюшена AU12 + AU6 (cheekSquint) для снижения ложных вежливых улыбок (Barrett et al., 2019)
        ch_l, ch_r = face.blend.get("cheekSquintLeft"), face.blend.get("cheekSquintRight")
        if ch_l is not None and ch_r is not None:
            cheek = mask_face((ch_l + ch_r) / 2)
            smile = np.where(
                np.isfinite(smile_only) & np.isfinite(cheek),
                0.65 * smile_only + 0.35 * cheek,
                smile_only,
            ).astype(np.float32)
        else:
            smile = smile_only

        # AU24 + AU15 без mouthPucker (искажается гласными «у/о/ю»); маскируем по тишине и закрытому рту
        mouth_keys = ("mouthPressLeft", "mouthPressRight", "mouthFrownLeft", "mouthFrownRight")
        mouth_parts = [face.blend[k] for k in mouth_keys if k in face.blend]
        mouth_raw = mask_face(np.nanmean(np.stack(mouth_parts), axis=0) if mouth_parts else None)
        quiet_mouth = seen.copy()
        if res is not None:
            quiet_mouth &= res < config.quiet_speech_below
        jaw_open = face.blend.get("jawOpen")
        if jaw_open is not None:
            quiet_mouth &= np.nan_to_num(_fit(jaw_open, seconds), nan=0.0) < 0.15
        mouth_tension = np.where(quiet_mouth, mouth_raw, np.nan).astype(np.float32)
        motion, gaze = mask_face(face.head_motion), mask_face(face.gaze_off)
        face_presence = np.where(valid, _fit(face.presence, seconds), np.nan).astype(np.float32)
        face_size_ratio = mask_face(face.size_ratio)
        gaze_motion = mask_face(face.gaze_motion) if face.gaze_motion is not None else None
        blink_rate = mask_face(face.blink_rate) if face.blink_rate is not None else None
        aux.update(
            brow=brow,
            smile=smile,
            mouth_tension=mouth_tension,
            gaze_off=gaze,
            head_motion=motion,
            face_seen=seen,
            face_presence=face_presence,
            face_size_ratio=face_size_ratio,
            gaze_motion=gaze_motion,
            blink_rate=blink_rate,
        )
        for name, series in (("brow", brow), ("head_motion", motion), ("gaze_off", gaze)):
            subs.append(_Subseries("face", name, moving_mean(series, w, min_count=3)))
        aux["brow_event"] = moving_mean(brow, config.event_smooth_s, min_count=2)
        aux["smile_event"] = moving_mean(smile, 3, min_count=1)
        aux["gaze_event"] = moving_mean(gaze, config.event_smooth_s, min_count=2)

    # --- экран: возвраты на уже виденные экраны и резкие смены картинки
    if screen is not None:
        for name, times in (("revisits", inp.screen_revisits_ms), ("bursts", inp.screen_bursts_ms)):
            counts = np.where(valid & np.isfinite(screen), _count_series(times, seconds), np.nan).astype(np.float32)
            subs.append(_Subseries("screen", name, moving_mean(counts, w, min_count=3) * 60))
    return subs, aux


def _component_scores(subs: list[_Subseries], config: InsightConfig, seconds: int) -> dict[ComponentKey, np.ndarray]:
    floors = dict(config.floors)
    grouped: dict[ComponentKey, list[np.ndarray]] = defaultdict(list)
    for sub in subs:
        z = robust_z(sub.values, floors[sub.name])
        grouped[sub.component].append(_score(z, config))
    result: dict[ComponentKey, np.ndarray] = {}
    for key, arrays in grouped.items():
        stack = np.stack(arrays)
        finite = np.isfinite(stack)
        with np.errstate(invalid="ignore", divide="ignore"):
            mean = np.where(
                finite.any(axis=0),
                np.nansum(np.where(finite, stack, 0.0), axis=0) / np.maximum(finite.sum(axis=0), 1),
                np.nan,
            )
        result[key] = mean.astype(np.float32)
    return result


def _composite(scores: dict[ComponentKey, np.ndarray], config: InsightConfig, seconds: int) -> np.ndarray:
    """Шумовое «ИЛИ» составляющих секунды: 1 − Π(1 − доверие·балл); NaN, если не измерено ничего."""
    trust = dict(config.trust)
    remaining = np.ones(seconds)
    any_data = np.zeros(seconds, dtype=bool)
    for key, series in scores.items():
        finite = np.isfinite(series)
        remaining *= np.where(finite, 1 - trust[key] * np.nan_to_num(series), 1.0)
        any_data |= finite
    return np.where(any_data, 1 - remaining, np.nan).astype(np.float32)


def _level(index: float | None, config: InsightConfig) -> StageLevel | None:
    if index is None:
        return None
    return "high" if index >= config.high_index else "raised" if index >= config.raised_index else "usual"


def _empty_stats(observed_ms: int) -> ConversationStats:
    return ConversationStats(
        observed_ms=observed_ms,
        respondent_talk_ms=0,
        interviewer_talk_ms=0,
        silence_ms=0,
        respondent_share=None,
        respondent_turns=0,
        interviewer_turns=0,
        longest_respondent_turn_ms=0,
        longest_interviewer_turn_ms=0,
        answer_count=0,
        answer_latency_median_ms=None,
        answer_latency_p90_ms=None,
        slow_answers=0,
        interviewer_interruptions=0,
        respondent_interruptions=0,
    )


def _collect_signals(
    inp: Inputs, config: InsightConfig, aux: dict[str, Any], turns: Turns | None, seconds: int, valid: np.ndarray
) -> list[RawSignal]:
    mc = config.moments
    signals: list[RawSignal] = []
    if "quiet" in aux:
        signals += stall_signals(aux["quiet"], aux["idle"], mc, aux["quiet_wait"])
    if turns is not None:
        signals += slow_answer_signals(turns, inp.transcript, mc)
    signals += phrase_signals(inp.transcript)
    floors = dict(config.floors)
    if "f0_event" in aux:
        f0_z = robust_z(aux["f0_event"], floors["f0"], min_values=config.min_valid_s // 2)
        rms_z = robust_z(aux["rms_event"], floors["rms"], min_values=config.min_valid_s // 2)
        # вместе: среднее по доступным; отрицательные отклонения ограничены −1, чтобы тихий голос не гасил высокий тон
        pair = np.stack([np.maximum(f0_z, -1), np.maximum(rms_z, -1)])
        known = np.isfinite(pair)
        voice_z = np.where(
            known.any(axis=0), np.where(known, pair, 0).sum(axis=0) / np.maximum(known.sum(axis=0), 1), np.nan
        )
        f0_base = float(np.nanmedian(aux["f0_raw"])) if np.isfinite(aux["f0_raw"]).any() else 0.0
        rms_base = float(np.nanmedian(aux["rms_raw"])) if np.isfinite(aux["rms_raw"]).any() else 0.0
        signals += z_run_signals(
            "voice_tension",
            voice_z,
            mc.voice_z,
            mc.voice_min_s,
            extra={"f0_delta_st": aux["f0_event"] - f0_base, "rms_delta_db": aux["rms_event"] - rms_base},
        )
    if "brow_event" in aux:
        brow_z = robust_z(aux["brow_event"], floors["brow"], min_values=config.min_valid_s // 2)
        signals += z_run_signals("brow_tension", brow_z, mc.brow_z, mc.brow_min_s, extra={"brow": aux["brow_event"]})
        smile_z = robust_z(aux["smile_event"], 0.08, min_values=config.min_valid_s // 2)
        signals += z_run_signals(
            "smile",
            smile_z,
            mc.smile_z,
            mc.smile_min_s,
            extra={"smile": aux["smile_event"]},
            value_floor=aux["smile_event"],
            min_value=mc.smile_min_value,
        )
        signals += share_run_signals("look_away", aux["gaze_event"], mc.look_away_share, mc.look_away_min_s, 0.3)
    signals += backtrack_signals(inp.screen_revisits_ms, mc)
    return signals


def build_report(inp: Inputs, config: InsightConfig | None = None) -> InsightReport:
    config = config or InsightConfig()
    seconds = _seconds(inp.duration_ms)
    valid = _valid_seconds(inp.pauses, seconds)
    valid_s = int(valid.sum())
    enough = valid_s >= config.min_valid_s
    subs, aux = _build_subseries(inp, config, seconds, valid)
    scores = _component_scores(subs, config, seconds) if enough else {}
    composite = _composite(scores, config, seconds)
    spans = [
        StageSpan(st.stage_id, st.path, max(0, st.start_ms), min(st.end_ms, inp.duration_ms))
        for st in inp.stages
        if st.start_ms < inp.duration_ms and st.end_ms > st.start_ms
    ]
    stage_at = _stage_at_factory(spans)

    frames = seconds * (1000 // FRAME_MS)
    turns: Turns | None = None
    frame_valid = _frame_valid(inp.pauses, frames)
    res_mask = inp.respondent_mask if inp.respondent_mask is not None else None
    int_mask = inp.interviewer_mask if inp.interviewer_mask is not None else None
    if res_mask is not None and int_mask is not None:
        turns = build_turns(res_mask, int_mask, frame_valid, config.conversation)

    signals = _collect_signals(inp, config, aux, turns, seconds, valid) if enough else []
    moments = build_moments(signals, inp.transcript, inp.marks, stage_at, config.moments)

    def conversation(start_ms: int, end_ms: int) -> ConversationStats:
        if res_mask is None or int_mask is None or turns is None:
            observed = int(valid[start_ms // 1000 : -(-end_ms // 1000)].sum()) * 1000
            return _empty_stats(observed)
        return conversation_stats(res_mask, int_mask, frame_valid, turns, start_ms, end_ms, config.conversation)

    trust = dict(config.trust)
    stage_rows: list[StageInsight] = []
    for span in spans:
        a, b = max(0, span.start_ms // 1000), min(seconds, -(-span.end_ms // 1000))
        in_stage = valid[a:b]
        stage_valid_s = int(in_stage.sum())
        components: list[ComponentScore] = []
        component_means: dict[str, float] = {}
        for key in COMPONENTS:
            series = scores.get(key)
            coverage = 0.0
            mean_score: float | None = None
            if series is not None and stage_valid_s:
                chunk = series[a:b][in_stage]
                coverage = float(np.isfinite(chunk).sum()) / stage_valid_s
                if coverage >= config.min_component_coverage:
                    mean_score = nan_mean(chunk)
            if mean_score is not None:
                component_means[key] = mean_score
            components.append(
                ComponentScore(
                    key=key,
                    score=round(mean_score * 100, 1) if mean_score is not None else None,
                    trust=trust[key],
                    coverage=round(coverage, 3),
                    details=_details(key, inp, aux, scores, a, b, in_stage),
                )
            )
        index: float | None = None
        stage_level = composite[a:b][in_stage]
        if stage_valid_s >= config.min_stage_valid_s and component_means and np.isfinite(stage_level).any():
            index = round(100 * float(np.nanmean(stage_level)), 1)
        trust_cover = sum(trust[c.key] * min(1.0, c.coverage / 0.7) for c in components) / sum(trust.values())
        confidence = 0.5 * min(1.0, stage_valid_s / config.full_confidence_s) + 0.5 * trust_cover
        stage_moments = [m for m in moments if span.start_ms <= (m.offset_ms + m.end_offset_ms) // 2 < span.end_ms]
        counts: dict[str, int] = defaultdict(int)
        for s in signals:
            if span.start_ms <= (s.start_ms + s.end_ms) // 2 < span.end_ms:
                counts[s.kind] += 1
        stage_rows.append(
            StageInsight(
                stage_id=span.stage_id,
                path=span.path,
                offset_ms=span.start_ms,
                end_offset_ms=span.end_ms,
                duration_ms=span.end_ms - span.start_ms,
                index=index,
                level=_level(index, config),
                confidence=round(confidence if index is not None else min(confidence, 0.3), 3),
                insufficient_data=index is None,
                components=components,
                conversation=conversation(span.start_ms, span.end_ms),
                event_counts=dict(counts),
                moment_ids=[m.id for m in sorted(stage_moments, key=lambda m: m.score, reverse=True)],
            )
        )

    difficulty = [m for m in moments if m.polarity == "difficulty"]
    positive = [m for m in moments if m.polarity == "positive"]
    top = sorted(difficulty, key=lambda m: m.score, reverse=True)[: config.moments.top_difficulty]
    top_positive = sorted(positive, key=lambda m: m.score, reverse=True)[: config.moments.top_positive]

    def listing(values: np.ndarray | None, scale: float = 1.0, digits: int = 3) -> list[float | None]:
        if values is None:
            return [None] * seconds
        return [None if not math.isfinite(v) else round(float(v) * scale, digits) for v in values[:seconds]]

    def masked(values: np.ndarray | None) -> np.ndarray | None:
        return None if values is None else np.where(valid, values, np.nan)

    tracks: dict[str, list[float | None]] = {}
    for dev_key, dev_values in inp.device_tracks.items():
        tracks[f"device_{dev_key}"] = listing(_fit(dev_values, seconds), 1.0, 1)
    tracks["interview_pause"] = [0.0 if bool(valid[s]) else 1.0 for s in range(seconds)]
    if aux.get("res_share") is not None:
        tracks["speech_respondent"] = listing(masked(aux.get("res_share")))
    if aux.get("int_share") is not None:
        tracks["speech_interviewer"] = listing(masked(aux.get("int_share")))
    if res_mask is not None and int_mask is not None:
        overlap_share = _mask_share(res_mask & int_mask, seconds)
        tracks["speech_overlap"] = listing(masked(overlap_share))
    if aux.get("stall_weight") is not None:
        tracks["hesitation_stall"] = listing(masked(aux.get("stall_weight")))
    if aux.get("rms_raw") is not None:
        tracks["voice_rms_db"] = listing(masked(aux.get("rms_raw")), 1.0, 1)
    if aux.get("f0_raw") is not None:
        tracks["voice_f0_st"] = listing(masked(aux.get("f0_raw")), 1.0, 2)
    if inp.res_speech_rate is not None:
        tracks["voice_speech_rate"] = listing(masked(_fit_optional(inp.res_speech_rate, seconds)), 1.0, 2)
    if inp.res_pause_ratio is not None:
        tracks["voice_pause_ratio"] = listing(masked(_fit_optional(inp.res_pause_ratio, seconds)), 1.0, 3)
    if aux.get("alpha_raw") is not None:
        tracks["voice_alpha_ratio"] = listing(masked(aux.get("alpha_raw")), 1.0, 2)
    if aux.get("face_presence") is not None:
        tracks["face_presence"] = listing(masked(aux.get("face_presence")), 1.0, 3)
    if aux.get("gaze_off") is not None:
        tracks["face_gaze_off"] = listing(masked(aux.get("gaze_off")), 1.0, 3)
    if aux.get("gaze_motion") is not None:
        tracks["face_gaze_motion"] = listing(masked(aux.get("gaze_motion")), 1.0, 3)
    if aux.get("blink_rate") is not None:
        tracks["face_blink_rate"] = listing(masked(aux.get("blink_rate")), 1.0, 2)
    if aux.get("head_motion") is not None:
        tracks["face_head_motion"] = listing(masked(aux.get("head_motion")), 1.0, 2)
    if aux.get("face_size_ratio") is not None:
        tracks["face_size_ratio"] = listing(masked(aux.get("face_size_ratio")), 1.0, 3)
    if aux.get("brow") is not None:
        tracks["face_brow_tension"] = listing(masked(aux.get("brow")), 1.0, 3)
    if aux.get("mouth_tension") is not None:
        tracks["face_mouth_tension"] = listing(masked(aux.get("mouth_tension")), 1.0, 3)
    if aux.get("smile") is not None:
        tracks["face_smile"] = listing(masked(aux.get("smile")), 1.0, 3)
    if aux.get("screen") is not None:
        tracks["screen_activity"] = listing(masked(aux.get("screen")), 1.0, 4)
    if inp.transcript_used:
        filler_times = [
            seg.offset_ms for seg in inp.transcript if seg.speaker == "respondent" for _ in range(seg.fillers)
        ]
        tracks["words_fillers"] = listing(masked(_count_series(filler_times, seconds)), 1.0, 1)

    events: dict[str, list[int]] = {}
    if inp.screen_revisits_ms:
        events["screen_revisits"] = sorted(inp.screen_revisits_ms)
    if inp.screen_bursts_ms:
        events["screen_bursts"] = sorted(inp.screen_bursts_ms)
    if inp.transcript_used:
        for kind in ("confusion", "frustration", "positive"):
            hit_times = sorted(
                h.offset_ms for seg in inp.transcript if seg.speaker == "respondent" for h in seg.hits if h.kind == kind
            )
            if hit_times:
                events[f"words_{kind}"] = hit_times
    if inp.marks:
        events["marks"] = sorted(t for _, t in inp.marks)

    series = Series(
        difficulty=listing(masked(composite), 100, 1),
        components={key: listing(masked(scores.get(key)), 100, 1) for key in COMPONENTS if key in scores},
        respondent_speech=listing(masked(aux.get("res_share"))),
        interviewer_speech=listing(masked(aux.get("int_share"))),
        screen_activity=listing(masked(aux.get("screen")), 1.0, 4),
        tracks=tracks,
        events=events,
    )
    config_dump = json.loads(json.dumps(asdict(config)))  # в файле кортежи всё равно станут списками
    return InsightReport(
        interview_id=inp.interview_id,
        generated_at=(inp.now or datetime.now(UTC)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        duration_ms=inp.duration_ms,
        language=inp.language,
        overall=conversation(0, seconds * 1000),
        stages=stage_rows,
        moments=sorted(moments, key=lambda m: m.offset_ms),
        top_moment_ids=[m.id for m in top],
        positive_moment_ids=[m.id for m in top_positive],
        series=series,
        modules=inp.modules,
        provenance=Provenance(
            pipeline=PIPELINE,
            pipeline_version=PIPELINE_VERSION,
            generated_at=(inp.now or datetime.now(UTC)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            manifest_sha256=inp.manifest_sha256,
            models=inp.models,
            config=config_dump,
            analysis_consent=inp.consent,
        ),
    )


def _details(
    key: ComponentKey,
    inp: Inputs,
    aux: dict[str, Any],
    scores: dict[ComponentKey, np.ndarray],
    a: int,
    b: int,
    in_stage: np.ndarray,
) -> dict[str, float | None]:
    """Исходные числа этапа, из которых получен балл составляющей (чтобы проверить глазами)."""

    def stage(name: str) -> np.ndarray:
        series = aux.get(name)
        return np.array([]) if series is None else series[a:b][in_stage]

    def rounded(value: float | None, digits: int = 2) -> float | None:
        return None if value is None else round(value, digits)

    if key == "hesitation":
        quiet = aux.get("quiet")
        if quiet is None:
            return {}
        q = quiet[a:b][in_stage]
        idle = aux.get("idle")
        stalled = q & idle[a:b][in_stage] if idle is not None else q
        runs = bool_runs(stalled, merge_gap=1)
        return {
            "quiet_seconds": float(q.sum()),
            "stall_seconds": float(stalled.sum()),
            "longest_stall_s": float(max((e - s for s, e in runs), default=0)),
        }
    if key == "words":
        if not inp.transcript_used:
            return {}
        lo, hi = a * 1000, b * 1000
        mine = [s for s in inp.transcript if s.speaker == "respondent" and lo <= s.offset_ms < hi]
        minutes = max(1e-9, float(in_stage.sum()) / 60)
        tokens = [w for s in mine for w in re.findall(r"[а-яёa-z]+", s.text.lower())]
        # Root TTR (unique / sqrt(total)): предиктор №1 нагрузки в Chowdhury (2026) и Khawaja et al. (2014)
        root_ttr = rounded(len(set(tokens)) / math.sqrt(len(tokens))) if len(tokens) >= 10 else None
        return {
            "trouble_phrases": float(sum(1 for s in mine for h in s.hits if h.kind != "positive")),
            "positive_phrases": float(sum(1 for s in mine for h in s.hits if h.kind == "positive")),
            "fillers_per_min": rounded(sum(s.fillers for s in mine) / minutes),
            "lexical_diversity_rttr": root_ttr,
        }
    if key == "voice":
        f0, rms = aux.get("f0_raw"), aux.get("rms_raw")
        if f0 is None or rms is None:
            return {}
        f0_all, rms_all = f0[np.isfinite(f0)], rms[np.isfinite(rms)]
        f0_stage, rms_stage = nan_mean(stage("f0_raw")), nan_mean(stage("rms_raw"))
        out_voice: dict[str, float | None] = {
            "f0_delta_st": rounded(f0_stage - float(np.median(f0_all)))
            if f0_stage is not None and f0_all.size
            else None,
            "rms_delta_db": rounded(rms_stage - float(np.median(rms_all)))
            if rms_stage is not None and rms_all.size
            else None,
        }
        alpha = aux.get("alpha_raw")
        if alpha is not None:
            alpha_all = alpha[np.isfinite(alpha)]
            alpha_stage = nan_mean(stage("alpha_raw"))
            out_voice["alpha_delta_db"] = (
                rounded(alpha_stage - float(np.median(alpha_all)))
                if alpha_stage is not None and alpha_all.size
                else None
            )
        return out_voice
    if key == "face":
        if "brow" not in aux:
            return {}
        brow_all = aux["brow"][np.isfinite(aux["brow"])]
        brow_stage = nan_mean(stage("brow"))
        return {
            "brow_delta": rounded(brow_stage - float(np.median(brow_all)), 3)
            if brow_stage is not None and brow_all.size
            else None,
            "gaze_off_share": rounded(nan_mean(stage("gaze_off")), 3),
            "face_seen_share": rounded(float(stage("face_seen").mean()), 3) if stage("face_seen").size else None,
        }
    if key == "screen":
        screen = aux.get("screen")
        if screen is None:
            return {}
        lo, hi = a * 1000, b * 1000
        s = screen[a:b][in_stage]
        known = s[np.isfinite(s)]
        return {
            "revisits": float(sum(1 for t in inp.screen_revisits_ms if lo <= t < hi)),
            "bursts": float(sum(1 for t in inp.screen_bursts_ms if lo <= t < hi)),
            "idle_share": rounded(float((known < 0.003).mean()), 3) if known.size else None,
        }
    return {}
