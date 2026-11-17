"""Эталонная сборка оценки: сигналы моделей → окна состояния → эпизоды → сводки (ANALYSIS_FORMAT.md, §3).

Сервис её не запускает: это описание алгоритма, которое проверяется тестами и годится для пилота над ZIP интервью
(`python -m viadook_processing.experimental.build <папка>`). Принципы, выбранные по обзору литературы:
* слияние поздним синтезом по качеству данных (нет размеченных данных для обучения сложных моделей);
* отсчёты низкого качества не участвуют, при нехватке данных — воздержание, а не ноль;
* вывод — отклонения от собственной нормы респондента (робастные z-оценки), а не абсолютные «уровни эмоций».
"""

import hashlib
import math
import statistics
from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from typing import Any

from viadook_contracts.analysis_signals import (
    LIMITATIONS,
    Assessment,
    Coverage,
    Episode,
    EpisodeKind,
    Estimate,
    Evidence,
    ModelRef,
    Provenance,
    SignalRecord,
    StageSummary,
    Summary,
    Window,
)

PIPELINE = "viadook-reference"
PIPELINE_VERSION = "1"
DIMENSIONS = ("valence", "arousal")
MAD_TO_SIGMA = 1.4826


@dataclass(frozen=True)
class PipelineConfig:
    hop_ms: int = 500
    min_quality: float = 0.4  # ниже — отсчёт не участвует в слиянии
    min_confidence: float = 0.3  # ниже — окно по этой шкале «не оценено»
    baseline_windows: int = 240  # норма — по первым оценённым окнам (120 с при шаге 500 мс)
    baseline_min_windows: int = 60  # меньше — нормы нет, эпизоды не ищем
    min_sigma: float = 0.05  # нижняя граница разброса нормы, чтобы z не взрывался на ровном сигнале
    z_enter: float = 2.0
    z_exit: float = 1.0
    min_episode_ms: int = 3000
    merge_gap_ms: int = 2000
    mark_radius_ms: int = 2000
    top_k: int = 5
    evidence_k: int = 5
    model_weights: tuple[tuple[str, float], ...] = ()  # (имя модели, вес); по умолчанию 1


def _median_sigma(values: list[float], min_sigma: float) -> tuple[float, float]:
    median = statistics.median(values)
    mad = statistics.median(abs(v - median) for v in values)
    return median, max(MAD_TO_SIGMA * mad, min_sigma)


@dataclass
class _Cell:
    offset_ms: int
    end_offset_ms: int
    contributions: dict[str, list[tuple[float, float]]]  # шкала → [(значение, вес)]
    flags: set[str]
    qualities: list[float]


def _deepest_stage(manifest: dict[str, Any], t_ms: int) -> str | None:
    best: dict[str, Any] | None = None
    for stage in manifest.get("stage_timeline", []):
        start, end = stage.get("offset_ms"), stage.get("end_offset_ms")
        if start is None or t_ms < start or (end is not None and t_ms >= end):
            continue
        if best is None or len(stage["path"]) > len(best["path"]):
            best = stage
    return best["stage_id"] if best else None


def _in_pause(manifest: dict[str, Any], t_ms: int) -> bool:
    for pause in manifest.get("pauses", []):
        start, end = pause.get("offset_ms"), pause.get("end_offset_ms")
        if start is not None and t_ms >= start and (end is None or t_ms < end):
            return True
    return False


def respondent_track_ids(manifest: dict[str, Any]) -> list[str]:
    return [t["id"] for t in manifest["tracks"] if t["role"] == "respondent" and t.get("primary", True)]


def _fuse(
    manifest: dict[str, Any], records: list[SignalRecord], config: PipelineConfig, duration_ms: int
) -> list[Window]:
    weights = dict(config.model_weights)
    tracks = set(respondent_track_ids(manifest))
    count = max(1, math.ceil(duration_ms / config.hop_ms))
    cells = [
        _Cell(i * config.hop_ms, min((i + 1) * config.hop_ms, duration_ms), defaultdict(list), set(), [])
        for i in range(count)
    ]
    for record in records:
        if record.track_id not in tracks:
            continue
        first = max(0, math.ceil((record.offset_ms - config.hop_ms / 2) / config.hop_ms))
        last = min(count - 1, math.ceil((record.end_offset_ms - config.hop_ms / 2) / config.hop_ms) - 1)
        for i in range(first, last + 1):
            cell = cells[i]
            cell.qualities.append(0.0 if record.abstain else record.quality)
            if record.abstain or record.quality < config.min_quality:
                cell.flags.update(record.quality_flags)
                continue
            weight = record.quality * weights.get(record.model, 1.0)
            for name in DIMENSIONS:
                value = record.signals.get(name)
                if value is not None:
                    cell.contributions[name].append((value, weight))

    windows: list[Window] = []
    for cell in cells:
        centre = (cell.offset_ms + cell.end_offset_ms) // 2
        paused = _in_pause(manifest, centre)
        estimates: dict[str, Estimate | None] = {name: None for name in DIMENSIONS}
        if not paused:
            for name, items in cell.contributions.items():
                total = sum(w for _, w in items)
                if total <= 0:
                    continue
                # Поздний синтез: среднее по весам; уверенность — «шумовое ИЛИ» независимых свидетельств
                confidence = 1 - math.prod(1 - min(w, 0.999) for _, w in items)
                if confidence < config.min_confidence:
                    continue
                value = sum(v * w for v, w in items) / total
                estimates[name] = Estimate(value=max(-1.0, min(1.0, value)), confidence=confidence, z=None)
        observed = any(estimates.values())
        windows.append(
            Window(
                offset_ms=cell.offset_ms,
                end_offset_ms=cell.end_offset_ms,
                state="observed" if observed else "abstain",
                valence=estimates["valence"],
                arousal=estimates["arousal"],
                quality=statistics.fmean(cell.qualities) if cell.qualities else 0.0,
                quality_flags=sorted(cell.flags),  # pyright: ignore[reportArgumentType]
                stage_id=_deepest_stage(manifest, centre),
                in_pause=paused,
            )
        )
    return windows


def _apply_baseline(windows: list[Window], config: PipelineConfig) -> dict[str, tuple[float, float] | None]:
    """Заполняет `z` по норме респондента: медиана и робастный разброс по первым оценённым окнам."""
    norms: dict[str, tuple[float, float] | None] = {}
    for name in DIMENSIONS:
        early = [getattr(w, name).value for w in windows if getattr(w, name) is not None][: config.baseline_windows]
        if len(early) < config.baseline_min_windows:
            norms[name] = None
            continue
        norms[name] = _median_sigma(early, config.min_sigma)
        median, sigma = norms[name]  # pyright: ignore[reportGeneralTypeIssues]
        for w in windows:
            estimate = getattr(w, name)
            if estimate is not None:
                estimate.z = (estimate.value - median) / sigma
    return norms


@dataclass
class _Run:
    sign: int
    first: int
    last: int


def _runs(zs: list[float | None], config: PipelineConfig) -> list[_Run]:
    """Серии окон одного знака с |z| ≥ z_exit, в которых есть ядро |z| ≥ z_enter достаточной длины."""
    hop = config.hop_ms
    runs: list[_Run] = []

    def signed(k: int, sign: int) -> float:
        """z окна k, умноженный на знак серии; для неоценённых окон — минус бесконечность (серию рвёт)."""
        value = zs[k]
        return -math.inf if value is None else value * sign

    i = 0
    while i < len(zs):
        z = zs[i]
        if z is None or abs(z) < config.z_exit:
            i += 1
            continue
        sign = 1 if z > 0 else -1
        j = i
        while j + 1 < len(zs) and signed(j + 1, sign) >= config.z_exit:
            j += 1
        # ядро: непрерывный отрезок с |z| ≥ z_enter не короче min_episode_ms
        core = 0
        best = 0
        for k in range(i, j + 1):
            core = core + 1 if signed(k, sign) >= config.z_enter else 0
            best = max(best, core)
        if best * hop >= config.min_episode_ms:
            runs.append(_Run(sign, i, j))
        i = j + 1
    return runs


def _merge(runs: list[_Run], config: PipelineConfig) -> list[_Run]:
    gap = math.ceil(config.merge_gap_ms / config.hop_ms)
    merged: list[_Run] = []
    for run in runs:
        if merged and merged[-1].sign == run.sign and run.first - merged[-1].last - 1 <= gap:
            merged[-1].last = run.last
        else:
            merged.append(_Run(run.sign, run.first, run.last))
    return merged


_KIND: dict[tuple[str, int], EpisodeKind] = {
    ("valence", -1): "valence_drop",
    ("valence", 1): "valence_rise",
    ("arousal", 1): "arousal_rise",
    ("arousal", -1): "arousal_drop",
}
_WORDING: dict[str, str] = {
    "valence_drop": "Заметное снижение валентности относительно обычного уровня респондента (менее приятные сигналы).",
    "valence_rise": "Заметное повышение валентности относительно обычного уровня респондента (более приятные сигналы).",
    "arousal_rise": "Заметное повышение возбуждения относительно обычного уровня респондента (активнее мимика/голос).",
    "arousal_drop": "Заметное снижение возбуждения относительно обычного уровня респондента (спокойнее мимика/голос).",
}
_MODALITY_NAME = {"face": "по лицу", "voice": "по голосу", "speech": "по речи", "text": "по тексту"}


def _evidence(
    records: list[SignalRecord],
    norms: dict[tuple[str, str], tuple[float, float]],
    start: int,
    end: int,
    config: PipelineConfig,
) -> list[Evidence]:
    grouped: dict[tuple[str, str, str], list[float]] = defaultdict(list)
    spans: dict[tuple[str, str, str], list[int]] = defaultdict(lambda: [10**12, 0])
    for record in records:
        if record.abstain or record.end_offset_ms <= start or record.offset_ms >= end:
            continue
        for name, value in record.signals.items():
            if value is None:
                continue
            key = (record.track_id, record.modality, name)
            grouped[key].append(value)
            span = spans[key]
            span[0], span[1] = min(span[0], record.offset_ms), max(span[1], record.end_offset_ms)
    items: list[Evidence] = []
    for key, values in grouped.items():
        track_id, modality, name = key
        norm = norms.get((track_id, name))
        mean = statistics.fmean(values)
        z = (mean - norm[0]) / norm[1] if norm else None
        items.append(
            Evidence(
                signal=name,
                modality=modality,  # pyright: ignore[reportArgumentType]
                track_id=track_id,
                offset_ms=max(start, spans[key][0]),
                end_offset_ms=min(end, spans[key][1]),
                mean=mean,
                z=z,
            )
        )
    items.sort(key=lambda e: abs(e.z) if e.z is not None else -1, reverse=True)
    return items[: config.evidence_k]


def _signal_norms(
    manifest: dict[str, Any], records: list[SignalRecord], windows: list[Window], config: PipelineConfig
) -> dict[tuple[str, str], tuple[float, float]]:
    """Норма каждого сигнала каждой дорожки по тому же отрезку, что и норма состояния."""
    observed = [w for w in windows if w.state == "observed"][: config.baseline_windows]
    if len(observed) < config.baseline_min_windows:
        return {}
    start, end = observed[0].offset_ms, observed[-1].end_offset_ms
    tracks = set(respondent_track_ids(manifest))
    values: dict[tuple[str, str], list[float]] = defaultdict(list)
    for record in records:
        if record.track_id not in tracks or record.abstain or record.quality < config.min_quality:
            continue
        if record.end_offset_ms <= start or record.offset_ms >= end:
            continue
        for name, value in record.signals.items():
            if value is not None:
                values[(record.track_id, name)].append(value)
    return {key: _median_sigma(v, config.min_sigma) for key, v in values.items() if len(v) >= 3}


def _episodes(
    manifest: dict[str, Any],
    windows: list[Window],
    records: list[SignalRecord],
    norms: dict[str, tuple[float, float] | None],
    config: PipelineConfig,
) -> list[Episode]:
    signal_norms = _signal_norms(manifest, records, windows, config)
    marks = [m for m in manifest.get("marks", []) if m.get("offset_ms") is not None]
    out: list[Episode] = []
    for name in DIMENSIONS:
        if norms.get(name) is None:
            continue
        zs = [getattr(w, name).z if getattr(w, name) is not None else None for w in windows]
        for run in _merge(_runs(zs, config), config):
            kind = _KIND[(name, run.sign)]
            start, end = windows[run.first].offset_ms, windows[run.last].end_offset_ms
            inside = [
                (getattr(windows[k], name))
                for k in range(run.first, run.last + 1)
                if getattr(windows[k], name) is not None
            ]
            peak = max((e.z for e in inside if e.z is not None), key=abs)
            confidence = statistics.fmean(e.confidence for e in inside)
            depth = min(1.0, (abs(peak) - config.z_enter + 1) / 4)
            strength = confidence * (0.6 * depth + 0.4 * min(1.0, (end - start) / 10_000))
            evidence = _evidence(records, signal_norms, start, end, config)
            names = sorted({_MODALITY_NAME[e.modality] for e in evidence})
            wording = _WORDING[kind] + (f" Заметно {', '.join(names)}." if names else "")
            out.append(
                Episode(
                    id=f"{kind}-{start}",
                    kind=kind,
                    offset_ms=start,
                    end_offset_ms=end,
                    peak_z=peak,
                    strength=max(0.0, min(1.0, strength)),
                    confidence=confidence,
                    stage_id=windows[(run.first + run.last) // 2].stage_id,
                    mark_ids=[
                        m["id"]
                        for m in marks
                        if start - config.mark_radius_ms <= m["offset_ms"] <= end + config.mark_radius_ms
                    ],
                    evidence=evidence,
                    wording=wording,
                )
            )
    out.sort(key=lambda e: (e.offset_ms, e.kind))
    return out


def _summary(windows: list[Window], episodes: list[Episode], config: PipelineConfig) -> Summary:
    observed = [w for w in windows if w.state == "observed"]
    paused = [w for w in windows if w.in_pause]
    abstained = [w for w in windows if w.state == "abstain" and not w.in_pause]

    def ms(items: list[Window]) -> int:
        return sum(w.end_offset_ms - w.offset_ms for w in items)

    active = ms(observed) + ms(abstained)

    def mean(name: str) -> float | None:
        values = [getattr(w, name).value for w in windows if getattr(w, name) is not None]
        return statistics.fmean(values) if values else None

    counts: dict[str, int] = defaultdict(int)
    for e in episodes:
        counts[e.kind] += 1
    top = sorted(episodes, key=lambda e: e.strength, reverse=True)[: config.top_k]
    return Summary(
        coverage=Coverage(
            observed_ms=ms(observed),
            abstained_ms=ms(abstained),
            paused_ms=ms(paused),
            observed_ratio=(ms(observed) / active) if active else 0.0,
        ),
        mean_valence=mean("valence"),
        mean_arousal=mean("arousal"),
        episode_counts=dict(counts),
        top_episode_ids=[e.id for e in top],
    )


def _model_refs(records: list[SignalRecord]) -> list[ModelRef]:
    seen: dict[tuple[str, str, str], set[str]] = defaultdict(set)
    for r in records:
        seen[(r.model, r.model_version, r.modality)].update(r.signals)
    return [
        ModelRef(
            name=name,
            version=version,
            modality=modality,  # pyright: ignore[reportArgumentType]
            task=",".join(sorted(signals)[:6]),
            license=None,
            trained_on=None,
            calibrated=False,
        )
        for (name, version, modality), signals in sorted(seen.items())
    ]


def build_assessment(
    manifest: dict[str, Any],
    records: list[SignalRecord],
    config: PipelineConfig | None = None,
    *,
    manifest_sha256: str | None = None,
    analysis_consent: bool | None = None,
    now: datetime | None = None,
) -> Assessment:
    config = config or PipelineConfig()
    duration_ms = int(manifest["interview"]["duration_ms"] or 0)
    windows = _fuse(manifest, records, config, duration_ms)
    norms = _apply_baseline(windows, config)
    episodes = _episodes(manifest, windows, records, norms, config)
    stages = []
    for item in manifest.get("stage_timeline", []):
        start = item.get("offset_ms")
        if start is None:
            continue
        end = item.get("end_offset_ms") if item.get("end_offset_ms") is not None else duration_ms
        in_stage = [w for w in windows if start <= (w.offset_ms + w.end_offset_ms) // 2 < end]
        stage_episodes = [e for e in episodes if start <= e.offset_ms < end]
        stages.append(
            StageSummary(
                stage_id=item["stage_id"],
                path=item["path"],
                offset_ms=start,
                end_offset_ms=end,
                summary=_summary(in_stage, stage_episodes, config),
            )
        )
    digest = manifest_sha256 or hashlib.sha256(repr(sorted(manifest["interview"].items())).encode()).hexdigest()
    return Assessment(
        interview_id=manifest["interview"]["id"],
        respondent_track_ids=respondent_track_ids(manifest),
        windows=windows,
        episodes=episodes,
        summary=_summary(windows, episodes, config),
        stages=stages,
        limitations=list(LIMITATIONS),
        provenance=Provenance(
            pipeline=PIPELINE,
            pipeline_version=PIPELINE_VERSION,
            generated_at=(now or datetime.now(UTC)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            manifest_sha256=digest,
            models=_model_refs(records),
            config={
                **{k: v for k, v in asdict(config).items() if k != "model_weights"},
                "model_weights": dict(config.model_weights),
                "baseline": {k: (list(v) if v else None) for k, v in norms.items()},
            },
            analysis_consent=analysis_consent,
        ),
    )
