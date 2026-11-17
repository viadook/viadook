"""Проверка инструмента пилота (apps/processing/src/viadook_processing/experimental/evaluate.py). Числа посчитаны вручную; БД не нужна."""

from collections.abc import Iterator
from typing import Any

import pytest

from viadook_processing.experimental.evaluate import (
    Counts,
    Span,
    average_ranks,
    bootstrap_f1_ci,
    cohen_kappa,
    evaluate_interview,
    evaluate_stages,
    match_spans,
    moment_counts,
    parse_annotations,
    parse_report,
    parse_stage_ratings,
    parse_time,
    percent_agreement,
    reference_spans,
    spearman,
    summarize,
    top_hit,
    window_labels,
)


# Общий conftest поднимает и чистит тестовую БД для каждого теста; здесь она не нужна — глушим его фикстуры.
@pytest.fixture(scope="session", autouse=True)
def _database() -> Iterator[None]:
    yield


@pytest.fixture(autouse=True)
def _clean() -> Iterator[None]:
    yield


def _report(
    moments: list[tuple[float, float, float]],
    stages: list[tuple[str, str, float | None]] | None = None,
    top: list[str] | None = None,
    duration_s: float = 600,
) -> dict[str, Any]:
    return {
        "duration_ms": int(duration_s * 1000),
        "moments": [
            {
                "id": f"m{i}",
                "offset_ms": int(s * 1000),
                "end_offset_ms": int(e * 1000),
                "polarity": "difficulty",
                "score": score,
            }
            for i, (s, e, score) in enumerate(moments)
        ]
        + [{"id": "p0", "offset_ms": 0, "end_offset_ms": 1000, "polarity": "positive", "score": 0.9}],
        "top_moment_ids": top if top is not None else [f"m{i}" for i in range(len(moments))],
        "stages": [
            {"stage_id": sid, "path": ["Сценарий", title], "index": index, "insufficient_data": index is None}
            for sid, title, index in (stages or [])
        ],
    }


def test_parse_time_formats() -> None:
    assert parse_time("75") == 75
    assert parse_time("75,5") == 75.5
    assert parse_time("1:15") == 75
    assert parse_time("0:01:15") == 75


def test_parse_annotations_points_kinds_and_silent_annotator() -> None:
    rows = [
        {"annotator": "A", "start_s": "1:40", "end_s": "", "kind": "difficulty", "note": ""},
        {"annotator": "A", "start_s": "210", "end_s": "200", "kind": "difficulty", "note": "наоборот"},
        {"annotator": "A", "start_s": "300", "end_s": "", "kind": "positive", "note": ""},
        {"annotator": "C", "start_s": "", "end_s": "", "kind": "none", "note": "ничего не заметил"},
    ]
    assert parse_annotations(rows) == {"A": [Span(100, 100), Span(200, 210)], "C": []}


def test_parse_report_keeps_only_difficulty_moments() -> None:
    view = parse_report(_report([(10, 12, 0.5)], stages=[("s1", "Вход", None)]))
    assert [m.id for m in view.moments] == ["m0"]
    assert view.duration_s == 600
    assert view.stages[0].insufficient
    assert {"s1", "вход", "сценарий / вход"} <= view.stages[0].names


def test_stage_rating_out_of_range() -> None:
    with pytest.raises(ValueError):
        parse_stage_ratings([{"annotator": "A", "stage": "s1", "rating": "6"}])


def test_reference_union_and_intersection() -> None:
    marks = {"A": [Span(100, 100), Span(300, 310)], "B": [Span(103, 103)]}
    assert reference_spans(marks, "union", 5) == [Span(100, 103), Span(300, 310)]
    assert reference_spans(marks, "intersection", 5) == [Span(100, 103)]
    one = {"A": [Span(100, 100), Span(300, 310)]}
    assert reference_spans(one, "intersection", 5) == reference_spans(one, "union", 5)


def test_moment_matching_counts() -> None:
    reference = [Span(100, 100), Span(200, 210)]
    predicted = [Span(96, 98), Span(212, 215), Span(300, 305)]
    c = moment_counts(predicted, reference, 5)
    assert (c.matched, c.predicted, c.reference) == (2, 3, 2)
    assert c.precision == pytest.approx(2 / 3)
    assert c.recall == 1
    assert c.f1 == pytest.approx(0.8)
    # вне допуска: 6 с от точки эксперта
    assert moment_counts([Span(106, 107)], [Span(100, 100)], 5).matched == 0


def test_matching_is_one_to_one_and_maximal() -> None:
    # два момента у одной отметки — засчитывается один
    c = moment_counts([Span(99, 99), Span(101, 101)], [Span(100, 100)], 5)
    assert (c.matched, c.precision, c.recall) == (1, 0.5, 1)
    assert c.f1 == pytest.approx(2 / 3)
    # жадный выбор ближайшего дал бы одну пару, наибольшее сопоставление — две
    pairs = match_spans([Span(10, 10), Span(15, 15)], [Span(12, 12), Span(6, 6)], 5)
    assert pairs == [(0, 1), (1, 0)]


def test_counts_edge_cases() -> None:
    empty = Counts(0, 0, 0)
    assert (empty.precision, empty.recall, empty.f1) == (None, None, None)
    missed = moment_counts([], [Span(10, 10)], 5)
    assert (missed.precision, missed.recall, missed.f1) == (None, 0, 0)
    extra = moment_counts([Span(10, 10)], [], 5)
    assert (extra.precision, extra.recall, extra.f1) == (0, None, 0)


def test_top_hit() -> None:
    view = parse_report(_report([(50, 55, 0.9), (200, 205, 0.8), (300, 302, 0.7), (100, 100, 0.6)]))
    assert top_hit(view, [Span(100, 100)], 5) is False  # нужный момент только четвёртый
    reordered = parse_report(_report([(50, 55, 0.9), (100, 100, 0.6)], top=["m1", "m0"]))
    assert top_hit(reordered, [Span(100, 100)], 5) is True
    assert top_hit(view, [], 5) is None
    assert top_hit(parse_report(_report([])), [Span(100, 100)], 5) is False


def test_window_labels() -> None:
    assert window_labels([Span(5, 5), Span(15, 25)], 40, 10) == [True, True, True, False]
    assert window_labels([Span(10, 20)], 40, 10) == [False, True, False, False]
    # точка ровно на конце записи не теряется
    assert window_labels([Span(30, 30)], 30, 10) == [False, False, True]


def test_cohen_kappa_by_hand() -> None:
    t, f = True, False
    a = [t, t, f, f, f, f, t, f, f, f]
    b = [t, f, f, f, f, f, t, t, f, f]
    # po = 0,8; pe = 0,3·0,3 + 0,7·0,7 = 0,58; κ = 0,22 / 0,42 = 11/21
    assert cohen_kappa(a, b) == pytest.approx(11 / 21)
    assert percent_agreement(a, b) == pytest.approx(0.8)
    assert cohen_kappa([t, f], [t, f]) == pytest.approx(1)
    assert cohen_kappa([f, f, f], [f, f, f]) is None  # κ не определён
    with pytest.raises(ValueError):
        cohen_kappa([t], [t, f])


def test_spearman_with_ties_by_hand() -> None:
    assert average_ranks([3, 1, 3, 2]) == [3.5, 1, 3.5, 2]
    # ранги x: 1; 2,5; 2,5; 4 — ранги y: 1; 3; 2; 4 → cov 4,5, var 4,5 и 5 → ρ = √0,9
    assert spearman([10, 20, 20, 40], [1, 3, 2, 4]) == pytest.approx(0.9**0.5)
    assert spearman([1, 2, 3], [3, 2, 1]) == pytest.approx(-1)
    assert spearman([1], [1]) is None
    assert spearman([1, 1, 1], [1, 2, 3]) is None


def test_evaluate_stages() -> None:
    view = parse_report(
        _report([], stages=[("s1", "Вход", 10), ("s2", "Поиск", 40), ("s3", "Оплата", 25), ("s4", "Финал", None)])
    )
    ratings = parse_stage_ratings(
        [
            {"annotator": "A", "stage": "Вход", "rating": "1"},
            {"annotator": "A", "stage": "Поиск", "rating": "5"},
            {"annotator": "A", "stage": "Оплата", "rating": "3"},
            {"annotator": "A", "stage": "Финал", "rating": "4"},
            {"annotator": "B", "stage": "s1", "rating": "2"},
            {"annotator": "B", "stage": "поиск", "rating": "4"},
            {"annotator": "B", "stage": "Сценарий / Оплата", "rating": "3"},
            {"annotator": "B", "stage": "Нет такого", "rating": "2"},
        ]
    )
    result = evaluate_stages(view, ratings)
    assert result.pairs == [("s1", 10, 1.5), ("s2", 40, 4.5), ("s3", 25, 3)]
    assert result.rho == pytest.approx(1)
    assert result.hardest_match is True
    assert (result.insufficient, result.insufficient_mean_rating) == (1, 4)
    assert result.unmatched == ["Нет такого"]
    # двух этапов мало для ρ, а самый трудный уже можно сравнить
    two = evaluate_stages(view, [("A", "s1", 5), ("A", "s2", 1)])
    assert (two.rho, two.hardest_match) == (None, False)


def test_pilot_summary_micro_average_and_bootstrap() -> None:
    a = evaluate_interview(
        "a",
        parse_report(_report([(96, 98, 0.9), (212, 215, 0.5), (300, 305, 0.35)])),
        {"A": [Span(100, 100), Span(200, 210)], "B": [Span(101, 101), Span(205, 205)]},
        None,
    )
    b = evaluate_interview("b", parse_report(_report([(50, 52, 0.6)])), {"A": [Span(10, 10), Span(400, 400)]}, None)
    assert (a.counts.matched, a.counts.predicted, a.counts.reference) == (2, 3, 2)
    assert (b.counts.matched, b.counts.predicted, b.counts.reference) == (0, 1, 2)
    s = summarize([a, b])
    mo = s["moments"]
    assert (mo["matched"], mo["predicted"], mo["reference"]) == (2, 4, 4)
    assert (mo["precision"], mo["recall"], mo["f1"]) == (0.5, 0.5, 0.5)
    assert mo["by_min_score"]["0.45"]["precision"] == pytest.approx(2 / 3)
    assert (mo["by_min_score"]["0.7"]["precision"], mo["by_min_score"]["0.7"]["recall"]) == (1, 0.25)
    # выборки «a+a» → F1 0,8, «b+b» → 0, «a+b» → 0,5: границы 95% ДИ — 0 и 0,8
    assert mo["f1_ci95"] == pytest.approx([0.0, 0.8])
    assert bootstrap_f1_ci([a, b]) == bootstrap_f1_ci([a, b])  # seed фиксирован
    assert bootstrap_f1_ci([a]) is None
    # согласие: в «a» эксперты отметили одни и те же окна из 60, в «b» эксперт один
    assert s["agreement"]["kappa"] == pytest.approx(1)
    assert (s["agreement"]["windows"], s["agreement"]["pairs"]) == (60, 1)
    assert (s["top3_hit_rate"], s["top3_interviews"]) == (0.5, 2)
    assert s["stages"]["mean_rho"] is None
    assert [c["passed"] for c in s["criteria"].values()] == [True, False, True, None]


def test_summary_without_annotations_or_moments() -> None:
    empty = evaluate_interview("x", parse_report(_report([])), {}, None)
    s = summarize([empty])
    assert s["moments"]["f1"] is None
    assert s["agreement"]["kappa"] is None
    assert s["top3_hit_rate"] is None
