"""Replace this pure function to install another algorithm; no service, database or S3 imports."""

import hashlib
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from viadook_processing.experimental.runner import JobSpec, run_job


def process(
    manifest: dict[str, Any],
    paths: dict[str, str],
    options: dict[str, Any],
    output_dir: Path,
    progress: Callable[[dict[str, Any]], None],
    *,
    analysis_consent: bool,
    ffmpeg: str = "ffmpeg",
    models_dir: str = "models",
    whisper_model: str = "small",
    cpu_threads: int = 4,
) -> None:
    """Experimental collage of independent modules, not a validated emotion assessment."""
    raw = json.dumps(manifest, sort_keys=True, ensure_ascii=False).encode()
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "input-manifest.json").write_bytes(raw)
    # Keep marks export available without depending on interview service helpers.
    import csv

    with (output_dir / "marks.csv").open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\r\n")
        columns = ["id", "kind", "stage", "label", "comment", "start_ms", "end_ms", "offset_ms", "duration_ms"]
        writer.writerow(columns)
        for mark in manifest.get("marks", []):
            writer.writerow([mark.get(column) if mark.get(column) is not None else "" for column in columns])
    run_job(
        JobSpec(
            manifest=manifest,
            paths=paths,
            out_dir=str(output_dir),
            ffmpeg=ffmpeg,
            models_dir=models_dir,
            whisper_model=whisper_model,
            cpu_threads=cpu_threads,
            language=options.get("language", "ru"),
            transcribe_enabled=bool(options.get("transcript", True)),
            face_enabled=bool(options.get("face", True)) and analysis_consent,
            consent=analysis_consent,
            vad=options.get("vad", "auto"),
            manifest_sha256=hashlib.sha256(raw).hexdigest(),
        ),
        progress,
    )
