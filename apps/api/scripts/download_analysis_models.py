"""Скачивает веса моделей для анализа записей (docs/architecture/ANALYSIS_FORMAT.md §6) в каталог моделей.

    cd apps/api && uv run --extra analysis python scripts/download_analysis_models.py [каталог] [--whisper small]

Каталог по умолчанию — `UX_ANALYSIS_MODELS_DIR` или `../../infra/data/models`. Что скачивается:
* `face_landmarker.task` — MediaPipe Face Landmarker (float16), с storage.googleapis.com/mediapipe-models;
* `whisper-<имя>/` — faster-whisper (CTranslate2) модель Systran/faster-whisper-<имя>, MIT, с huggingface.co.
Лицензию весов проверьте по docs/LICENSES.md перед использованием.
"""

import argparse
import os
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

FACE_URL = (
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
)


def download_face(models_dir: Path) -> None:
    target = models_dir / "face_landmarker.task"
    if target.is_file():
        print(f"уже есть: {target}")
        return
    with tempfile.NamedTemporaryFile(dir=models_dir, delete=False) as tmp:
        with urllib.request.urlopen(FACE_URL, timeout=60) as response:  # noqa: S310 - адрес зафиксирован выше
            shutil.copyfileobj(response, tmp)
    os.replace(tmp.name, target)
    print(f"скачано: {target} ({target.stat().st_size // 1024} КБ)")


def download_whisper(models_dir: Path, name: str) -> None:
    from huggingface_hub import snapshot_download

    target = models_dir / f"whisper-{name}"
    if (target / "model.bin").is_file():
        print(f"уже есть: {target}")
        return
    snapshot_download(repo_id=f"Systran/faster-whisper-{name}", local_dir=target)
    print(f"скачано: {target}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("models_dir", nargs="?", type=Path)
    parser.add_argument("--whisper", default=os.environ.get("UX_ANALYSIS_WHISPER_MODEL", "small"))
    parser.add_argument("--skip-face", action="store_true")
    parser.add_argument("--skip-whisper", action="store_true")
    args = parser.parse_args()
    models_dir = args.models_dir or Path(os.environ.get("UX_ANALYSIS_MODELS_DIR", "../../infra/data/models"))
    models_dir.mkdir(parents=True, exist_ok=True)
    if not args.skip_face:
        download_face(models_dir)
    if not args.skip_whisper:
        download_whisper(models_dir, args.whisper)
    return 0


if __name__ == "__main__":
    sys.exit(main())
