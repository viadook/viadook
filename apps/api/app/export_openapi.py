"""Выгрузка OpenAPI в apps/api/openapi.json — вход для генерации TypeScript-клиента (`make api-client`)."""

import json
from pathlib import Path

from app.main import app

OUT = Path(__file__).resolve().parents[1] / "openapi.json"

if __name__ == "__main__":
    OUT.write_text(json.dumps(app.openapi(), ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"written {OUT}")
