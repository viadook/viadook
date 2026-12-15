"""Моменты для просмотра: отдельные наблюдения (простой, долгий ответ, фраза, напряжение голоса, брови, возврат на
экран, улыбка) и их объединение по близости во времени. Чем больше независимых признаков совпало, тем значимее момент.
"""

from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np
from viadook_contracts.analysis_report import (
    Moment,
    MomentKind,
    MomentLevel,
    MomentSignal,
    Polarity,
    TranscriptSegment,
)

from viadook_processing.experimental.conversation import Turns
from viadook_processing.experimental.stats import bool_runs, clip01


@dataclass(frozen=True)
class MomentConfig:
    stall_min_s: int = 8  # простой: молчит и экран не меняется
    stall_min_no_screen_s: int = 12  # то же без видео экрана: молчание дольше, раз неизвестно, что на экране
    stall_gap_s: int = 1
    slow_answer_s: int = 5
    voice_z: float = 1.8
    voice_min_s: int = 4
    brow_z: float = 2.0
    brow_min_s: int = 4
    look_away_share: float = 0.6
    look_away_min_s: int = 6
    smile_z: float = 2.0
    smile_min_s: int = 2
    smile_min_value: float = 0.35
    backtrack_group_s: int = 30  # возвраты на уже виденные экраны ближе этого — одна серия
    backtrack_min_count: int = 2
    cluster_gap_s: int = 8
    cluster_max_s: int = 60  # длиннее момент неудобно смотреть: цепочку признаков режем на несколько моментов
    stall_after_answer_factor: float = 0.4  # тишина после законченного ответа, пока молчит и ведущий: слабее заминки
    # Hoque & Picard (2011) / Barrett et al. (2019): 90% спонтанной фрустрации сопровождается улыбкой;
    # улыбка рядом с признаком затруднения не считается позитивным моментом
    smile_difficulty_veto_s: int = 8
    min_score: float = 0.3
    strong: float = 0.7
    notable: float = 0.45
    context_before_ms: int = 25_000
    quote_pad_ms: int = 500
    mark_pad_ms: int = 3000
    quote_chars: int = 240
    top_difficulty: int = 10
    top_positive: int = 5
    trust: tuple[tuple[str, float], ...] = (
        ("stall", 0.9),
        ("slow_answer", 0.7),
        ("trouble_phrase", 0.9),
        ("voice_tension", 0.4),
        ("brow_tension", 0.4),
        ("look_away", 0.3),
        ("backtrack", 0.7),
        ("positive_phrase", 0.8),
        ("smile", 0.5),
    )


_POSITIVE_KINDS: frozenset[str] = frozenset({"positive_phrase", "smile"})
_MODALITY: dict[str, str] = {
    "stall": "behavior",
    "slow_answer": "behavior",
    "trouble_phrase": "speech",
    "positive_phrase": "speech",
    "voice_tension": "voice",
    "brow_tension": "face",
    "look_away": "face",
    "smile": "face",
    "backtrack": "screen",
}


@dataclass
class RawSignal:
    kind: MomentKind
    start_ms: int
    end_ms: int
    strength: float
    params: dict[str, float | str | None] = field(default_factory=dict)


def stall_signals(
    quiet: np.ndarray, idle: np.ndarray | None, config: MomentConfig, waiting: np.ndarray | None = None
) -> list[RawSignal]:
    """Респондент молчит (и ведущий тоже), а экран не меняется. quiet/idle — булевы посекундные ряды.

    waiting — тишина после законченного ответа, где дальше говорит ведущий: такая заминка слабее.
    """
    with_screen = idle is not None
    stalled = quiet & idle if idle is not None else quiet
    minimum = config.stall_min_s if with_screen else config.stall_min_no_screen_s
    result: list[RawSignal] = []
    for start, end in bool_runs(stalled, merge_gap=config.stall_gap_s, min_length=minimum):
        seconds = end - start
        strength = clip01(0.35 + 0.65 * (seconds - minimum) / 20)
        params: dict[str, float | str | None] = {"seconds": seconds, "screen_idle": int(with_screen)}
        if waiting is not None and waiting[start:end].mean() > 0.5:
            strength *= config.stall_after_answer_factor
            params["after_answer"] = 1
        result.append(RawSignal("stall", start * 1000, end * 1000, strength, params))
    return result


def slow_answer_signals(turns: Turns, segments: list[TranscriptSegment], config: MomentConfig) -> list[RawSignal]:
    result: list[RawSignal] = []
    for exchange in turns.exchanges:
        latency_s = exchange.latency_ms / 1000
        if latency_s >= config.slow_answer_s:
            result.append(
                RawSignal(
                    "slow_answer",
                    exchange.question_end_ms,
                    exchange.answer_start_ms,
                    clip01((latency_s - 4) / 10),
                    {"latency_s": round(latency_s, 1)},
                )
            )
    return result


def phrase_signals(segments: list[TranscriptSegment]) -> list[RawSignal]:
    result: list[RawSignal] = []
    for seg in segments:
        if seg.speaker != "respondent":
            continue
        for hit in seg.hits:
            kind: MomentKind = "positive_phrase" if hit.kind == "positive" else "trouble_phrase"
            result.append(
                RawSignal(
                    kind,
                    max(0, hit.offset_ms - 1500),
                    hit.offset_ms + 1500,
                    0.5 if kind == "positive_phrase" else 0.65,
                    {"phrase": hit.phrase, "category": hit.kind},
                )
            )
    return result


def z_run_signals(
    kind: MomentKind,
    z: np.ndarray,
    threshold: float,
    min_seconds: int,
    extra: dict[str, np.ndarray] | None = None,
    value_floor: np.ndarray | None = None,
    min_value: float = 0.0,
) -> list[RawSignal]:
    """Отрезки, где z не меньше порога не короче min_seconds. extra — ряды, их средние по отрезку идут в params."""
    above = np.nan_to_num(z, nan=-np.inf) >= threshold
    if value_floor is not None:
        above &= np.nan_to_num(value_floor, nan=-np.inf) >= min_value
    result: list[RawSignal] = []
    for start, end in bool_runs(above, merge_gap=1, min_length=min_seconds):
        peak = float(np.nanmax(z[start:end]))
        params: dict[str, float | str | None] = {"seconds": end - start, "peak_z": round(peak, 1)}
        for name, series in (extra or {}).items():
            chunk = series[start:end]
            params[name] = round(float(np.nanmean(chunk)), 2) if np.isfinite(chunk).any() else None
        result.append(RawSignal(kind, start * 1000, end * 1000, clip01((peak - 1.5) / 3), params))
    return result


def share_run_signals(
    kind: MomentKind, share: np.ndarray, threshold: float, min_seconds: int, strength: float
) -> list[RawSignal]:
    above = np.nan_to_num(share, nan=0.0) >= threshold
    return [
        RawSignal(kind, start * 1000, end * 1000, strength, {"seconds": end - start})
        for start, end in bool_runs(above, merge_gap=1, min_length=min_seconds)
    ]


def backtrack_signals(revisits_ms: list[int], config: MomentConfig) -> list[RawSignal]:
    """Серия возвратов на экраны, которые респондент уже видел: признак «потерялся, вернулся к началу»."""
    result: list[RawSignal] = []
    group: list[int] = []

    def flush() -> None:
        if len(group) >= config.backtrack_min_count:
            result.append(
                RawSignal(
                    "backtrack", group[0] - 2000, group[-1], clip01(0.3 + 0.2 * (len(group) - 1)), {"count": len(group)}
                )
            )

    for when in sorted(revisits_ms):
        if group and when - group[-1] > config.backtrack_group_s * 1000:
            flush()
            group = []
        group.append(when)
    flush()
    for signal in result:
        signal.start_ms = max(0, signal.start_ms)
    return result


@dataclass
class _Cluster:
    signals: list[RawSignal]

    @property
    def start(self) -> int:
        return min(s.start_ms for s in self.signals)

    @property
    def end(self) -> int:
        return max(s.end_ms for s in self.signals)


def _clusters(
    signals: list[RawSignal], gap_ms: int, max_ms: int, stage_of: Callable[[RawSignal], str | None]
) -> list[_Cluster]:
    """Признаки по близости; момент не пересекает границу этапа, иначе он попадал бы сразу в два этапа."""
    clusters: list[_Cluster] = []
    for signal in sorted(signals, key=lambda s: (s.start_ms, s.end_ms)):
        if (
            clusters
            and signal.start_ms - clusters[-1].end <= gap_ms
            and max(signal.end_ms, clusters[-1].end) - clusters[-1].start <= max_ms
            and stage_of(signal) == stage_of(clusters[-1].signals[-1])
        ):
            clusters[-1].signals.append(signal)
        else:
            clusters.append(_Cluster([signal]))
    return clusters


def _score(signals: list[RawSignal], trust: dict[str, float]) -> float:
    """Шумовое «ИЛИ» по видам признаков: берётся сильнейший признак каждого вида, виды считаются независимыми."""
    best: dict[str, float] = {}
    for s in signals:
        best[s.kind] = max(best.get(s.kind, 0.0), s.strength * trust.get(s.kind, 0.5))
    remaining = 1.0
    for value in best.values():
        remaining *= 1 - value
    return 1 - remaining


def _quote(segments: list[TranscriptSegment], speaker: str, start: int, end: int, pad: int, limit: int) -> str | None:
    parts = [
        s.text for s in segments if s.speaker == speaker and s.offset_ms < end + pad and s.end_offset_ms > start - pad
    ]
    text = " ".join(parts).strip()
    if not text:
        return None
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _question(segments: list[TranscriptSegment], start: int, window: int, limit: int) -> str | None:
    candidates = [
        s
        for s in segments
        if s.speaker == "interviewer" and s.end_offset_ms <= start + 1000 and start - s.end_offset_ms <= window
    ]
    if not candidates:
        return None
    text = max(candidates, key=lambda s: s.end_offset_ms).text.strip()
    return text if len(text) <= limit else "…" + text[-(limit - 1) :].lstrip()


def _question_inside(segments: list[TranscriptSegment], start: int, end: int, limit: int) -> str | None:
    """Если перед моментом ведущий не говорил, берём его первую реплику внутри момента («Не торопитесь…»)."""
    inside = [s for s in segments if s.speaker == "interviewer" and start <= s.offset_ms <= end]
    if not inside:
        return None
    text = min(inside, key=lambda s: s.offset_ms).text.strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def build_moments(
    signals: list[RawSignal],
    segments: list[TranscriptSegment],
    marks: list[tuple[str, int]],
    stage_at: Callable[[int], str | None],
    config: MomentConfig,
) -> list[Moment]:
    """Объединяет наблюдения в моменты. stage_at(мс) → id самого глубокого этапа или None."""
    trust = dict(config.trust)
    moments: list[Moment] = []
    used_ids: set[str] = set()

    def stage_of(signal: RawSignal) -> str | None:
        return stage_at((signal.start_ms + signal.end_ms) // 2)

    # Похвала и затруднение не складываются в одну оценку: «в целом удобно» не делает паузу рядом сильнее.
    # Контекстный гейт улыбки (Hoque & Picard, 2011; Barrett et al., 2019): улыбка в окне ±8 с от затруднения —
    # вероятная нервная/смущённая улыбка, её не выводим как позитивный момент.
    gap_ms, max_ms = config.cluster_gap_s * 1000, config.cluster_max_s * 1000
    veto_ms = config.smile_difficulty_veto_s * 1000
    diff_signals = [s for s in signals if s.kind not in _POSITIVE_KINDS]
    pos_signals = [
        s
        for s in signals
        if s.kind in _POSITIVE_KINDS
        and not (
            s.kind == "smile"
            and any(d.start_ms - veto_ms <= s.end_ms and s.start_ms <= d.end_ms + veto_ms for d in diff_signals)
        )
    ]
    clusters: list[tuple[Polarity, _Cluster]] = [
        *(("difficulty", c) for c in _clusters(diff_signals, gap_ms, max_ms, stage_of)),
        *(("positive", c) for c in _clusters(pos_signals, gap_ms, max_ms, stage_of)),
    ]
    for polarity, cluster in clusters:
        score = _score(cluster.signals, trust)
        if score < config.min_score:
            continue
        kinds = {s.kind for s in cluster.signals}
        level: MomentLevel = "strong" if score >= config.strong else "notable" if score >= config.notable else "weak"
        start, end = cluster.start, cluster.end
        # Длинный признак, не влезший в цепочку, открывает новый момент с тем же началом: id должен остаться уникальным,
        # на него ссылаются этапы и списки лучших моментов.
        moment_id, copy = f"m-{start}", 1
        while moment_id in used_ids:
            copy += 1
            moment_id = f"m-{start}-{copy}"
        used_ids.add(moment_id)
        moments.append(
            Moment(
                id=moment_id,
                offset_ms=start,
                end_offset_ms=max(end, start + 1),
                stage_id=stage_at((start + end) // 2),
                polarity=polarity,
                score=round(score, 3),
                level=level,
                modalities=sorted({_MODALITY[k] for k in kinds}),  # pyright: ignore[reportArgumentType]
                signals=[
                    MomentSignal(
                        kind=s.kind,
                        strength=round(s.strength, 3),
                        offset_ms=s.start_ms,
                        end_offset_ms=max(s.end_ms, s.start_ms + 1),
                        params=s.params,
                    )
                    for s in sorted(cluster.signals, key=lambda s: s.start_ms)
                ],
                respondent_quote=_quote(segments, "respondent", start, end, config.quote_pad_ms, config.quote_chars),
                interviewer_question=_question(segments, start, config.context_before_ms, config.quote_chars)
                or _question_inside(segments, start, end, config.quote_chars),
                mark_ids=[mid for mid, at in marks if start - config.mark_pad_ms <= at <= end + config.mark_pad_ms],
            )
        )
    moments.sort(key=lambda m: m.offset_ms)
    return moments
