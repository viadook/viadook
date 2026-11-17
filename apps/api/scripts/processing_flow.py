"""Manual processing over real HTTP/SSE and S3. Requires a finished interview with tracks.

    uv run python scripts/processing_flow.py <interview-uuid>

Only status change events trigger GET requests; there is no interval-based progress polling.
"""

import argparse
import asyncio
import io
import os
import uuid
import zipfile

import httpx
from viadook_contracts.analysis_report import InsightReport


async def run(args: argparse.Namespace) -> None:
    async with httpx.AsyncClient(base_url=args.api, timeout=httpx.Timeout(30, read=None), trust_env=False) as client:
        login = await client.post("/auth/login", json={"email": args.email, "password": args.password})
        login.raise_for_status()
        client.headers["X-CSRF-Token"] = login.json()["csrf_token"]
        path = f"/interviews/{args.interview}/analysis"
        async with asyncio.timeout(args.timeout), client.stream("GET", f"{path}/events") as response:
            response.raise_for_status()
            assert "text/event-stream" in response.headers["content-type"]
            started = await client.post(path, json={"confirm_consent": True, "transcript": False, "face": False})
            started.raise_for_status()
            job_id = started.json()["run"]["id"]
            print(f"job {job_id}: accepted", flush=True)
            event = ""
            seen = set()
            async for line in response.aiter_lines():
                if line.startswith("event:"):
                    event = line.removeprefix("event:").strip()
                elif not line and event == "changed":
                    event = ""
                    status_response = await client.get(path)
                    status_response.raise_for_status()
                    job = status_response.json()["run"]
                    if job is None or job["id"] != job_id:
                        continue
                    state = job["status"], job["phase"], job["progress"]
                    if state not in seen:
                        print(f"event: {state}", flush=True)
                        seen.add(state)
                    if job["status"] == "failed":
                        raise RuntimeError(f"processing failed: {job['error_code']}")
                    if job["status"] == "done":
                        break
            else:
                raise RuntimeError("SSE ended before completion")
        report_response = await client.get(f"{path}/report")
        report_response.raise_for_status()
        report = InsightReport.model_validate(report_response.json())
        assert report.interview_id == str(args.interview)
        manifest_response = await client.get(f"/interviews/{args.interview}/manifest.json")
        manifest_response.raise_for_status()
        manifest = manifest_response.json()
        assert manifest["analysis"]["status"] == "done"
        assert "report.json" in manifest["analysis"]["files"]
        track_id = next(track["id"] for track in manifest["tracks"] if track.get("size_bytes", 0) > 0)
        ranged = await client.get(
            f"/interviews/{args.interview}/files/{track_id}", headers={"Range": "bytes=0-15"}, follow_redirects=True
        )
        ranged.raise_for_status()
        assert ranged.status_code == 206 and len(ranged.content) == 16
        exported = await client.get(f"/interviews/{args.interview}/archive.zip")
        exported.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
            assert archive.read("analysis/marks.csv") == archive.read("marks.csv")
        print(f"PASS: SSE progress, validated report, S3 Range; modules: {len(report.modules)}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("interview", type=uuid.UUID)
    parser.add_argument("--api", default=os.getenv("API_URL", "http://localhost:8000/api/v1"))
    parser.add_argument("--email", default="researcher@demo.local")
    parser.add_argument("--password", default=os.getenv("DEMO_PASSWORD", "demo-password-1"))
    parser.add_argument("--timeout", type=int, default=300)
    asyncio.run(run(parser.parse_args()))


if __name__ == "__main__":
    main()
