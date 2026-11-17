"""Собирает `analysis/assessment.json` из `manifest.json` и `analysis/*.jsonl` распакованного интервью.

    uv run python -m viadook_processing.experimental.build <папка интервью> [--consent yes|no]

Каждая строка jsonl проверяется по схеме; ошибка называет файл и номер строки.
"""

import argparse
import hashlib
import json
import sys
from pathlib import Path

from pydantic import ValidationError
from viadook_contracts.analysis_signals import Assessment, SignalRecord

from viadook_processing.experimental.pipeline import build_assessment

ASSESSMENT_FILE = "assessment.json"


class InputError(Exception):
    pass


def read_records(analysis_dir: Path) -> list[SignalRecord]:
    records: list[SignalRecord] = []
    for path in sorted(analysis_dir.glob("*.jsonl")):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if not line.strip():
                continue
            try:
                records.append(SignalRecord.model_validate_json(line))
            except ValidationError as error:
                raise InputError(f"{path.name}:{number}: {error.errors()[0]['msg']}") from error
    return records


def build_in_directory(root: Path, consent: bool | None = None) -> Assessment:
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        raise InputError(f"{manifest_path} not found")
    raw = manifest_path.read_bytes()
    manifest = json.loads(raw)
    analysis_dir = root / "analysis"
    records = read_records(analysis_dir) if analysis_dir.is_dir() else []
    known = {t["id"] for t in manifest["tracks"]}
    unknown = sorted({r.track_id for r in records} - known)
    if unknown:
        raise InputError(f"unknown track_id in analysis files: {', '.join(unknown)}")
    assessment = build_assessment(
        manifest, records, manifest_sha256=hashlib.sha256(raw).hexdigest(), analysis_consent=consent
    )
    analysis_dir.mkdir(exist_ok=True)
    (analysis_dir / ASSESSMENT_FILE).write_text(
        json.dumps(assessment.model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return assessment


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--consent", choices=["yes", "no"], help="было ли согласие респондента на анализ")
    args = parser.parse_args(argv)
    consent = None if args.consent is None else args.consent == "yes"
    try:
        assessment = build_in_directory(args.directory, consent)
    except InputError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(
        f"{len(assessment.windows)} windows, {len(assessment.episodes)} episodes, "
        f"observed {assessment.summary.coverage.observed_ratio:.0%}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
