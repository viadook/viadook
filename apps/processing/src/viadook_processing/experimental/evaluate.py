"""Проверка анализа на пилоте: сравнение `report.json` с разметкой экспертов (ANALYSIS_FORMAT.md §7.7).

Чистые функции без БД и сети. Каталог пилота читает `scripts/evaluate_analysis.py`.
"""

from __future__ import annotations

import csv
import itertools
import math
import statistics
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import numpy as np

Reference = Literal["union", "intersection"]

DEFAULT_TOLERANCE_S = 5.0
DEFAULT_WINDOW_S = 10.0
TOP_K = 3
MIN_STAGES_FOR_RHO = 3  # при двух этапах ρ всегда ±1 и ничего не говорит
BOOTSTRAP_SAMPLES = 2000
BOOTSTRAP_SEED = 20261021
SCORE_SWEEP = (0.3, 0.45, 0.6, 0.7)  # пороги значимости момента: показ, заметный, промежуточный, сильный

# Предлагаемые критерии приёмки: решение за владельцем продукта (§7.7)
KAPPA_MIN = 0.4
RECALL_MIN = 0.7
PRECISION_MIN = 0.5
MEAN_RHO_MIN = 0.5


@dataclass(frozen=True)
class Span:
    """Отрезок в секундах от начала интервью; точка — `start == end`."""

    start: float
    end: float

    def gap(self, other: Span) -> float:
        """Расстояние между отрезками; 0, если они пересекаются."""
        return max(0.0, other.start - self.end, self.start - other.end)


@dataclass(frozen=True)
class ReportMoment:
    id: str
    span: Span
    score: float


@dataclass(frozen=True)
class ReportStage:
    stage_id: str
    names: frozenset[str]  # как эксперт может назвать этап: id, название, путь (в нижнем регистре)
    index: float | None
    insufficient: bool


@dataclass(frozen=True)
class ReportView:
    duration_s: float
    moments: list[ReportMoment]  # только затруднения (`polarity: difficulty`)
    top_ids: list[str]
    stages: list[ReportStage]


def parse_report(data: Mapping[str, Any]) -> ReportView:
    moments = [
        ReportMoment(str(m["id"]), Span(m["offset_ms"] / 1000, m["end_offset_ms"] / 1000), float(m["score"]))
        for m in data.get("moments", [])
        if m.get("polarity", "difficulty") == "difficulty"
    ]
    stages: list[ReportStage] = []
    for s in data.get("stages", []):
        path = [str(p) for p in s.get("path", [])]
        names = {str(s["stage_id"])}
        if path:
            names |= {path[-1], " / ".join(path), "/".join(path)}
        index = s.get("index")
        stages.append(
            ReportStage(
                stage_id=str(s["stage_id"]),
                names=frozenset(n.strip().casefold() for n in names),
                index=None if index is None else float(index),
                insufficient=bool(s.get("insufficient_data")) or index is None,
            )
        )
    top_ids = [str(i) for i in data.get("top_moment_ids", [])]
    return ReportView(float(data.get("duration_ms", 0)) / 1000, moments, top_ids, stages)


# --- Разметка экспертов ---


def parse_time(value: str) -> float:
    """Секунды: «75», «75,5», «1:15» или «0:01:15»."""
    seconds = 0.0
    for part in value.strip().replace(",", ".").split(":"):
        seconds = seconds * 60 + float(part)
    return seconds


def read_csv(path: Path) -> list[dict[str, str]]:
    """CSV из Excel или редактора: разделитель «,» или «;», BOM допустим, заголовки без учёта регистра."""
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    if not lines:
        return []
    delimiter = ";" if lines[0].count(";") > lines[0].count(",") else ","
    rows = list(csv.reader(lines, delimiter=delimiter))
    header = [h.strip().lower() for h in rows[0]]
    return [
        dict(zip(header, (c.strip() for c in row), strict=False)) for row in rows[1:] if any(c.strip() for c in row)
    ]


def parse_annotations(rows: Iterable[Mapping[str, str]]) -> dict[str, list[Span]]:
    """Эксперт → отметки затруднений.

    Строка другого вида (например, `none`) только отмечает, что эксперт смотрел запись.
    """
    marks: dict[str, list[Span]] = {}
    for row in rows:
        spans = marks.setdefault(row.get("annotator") or "?", [])
        if (row.get("kind") or "difficulty").lower() != "difficulty" or not row.get("start_s"):
            continue
        start = parse_time(row["start_s"])
        end = parse_time(row["end_s"]) if row.get("end_s") else start
        spans.append(Span(min(start, end), max(start, end)))
    return marks


def parse_stage_ratings(rows: Iterable[Mapping[str, str]]) -> list[tuple[str, str, float]]:
    """(эксперт, этап, оценка 1–5)."""
    ratings: list[tuple[str, str, float]] = []
    for row in rows:
        rating = float(row["rating"].replace(",", "."))
        if not 1 <= rating <= 5:
            raise ValueError(f"оценка этапа вне 1–5: {row}")
        ratings.append((row.get("annotator") or "?", row["stage"], rating))
    return ratings


def reference_spans(marks: Mapping[str, Sequence[Span]], mode: Reference, tolerance: float) -> list[Span]:
    """Эталон. Отметки (всех экспертов) ближе допуска друг к другу — одно затруднение.

    `union` — все такие затруднения; `intersection` — только отмеченные каждым экспертом.
    """
    tagged = sorted(((span, name) for name, spans in marks.items() for span in spans), key=lambda t: t[0].start)
    clusters: list[tuple[Span, set[str]]] = []
    for span, name in tagged:
        if clusters and span.start - clusters[-1][0].end <= tolerance:
            last, names = clusters[-1]
            clusters[-1] = (Span(last.start, max(last.end, span.end)), names | {name})
        else:
            clusters.append((span, {name}))
    if mode == "intersection":
        return [span for span, names in clusters if names >= set(marks)]
    return [span for span, _ in clusters]


# --- Моменты ---


@dataclass(frozen=True)
class Counts:
    matched: int
    predicted: int
    reference: int

    @property
    def precision(self) -> float | None:
        return self.matched / self.predicted if self.predicted else None

    @property
    def recall(self) -> float | None:
        return self.matched / self.reference if self.reference else None

    @property
    def f1(self) -> float | None:
        total = self.predicted + self.reference
        return 2 * self.matched / total if total else None

    def __add__(self, other: Counts) -> Counts:
        return Counts(self.matched + other.matched, self.predicted + other.predicted, self.reference + other.reference)


def match_spans(predicted: Sequence[Span], reference: Sequence[Span], tolerance: float) -> list[tuple[int, int]]:
    """Пары (момент, эталон) один-к-одному с наибольшим числом пар (алгоритм Куна).

    Пара допустима, если момент пересекает отрезок эксперта, расширенный на ±допуск.
    """
    candidates = [
        sorted(
            (j for j, ref in enumerate(reference) if pred.gap(ref) <= tolerance), key=lambda j: pred.gap(reference[j])
        )
        for pred in predicted
    ]
    owner: dict[int, int] = {}

    def assign(i: int, seen: set[int]) -> bool:
        for j in candidates[i]:
            if j in seen:
                continue
            seen.add(j)
            if j not in owner or assign(owner[j], seen):
                owner[j] = i
                return True
        return False

    for i in range(len(predicted)):
        assign(i, set())
    return sorted((i, j) for j, i in owner.items())


def moment_counts(predicted: Sequence[Span], reference: Sequence[Span], tolerance: float) -> Counts:
    return Counts(len(match_spans(predicted, reference, tolerance)), len(predicted), len(reference))


def top_hit(view: ReportView, reference: Sequence[Span], tolerance: float, k: int = TOP_K) -> bool | None:
    """Есть ли среди k главных моментов отчёта отмеченное затруднение; None — экспертам нечего было отметить."""
    if not reference:
        return None
    by_id = {m.id: m.span for m in view.moments}
    top = [by_id[i] for i in view.top_ids[:k] if i in by_id]
    return any(t.gap(r) <= tolerance for t in top for r in reference)


# --- Согласие экспертов ---


def window_labels(spans: Sequence[Span], duration_s: float, window_s: float) -> list[bool]:
    """Окно [k·w, (k+1)·w) помечено, если в нём есть отметка.

    Отрезок занимает окна как полуинтервал, точка — своё окно. Последнее окно закрыто справа: точка ровно на конце
    записи («1:00» при 60 с) попадает в него, а не теряется.
    """
    labels = [False] * max(1, math.ceil(duration_s / window_s))
    for span in spans:
        first = min(int(span.start // window_s), len(labels) - 1)
        last = first if span.end <= span.start else max(first, math.ceil(span.end / window_s) - 1)
        for k in range(first, min(last, len(labels) - 1) + 1):
            labels[k] = True
    return labels


def cohen_kappa(a: Sequence[bool], b: Sequence[bool]) -> float | None:
    """κ Коэна для двух бинарных разметок; None, если оба эксперта всё отнесли к одному классу (κ не определён)."""
    if len(a) != len(b):
        raise ValueError("разметки разной длины")
    n = len(a)
    if n == 0:
        return None
    observed = sum(x == y for x, y in zip(a, b, strict=True)) / n
    pa, pb = sum(a) / n, sum(b) / n
    expected = pa * pb + (1 - pa) * (1 - pb)
    if expected >= 1:
        return None
    return (observed - expected) / (1 - expected)


def percent_agreement(a: Sequence[bool], b: Sequence[bool]) -> float | None:
    return sum(x == y for x, y in zip(a, b, strict=True)) / len(a) if a else None


# --- Этапы ---


def average_ranks(values: Sequence[float]) -> list[float]:
    """Ранги с 1; при равных значениях — средний ранг."""
    order = sorted(range(len(values)), key=lambda i: values[i])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return ranks


def spearman(x: Sequence[float], y: Sequence[float]) -> float | None:
    """ρ Спирмена (корреляция Пирсона средних рангов); None, если пар меньше двух или ранги не различаются."""
    if len(x) != len(y) or len(x) < 2:
        return None
    rx, ry = average_ranks(x), average_ranks(y)
    mx, my = statistics.fmean(rx), statistics.fmean(ry)
    cov = sum((a - mx) * (b - my) for a, b in zip(rx, ry, strict=True))
    vx = sum((a - mx) ** 2 for a in rx)
    vy = sum((b - my) ** 2 for b in ry)
    if vx == 0 or vy == 0:
        return None
    return cov / math.sqrt(vx * vy)


@dataclass(frozen=True)
class StageResult:
    pairs: list[tuple[str, float, float]]  # (stage_id, индекс отчёта, средняя оценка экспертов)
    rho: float | None
    hardest_match: bool | None
    insufficient: int  # этапы с оценками экспертов, но без индекса (`insufficient_data`)
    insufficient_mean_rating: float | None
    unmatched: list[str]  # этапы из stages.csv, которых нет в отчёте


def evaluate_stages(view: ReportView, ratings: Sequence[tuple[str, str, float]]) -> StageResult:
    per_stage: dict[str, list[float]] = {}
    unmatched: set[str] = set()
    for _annotator, name, rating in ratings:
        key = name.strip().casefold()
        stage = next((s for s in view.stages if key in s.names), None)
        if stage is None:
            unmatched.add(name)
        else:
            per_stage.setdefault(stage.stage_id, []).append(rating)
    pairs: list[tuple[str, float, float]] = []
    skipped: list[float] = []
    for stage in view.stages:
        if stage.stage_id not in per_stage:
            continue
        mean_rating = statistics.fmean(per_stage[stage.stage_id])
        if stage.insufficient or stage.index is None:
            skipped.append(mean_rating)
        else:
            pairs.append((stage.stage_id, stage.index, mean_rating))
    rho = spearman([p[1] for p in pairs], [p[2] for p in pairs]) if len(pairs) >= MIN_STAGES_FOR_RHO else None
    hardest: bool | None = None
    if len(pairs) >= 2:
        top_index, top_rating = max(p[1] for p in pairs), max(p[2] for p in pairs)
        # при равенстве засчитывается, если хоть один «самый трудный» этап отчёта самый трудный и у экспертов
        hardest = any(p[1] == top_index and p[2] == top_rating for p in pairs)
    return StageResult(
        pairs=pairs,
        rho=rho,
        hardest_match=hardest,
        insufficient=len(skipped),
        insufficient_mean_rating=statistics.fmean(skipped) if skipped else None,
        unmatched=sorted(unmatched),
    )


# --- Интервью и пилот целиком ---


@dataclass(frozen=True)
class InterviewResult:
    name: str
    annotators: list[str]
    counts: Counts
    sweep: dict[float, Counts]  # порог значимости → счёт моментов не ниже порога
    top_hit: bool | None
    window_pairs: list[tuple[list[bool], list[bool]]]  # окна для каждой пары экспертов
    stages: StageResult | None


def evaluate_interview(
    name: str,
    view: ReportView,
    marks: Mapping[str, Sequence[Span]],
    ratings: Sequence[tuple[str, str, float]] | None,
    *,
    tolerance: float = DEFAULT_TOLERANCE_S,
    window: float = DEFAULT_WINDOW_S,
    reference: Reference = "union",
) -> InterviewResult:
    ref = reference_spans(marks, reference, tolerance)
    sweep = {
        threshold: moment_counts([m.span for m in view.moments if m.score >= threshold], ref, tolerance)
        for threshold in SCORE_SWEEP
    }
    horizon = max([view.duration_s, *(s.end for spans in marks.values() for s in spans)])
    labels = {annotator: window_labels(spans, horizon, window) for annotator, spans in marks.items()}
    pairs = [(labels[a], labels[b]) for a, b in itertools.combinations(sorted(labels), 2)]
    return InterviewResult(
        name=name,
        annotators=sorted(marks),
        counts=moment_counts([m.span for m in view.moments], ref, tolerance),
        sweep=sweep,
        top_hit=top_hit(view, ref, tolerance),
        window_pairs=pairs,
        stages=evaluate_stages(view, ratings) if ratings else None,
    )


def _f1(results: Sequence[InterviewResult]) -> float | None:
    return sum((r.counts for r in results), Counts(0, 0, 0)).f1


def bootstrap_f1_ci(
    results: Sequence[InterviewResult], samples: int = BOOTSTRAP_SAMPLES, seed: int = BOOTSTRAP_SEED
) -> tuple[float, float] | None:
    """95% ДИ микро-F1 бутстрепом по интервью (интервью — единица выборки)."""
    if len(results) < 2:
        return None
    rng = np.random.default_rng(seed)
    values = [
        f1
        for idx in rng.integers(0, len(results), size=(samples, len(results)))
        if (f1 := _f1([results[int(i)] for i in idx])) is not None
    ]
    if not values:
        return None
    low, high = np.percentile(values, [2.5, 97.5])
    return float(low), float(high)


def _rate(flags: Iterable[bool | None]) -> tuple[float | None, int]:
    defined = [f for f in flags if f is not None]
    return (sum(defined) / len(defined) if defined else None), len(defined)


def summarize(results: Sequence[InterviewResult]) -> dict[str, Any]:
    """Сводка пилота: моменты — микро-усреднение; этапы — средний ρ внутри интервью и общий ρ (с оговоркой)."""
    total = sum((r.counts for r in results), Counts(0, 0, 0))
    a = [x for r in results for pair in r.window_pairs for x in pair[0]]
    b = [y for r in results for pair in r.window_pairs for y in pair[1]]
    kappa = cohen_kappa(a, b) if a else None
    top_rate, top_n = _rate(r.top_hit for r in results)
    stage_results = [r.stages for r in results if r.stages is not None]
    rhos = [s.rho for s in stage_results if s.rho is not None]
    pooled = [p for s in stage_results for p in s.pairs]
    hardest_rate, hardest_n = _rate(s.hardest_match for s in stage_results)
    mean_rho = statistics.fmean(rhos) if rhos else None
    ci = bootstrap_f1_ci(results)
    sweep = {str(t): _counts_dict(sum((r.sweep[t] for r in results), Counts(0, 0, 0))) for t in SCORE_SWEEP}
    criteria = {
        "kappa": _check(kappa, KAPPA_MIN),
        "recall": _check(total.recall, RECALL_MIN),
        "precision": _check(total.precision, PRECISION_MIN),
        "mean_rho": _check(mean_rho, MEAN_RHO_MIN),
    }
    return {
        "interviews": len(results),
        "agreement": {
            "kappa": kappa,
            "percent": percent_agreement(a, b),
            "windows": len(a),
            "pairs": sum(len(r.window_pairs) for r in results),
        },
        "moments": {**_counts_dict(total), "f1_ci95": list(ci) if ci else None, "by_min_score": sweep},
        "top3_hit_rate": top_rate,
        "top3_interviews": top_n,
        "stages": {
            "mean_rho": mean_rho,
            "rho_interviews": len(rhos),
            "pooled_rho": spearman([p[1] for p in pooled], [p[2] for p in pooled]),
            "pooled_n": len(pooled),
            "hardest_match_rate": hardest_rate,
            "hardest_interviews": hardest_n,
            "insufficient": sum(s.insufficient for s in stage_results),
        },
        "criteria": criteria,
        "per_interview": [_interview_dict(r) for r in results],
    }


def _counts_dict(c: Counts) -> dict[str, Any]:
    return {
        "matched": c.matched,
        "predicted": c.predicted,
        "reference": c.reference,
        "precision": c.precision,
        "recall": c.recall,
        "f1": c.f1,
    }


def _check(value: float | None, minimum: float) -> dict[str, Any]:
    return {"value": value, "min": minimum, "passed": None if value is None else value >= minimum}


def _interview_dict(r: InterviewResult) -> dict[str, Any]:
    kappas = [cohen_kappa(x, y) for x, y in r.window_pairs]
    s = r.stages
    return {
        "name": r.name,
        "annotators": r.annotators,
        "moments": _counts_dict(r.counts),
        "top3_hit": r.top_hit,
        "kappa": kappas[0] if len(kappas) == 1 else None,
        "stages": None
        if s is None
        else {
            "n": len(s.pairs),
            "rho": s.rho,
            "hardest_match": s.hardest_match,
            "insufficient": s.insufficient,
            "insufficient_mean_rating": s.insufficient_mean_rating,
            "unmatched": s.unmatched,
        },
    }
