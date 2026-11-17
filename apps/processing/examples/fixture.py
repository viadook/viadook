"""Create synthetic audio and an offline job; contains no participant data."""

import json
import math
import struct
import sys
import wave
from pathlib import Path

root = Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=True)
audio = root / "microphone.wav"
with wave.open(str(audio), "wb") as stream:
    stream.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
    stream.writeframes(
        b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 220 * n / 16000))) for n in range(160000))
    )
manifest = {
    "schema_version": 3,
    "interview": {"id": "00000000-0000-0000-0000-000000000001", "duration_ms": 10000},
    "tracks": [
        {
            "id": "mic",
            "role": "respondent",
            "source": "microphone",
            "primary": True,
            "offset_ms": 0,
            "duration_ms": 10000,
            "end_offset_ms": 10000,
        }
    ],
    "marks": [],
    "pauses": [],
    "stage_timeline": [],
}
job = {
    "manifest": manifest,
    "paths": {"mic": str(audio)},
    "output_dir": str(root / "output"),
    "options": {"transcript": False, "face": False, "vad": "energy"},
    "analysis_consent": True,
}
(root / "job.json").write_text(json.dumps(job, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(root / "job.json")
