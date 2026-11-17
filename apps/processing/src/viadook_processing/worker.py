"""Notification-driven workers. Only active leases have timer-based maintenance."""

import asyncio
import contextlib
import json
import logging
import os
import signal
import subprocess
import sys
import tempfile
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import asyncpg
from viadook_contracts.analysis_report import InsightReport, Transcript
from viadook_contracts.jobs import InputBundle

from viadook_processing.config import Settings
from viadook_processing.objects import ObjectIntegrityError, Objects
from viadook_processing.store import Claim, LostLeaseError, Notifications, Store

log = logging.getLogger(__name__)


async def blocking[T](function: Callable[..., T], *args: Any) -> T:
    """Wait for the transfer thread on cancellation before its temporary directory is removed."""
    task = asyncio.create_task(asyncio.to_thread(function, *args))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        with contextlib.suppress(Exception):
            await task
        raise


class Worker:
    def __init__(self, store: Store, notifications: Notifications, objects: Objects, settings: Settings):
        self.store, self.notifications, self.objects, self.settings = store, notifications, objects, settings

    async def _heartbeat(self, claim: Claim) -> None:
        while True:
            await asyncio.sleep(self.settings.lease_seconds / 3)
            await self.store.heartbeat(claim)

    async def run_one(self, claim: Claim) -> None:
        heartbeat = asyncio.create_task(self._heartbeat(claim))
        job = asyncio.create_task(self._execute(claim))
        try:
            async with asyncio.timeout(self.settings.job_timeout_seconds):
                done, _ = await asyncio.wait({heartbeat, job}, return_when=asyncio.FIRST_COMPLETED)
                if heartbeat in done:
                    await heartbeat
                await job
        except asyncio.CancelledError:
            raise
        except LostLeaseError:
            log.warning("Lease lost for %s; dropping attempt %s", claim.request.job_id, claim.attempt_id)
        except Exception as exc:
            code = "timeout" if isinstance(exc, TimeoutError) else "processing_failed"
            if isinstance(exc, ObjectIntegrityError):
                code = "invalid_input_object"
            # Domain errors from the algorithm retain stable codes.
            if isinstance(exc, HandlerError):
                code = exc.code
            with contextlib.suppress(LostLeaseError):
                await self.store.update(
                    claim,
                    status="failed",
                    error_code=code,
                    error_detail=str(exc)[:600],
                    finished_at=datetime.now(UTC),
                )
            log.exception("Processing failed for %s", claim.request.job_id)
        finally:
            job.cancel()
            heartbeat.cancel()
            await asyncio.gather(job, heartbeat, return_exceptions=True)

    async def _execute(self, claim: Claim) -> None:
        with tempfile.TemporaryDirectory(prefix="viadook-processing-") as temp:
            root = Path(temp)
            bundle_path = root / "bundle.json"
            await blocking(self.objects.download, claim.request.input, bundle_path, self.settings.max_bundle_bytes)
            bundle = InputBundle.model_validate_json(await asyncio.to_thread(bundle_path.read_bytes))
            manifest = bundle.manifest
            if str(manifest.get("interview", {}).get("id")) != str(claim.request.interview_id):
                raise HandlerError("input_interview_mismatch")
            known = {str(track["id"]): track for track in manifest.get("tracks", [])}
            paths: dict[str, str] = {}
            for index, track in enumerate(bundle.tracks):
                if track.track_id not in known:
                    raise HandlerError("unknown_input_track")
                # File names never contain supplied ids or object key components.
                target = root / "tracks" / f"track-{index}.media"
                await blocking(self.objects.download, track.object, target)
                paths[track.track_id] = str(target)
            out = root / "out"
            spec = {
                "manifest": manifest,
                "paths": paths,
                "output_dir": str(out),
                "options": claim.request.parameters,
                "analysis_consent": bundle.analysis_consent,
                "runtime": {
                    "ffmpeg": self.settings.ffmpeg,
                    "models_dir": str(self.settings.models_dir.resolve()),
                    "whisper_model": self.settings.whisper_model,
                    "cpu_threads": self.settings.cpu_threads,
                },
            }
            job_file = root / "job.json"
            await asyncio.to_thread(job_file.write_text, json.dumps(spec), encoding="utf-8")
            await self._process(claim, job_file, root / "stderr.log")
            report = InsightReport.model_validate_json(await asyncio.to_thread((out / "report.json").read_bytes))
            if report.interview_id != str(claim.request.interview_id):
                raise HandlerError("output_interview_mismatch")
            if (out / "transcript.json").exists():
                transcript = Transcript.model_validate_json(
                    await asyncio.to_thread((out / "transcript.json").read_bytes)
                )
                if transcript.interview_id != report.interview_id:
                    raise HandlerError("output_interview_mismatch")
            await self.store.update(claim, phase="publish", progress=1.0)
            result_files = []
            output_paths = await asyncio.to_thread(lambda: sorted(p for p in out.iterdir() if p.is_file()))
            for path in output_paths:
                await self.store.heartbeat(claim)
                key = f"{claim.request.output_prefix}/attempt-{claim.attempt}/{path.name}"
                result_files.append(await blocking(self.objects.upload, path, key))
            await self.store.update(
                claim,
                status="done",
                phase="done",
                progress=1.0,
                files=result_files,
                modules=[module.model_dump() for module in report.modules],
                pipeline_version=report.provenance.pipeline_version,
                finished_at=datetime.now(UTC),
            )

    async def _process(self, claim: Claim, job: Path, stderr: Path) -> None:
        with stderr.open("wb") as error_log:
            proc = await asyncio.create_subprocess_exec(
                sys.executable,
                "-m",
                "viadook_processing.cli",
                str(job),
                stdout=asyncio.subprocess.PIPE,
                stderr=error_log,
                start_new_session=os.name != "nt",
            )
            try:
                assert proc.stdout is not None
                failure = None
                async for line in proc.stdout:
                    event = json.loads(line)
                    if event.get("event") == "error":
                        failure = HandlerError(event.get("code", "analysis_crashed"), event.get("detail", ""))
                    if event.get("event") == "progress":
                        await self.store.update(
                            claim,
                            phase=event.get("phase"),
                            progress=float(event.get("fraction", 0)),
                        )
                code = await proc.wait()
                if code != 0:
                    raise failure or HandlerError("analysis_crashed", f"exit {code}")
            finally:
                if os.name != "nt":
                    # The parent may already have exited while FFmpeg descendants still own the group.
                    with contextlib.suppress(ProcessLookupError):
                        os.killpg(proc.pid, signal.SIGKILL)
                elif proc.returncode is None:
                    killer = await asyncio.create_subprocess_exec(
                        "taskkill",
                        "/PID",
                        str(proc.pid),
                        "/T",
                        "/F",
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    await killer.wait()
                await proc.wait()

    async def serve(self) -> None:
        backoff = 1
        while True:
            try:
                await self._serve()
            except (OSError, TimeoutError, asyncpg.PostgresError, asyncpg.InterfaceError):
                # Database restarts must not leave an otherwise healthy HTTP process without a worker.
                log.exception("Processing worker reconnecting to database")
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 30)

    async def _serve(self) -> None:
        async with self.notifications.subscribe() as wake:
            while True:
                # Clear before querying: NOTIFY between the read and wait stays set.
                wake.clear()
                await self.store.recover()
                claim = await self.store.claim()
                if claim is not None:
                    await self.run_one(claim)
                    continue
                delay = await self.store.next_lease_delay()
                if delay is None:
                    await wake.wait()
                else:
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(wake.wait(), timeout=delay)


class HandlerError(Exception):
    def __init__(self, code: str, detail: str = ""):
        self.code = code
        super().__init__(detail or code)
