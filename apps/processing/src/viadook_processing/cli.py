"""Run a local fixture with no API, database, queue or object storage."""

import argparse
import json
from pathlib import Path

from viadook_processing.experimental.runner import AnalysisError, error_detail
from viadook_processing.handler import process


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", type=Path, help="JSON: manifest, paths, output_dir, options, analysis_consent")
    args = parser.parse_args()
    data = json.loads(args.job.read_text(encoding="utf-8"))
    try:
        process(
            manifest=data["manifest"],
            paths=data.get("paths", {}),
            options=data.get("options", {}),
            output_dir=Path(data["output_dir"]),
            analysis_consent=bool(data.get("analysis_consent", False)),
            progress=lambda event: print(json.dumps(event), flush=True),
            **data.get("runtime", {}),
        )
    except AnalysisError as exc:
        print(json.dumps({"event": "error", "code": exc.code, "detail": exc.detail}), flush=True)
        return 1
    except Exception as exc:
        print(json.dumps({"event": "error", "code": "analysis_failed", "detail": error_detail(exc)}), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
