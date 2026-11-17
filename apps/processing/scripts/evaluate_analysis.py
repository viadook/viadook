"""Проверка анализа на пилоте (docs/architecture/ANALYSIS_FORMAT.md §7.7).

    uv run python scripts/evaluate_analysis.py <каталог пилота> [--tolerance 5] [--window 10] [--json out.json]

Каталог: `<интервью>/report.json`, `<интервью>/annotations.csv`, `<интервью>/stages.csv` (необязателен).
"""

from __future__ import annotations

import argparse
import io
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from viadook_processing.experimental.evaluate import (
    DEFAULT_TOLERANCE_S,
    DEFAULT_WINDOW_S,
    InterviewResult,
    evaluate_interview,
    parse_annotations,
    parse_report,
    parse_stage_ratings,
    read_csv,
    summarize,
)


def _fmt(value: float | None, digits: int = 2) -> str:
    return "—" if value is None else f"{value:.{digits}f}".replace(".", ",")


def _verdict(check: dict[str, Any]) -> str:
    return {True: "пройден", False: "НЕ пройден", None: "нет данных"}[check["passed"]]


def load_pilot(root: Path, tolerance: float, window: float, reference: str) -> tuple[list[InterviewResult], list[str]]:
    results: list[InterviewResult] = []
    warnings: list[str] = []
    for folder in sorted(p for p in root.iterdir() if p.is_dir()):
        report, annotations = folder / "report.json", folder / "annotations.csv"
        if not report.is_file() or not annotations.is_file():
            warnings.append(f"{folder.name}: нет report.json или annotations.csv — пропущено")
            continue
        stages = folder / "stages.csv"
        result = evaluate_interview(
            folder.name,
            parse_report(json.loads(report.read_text(encoding="utf-8"))),
            parse_annotations(read_csv(annotations)),
            parse_stage_ratings(read_csv(stages)) if stages.is_file() else None,
            tolerance=tolerance,
            window=window,
            reference="intersection" if reference == "intersection" else "union",
        )
        if result.stages and result.stages.unmatched:
            warnings.append(
                f"{folder.name}: этапы из stages.csv не найдены в отчёте: {', '.join(result.stages.unmatched)}"
            )
        if len(result.annotators) < 2:
            warnings.append(f"{folder.name}: один разметчик — согласие по этому интервью не считается")
        results.append(result)
    return results, warnings


def print_summary(s: dict[str, Any], tolerance: float, window: float, reference: str) -> None:
    ag, mo, st, cr = s["agreement"], s["moments"], s["stages"], s["criteria"]
    ci = mo["f1_ci95"]
    print(f"Пилот: интервью {s['interviews']}; допуск ±{_fmt(tolerance, 0)} с; эталон — {reference}.")
    print()
    print("1. Согласие экспертов (можно ли верить разметке)")
    print(f"   κ Коэна по окнам {_fmt(window, 0)} с: {_fmt(ag['kappa'])}; совпадение окон {_fmt(ag['percent'])};")
    print(
        f"   окон {ag['windows']}, пар экспертов {ag['pairs']}. κ < 0,4 — разметка ненадёжна, пороги по ней не подбирать."
    )
    print()
    print("2. Моменты для просмотра (микро-усреднение по всем интервью)")
    print(f"   отмечено экспертами {mo['reference']}, найдено отчётом {mo['predicted']}, совпало {mo['matched']}")
    print(f"   точность {_fmt(mo['precision'])} — доля моментов отчёта, где эксперты видели затруднение")
    print(f"   полнота  {_fmt(mo['recall'])} — доля затруднений экспертов, которые отчёт нашёл")
    ci_text = f"95% ДИ {_fmt(ci[0])}–{_fmt(ci[1])} (бутстреп по интервью)" if ci else "ДИ — нужно ≥ 2 интервью"
    print(f"   F1       {_fmt(mo['f1'])}; {ci_text}")
    print(f"   топ-3: доля интервью, где среди трёх главных моментов есть затруднение, — {_fmt(s['top3_hit_rate'])}")
    print("   по порогу значимости момента (для подбора порога):")
    for threshold, c in mo["by_min_score"].items():
        print(
            f"     ≥ {_fmt(float(threshold))}: моментов {c['predicted']}, точность {_fmt(c['precision'])}, "
            f"полнота {_fmt(c['recall'])}, F1 {_fmt(c['f1'])}"
        )
    print()
    print("3. Этапы (индекс затруднений и оценка экспертов 1–5)")
    print(
        f"   средний ρ Спирмена внутри интервью {_fmt(st['mean_rho'])} (интервью с ≥ 3 этапами: {st['rho_interviews']})"
    )
    print(
        f"   общий ρ по всем этапам {_fmt(st['pooled_rho'])} (n={st['pooled_n']}; индекс между интервью не сравним — справочно)"
    )
    print(f"   самый трудный этап совпал: {_fmt(st['hardest_match_rate'])} (интервью {st['hardest_interviews']})")
    print(f"   этапов без индекса (insufficient_data), исключены: {st['insufficient']}")
    print()
    print("4. Предлагаемые критерии приёмки (решение владельца продукта)")
    print(f"   κ ≥ {_fmt(cr['kappa']['min'])}: {_verdict(cr['kappa'])}")
    print(f"   полнота ≥ {_fmt(cr['recall']['min'])}: {_verdict(cr['recall'])}")
    print(f"   точность ≥ {_fmt(cr['precision']['min'])}: {_verdict(cr['precision'])}")
    print(f"   средний ρ ≥ {_fmt(cr['mean_rho']['min'])}: {_verdict(cr['mean_rho'])}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Сравнить report.json с разметкой экспертов.")
    parser.add_argument("pilot", type=Path, help="каталог пилота")
    parser.add_argument("--tolerance", type=float, default=DEFAULT_TOLERANCE_S, help="допуск по времени, с")
    parser.add_argument("--window", type=float, default=DEFAULT_WINDOW_S, help="окно для согласия экспертов, с")
    parser.add_argument("--reference", choices=["union", "intersection"], default="union", help="эталон")
    parser.add_argument("--json", type=Path, help="записать сводку в JSON")
    args = parser.parse_args()
    # Консоль Windows по умолчанию в cp1251: без этого κ, ρ и ≥ не печатаются
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8", errors="replace")
    if not args.pilot.is_dir():
        parser.error(f"нет каталога {args.pilot}")
    results, warnings = load_pilot(args.pilot, args.tolerance, args.window, args.reference)
    for warning in warnings:
        print(f"! {warning}", file=sys.stderr)
    if not results:
        print("Нет ни одного интервью с report.json и annotations.csv.", file=sys.stderr)
        return 1
    summary = summarize(results)
    if args.json:
        args.json.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print_summary(summary, args.tolerance, args.window, args.reference)
    return 0


if __name__ == "__main__":
    sys.exit(main())
