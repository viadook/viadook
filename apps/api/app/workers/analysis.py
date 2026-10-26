"""Фоновый анализ записей: берёт запуск из очереди, считает его отдельным процессом, складывает файлы в хранилище.

Одна задача за раз (анализ нагружает процессор). Процесс работает отдельно, чтобы его падение или нехватка памяти не
затронули API; прогресс приходит строками JSON из stdout. Воркер раз в несколько секунд отмечает «жив» (`heartbeat_at`):
если процесс API остановили посреди анализа, запись остаётся «идёт» без сигнала, и при следующем проходе запуск
возвращается в очередь (до `analysis_max_attempts` раз) или завершается ошибкой `interrupted`.
"""

import asyncio
import contextlib
import hashlib
import json
import logging
import os
import queue
import subprocess
import sys
import tempfile
import threading
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any, NamedTuple

from sqlalchemy import select, update

from app.analysis.runner import JobSpec
from app.core.clock import utcnow
from app.core.config import Settings, get_settings
from app.core.db import get_sessionmaker
from app.models import AnalysisRun, Interview
from app.models.enums import AnalysisStatus
from app.services import media_tools, results
from app.storage import get_storage
from app.storage.base import StorageBackend

log = logging.getLogger(__name__)
API_DIR = Path(__file__).resolve().parents[2]
RESULT_FILES = ("report.json", "transcript.json")


class LostRunError(Exception):
    """Запуск уже не принадлежит этому воркеру: завис дольше срока, его вернули в очередь и взял другой воркер."""


class Claim(NamedTuple):
    run_id: uuid.UUID
    attempt: int  # номер попытки на момент взятия: запись результата допустима, только пока он совпадает с БД


async def claim_next() -> Claim | None:
    """Берёт самый старый запуск из очереди; несколько воркеров не возьмут один и тот же (SKIP LOCKED)."""
    async with get_sessionmaker()() as s, s.begin():
        run = await s.scalar(
            select(AnalysisRun)
            .where(AnalysisRun.status == AnalysisStatus.QUEUED)
            .order_by(AnalysisRun.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if run is None:
            return None
        now = utcnow()
        run.status, run.started_at, run.heartbeat_at = AnalysisStatus.RUNNING, now, now
        run.attempts += 1
        run.phase, run.progress = None, 0.0
        return Claim(run.id, run.attempts)


async def requeue_stale(settings: Settings) -> int:
    """Оборванные запуски: вернуть в очередь или закрыть ошибкой. -> сколько затронуто."""
    cutoff = utcnow() - timedelta(seconds=settings.analysis_stale_seconds)
    async with get_sessionmaker()() as s, s.begin():
        stale = (
            await s.scalars(
                select(AnalysisRun)
                .where(AnalysisRun.status == AnalysisStatus.RUNNING, AnalysisRun.heartbeat_at < cutoff)
                .with_for_update(skip_locked=True)
            )
        ).all()
        for run in stale:
            if run.attempts < settings.analysis_max_attempts:
                run.status = AnalysisStatus.QUEUED
            else:
                run.status, run.error_code, run.finished_at = AnalysisStatus.FAILED, "interrupted", utcnow()
        return len(stale)


async def _prepare(run_id: uuid.UUID, settings: Settings, storage: StorageBackend, work: Path) -> Path:
    """job.json: манифест интервью и пути к основным дорожкам (пути берутся из БД, не из запроса)."""
    async with get_sessionmaker()() as s:
        run = await s.get(AnalysisRun, run_id)
        assert run is not None
        interview = await s.get(Interview, run.interview_id)
        assert interview is not None
        data = await results.collect(s, interview)
        manifest = results.build_manifest(data)
        primary = results.primary_ids(data)
        paths: dict[str, str] = {}
        for seg in data.segments:
            local = storage.local_path(seg.storage_key) if seg.storage_key and seg.id in primary else None
            if local is not None and local.is_file():
                paths[str(seg.id)] = str(local)
        options = run.options
        consent_at = run.consent_confirmed_at
    manifest["analysis"] = {**manifest["analysis"], "status": "not_run", "run_id": None, "files": []}
    spec = {
        "manifest": manifest,
        "paths": paths,
        "out_dir": str(work / "out"),
        "ffmpeg": media_tools.ffmpeg_path(settings.ffmpeg_path) or settings.ffmpeg_path,
        "models_dir": str(settings.analysis_models_dir.resolve()),
        "language": options.get("language") or settings.analysis_language,
        "whisper_model": settings.analysis_whisper_model,
        "transcribe_enabled": bool(options.get("transcript", True)),
        "face_enabled": bool(options.get("face", True)),
        "consent": consent_at is not None,
        "cpu_threads": settings.analysis_cpu_threads,
        "vad": settings.analysis_vad,
        "manifest_sha256": hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest(),
    }
    job = work / "job.json"
    job.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
    JobSpec.load(job)  # поля совпадают с тем, что ждёт процесс анализа
    return job


def _run_process(job: Path, events: "queue.Queue[dict[str, Any] | None]", cancel: threading.Event, timeout: float):
    """Поток: запускает процесс анализа и кладёт его события в очередь (None в конце).

    -> (код выхода, хвост stderr, прервано ли по времени)
    """
    stderr_path = job.with_name("stderr.log")
    with stderr_path.open("wb") as err:
        proc = subprocess.Popen(  # noqa: S603
            [sys.executable, "-m", "app.analysis.runner", str(job)],
            cwd=API_DIR,
            stdout=subprocess.PIPE,
            stderr=err,
            text=True,
            encoding="utf-8",
            errors="replace",
            env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"},  # на Windows иначе кодировка консоли
        )
        timed_out = threading.Event()
        timer = threading.Timer(timeout, lambda: (timed_out.set(), proc.kill()))
        timer.start()
        stop = threading.Thread(target=lambda: (cancel.wait(), proc.kill()), daemon=True)
        stop.start()
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                try:
                    events.put(json.loads(line))
                except ValueError:
                    continue
            code = proc.wait()
        finally:
            timer.cancel()
            cancel.set()  # освобождает поток-сторож (убить уже завершённый процесс нельзя, но и не нужно)
            events.put(None)
    tail = stderr_path.read_text(encoding="utf-8", errors="replace")[-600:]
    return code, tail, timed_out.is_set()


async def _update(run_id: uuid.UUID, *, attempt: int | None = None, **values: Any) -> None:
    """Пишет поля запуска. С attempt — только пока запуск идёт и это его попытка, иначе LostRunError."""
    condition = [AnalysisRun.id == run_id]
    if attempt is not None:
        condition += [AnalysisRun.status == AnalysisStatus.RUNNING, AnalysisRun.attempts == attempt]
    async with get_sessionmaker()() as s, s.begin():
        result = await s.execute(update(AnalysisRun).where(*condition).values(**values))
        if attempt is not None and result.rowcount == 0:  # pyright: ignore[reportAttributeAccessIssue]
            raise LostRunError(str(run_id))


async def _fail(run_id: uuid.UUID, code: str, detail: str | None = None, *, attempt: int | None = None) -> None:
    log.warning("analysis %s failed: %s %s", run_id, code, detail or "")
    await _update(
        run_id,
        attempt=attempt,
        status=AnalysisStatus.FAILED,
        error_code=code,
        error_detail=(detail or "")[:600],
        finished_at=utcnow(),
    )


async def run_one(
    run_id: uuid.UUID,
    settings: Settings | None = None,
    storage: StorageBackend | None = None,
    attempt: int | None = None,
) -> None:
    settings, storage = settings or get_settings(), storage or get_storage()
    with tempfile.TemporaryDirectory(prefix="analysis-") as tmp:
        work = Path(tmp)
        try:
            job = await _prepare(run_id, settings, storage, work)
        except Exception as exc:
            log.exception("analysis prepare failed")
            await _fail(run_id, "prepare_failed", f"{type(exc).__name__}: {exc}", attempt=attempt)
            return
        events: queue.Queue[dict[str, Any] | None] = queue.Queue()
        cancel = threading.Event()
        loop = asyncio.get_running_loop()
        process = loop.run_in_executor(
            None, _run_process, job, events, cancel, float(settings.analysis_timeout_seconds)
        )
        terminal: dict[str, Any] | None = None
        try:
            finished = False
            while not finished:
                await asyncio.sleep(1.0)
                progress: dict[str, Any] | None = None
                while True:
                    try:
                        event = events.get_nowait()
                    except queue.Empty:
                        break
                    if event is None:
                        finished = True
                        break
                    if event.get("event") == "progress":
                        progress = event
                    elif event.get("event") in {"done", "error"}:
                        terminal = event
                values: dict[str, Any] = {"heartbeat_at": utcnow()}
                if progress is not None:
                    values |= {"phase": progress.get("phase"), "progress": float(progress.get("fraction", 0.0))}
                await _update(run_id, attempt=attempt, **values)
        except BaseException:
            # Остановка API или сбой записи прогресса: процесс убираем (запуск вернётся в очередь по таймауту сигнала
            # или будет закрыт ошибкой) и ждём поток, иначе временная папка удалится из-под работающего процесса.
            cancel.set()
            with contextlib.suppress(BaseException):
                await process
            raise
        code, stderr_tail, timed_out = await process
        # Таймер мог сработать в ту же секунду, когда процесс сам успешно завершился: это не таймаут.
        if timed_out and code != 0:
            await _fail(run_id, "timeout", attempt=attempt)
            return
        if code != 0 or terminal is None or terminal.get("event") != "done":
            if terminal is not None and terminal.get("event") == "error":
                await _fail(
                    run_id, str(terminal.get("code") or "analysis_failed"), terminal.get("detail"), attempt=attempt
                )
            else:
                await _fail(run_id, "analysis_crashed", f"exit {code}: {stderr_tail}", attempt=attempt)
            return
        await _store(run_id, work / "out", storage, attempt)


async def _store(run_id: uuid.UUID, out: Path, storage: StorageBackend, attempt: int | None = None) -> None:
    # Файлы пишутся под тем же ключом при любой попытке: убеждаемся, что запуск наш, и только потом пишем (правило 11)
    await _update(run_id, attempt=attempt, heartbeat_at=utcnow())
    async with get_sessionmaker()() as s:
        run = await s.get(AnalysisRun, run_id)
        assert run is not None
        interview_id = run.interview_id
    files: list[dict[str, Any]] = []
    for path in await asyncio.to_thread(lambda: sorted(p for p in out.iterdir() if p.is_file())):
        key = f"interviews/{interview_id}/analysis/{run_id}/{path.name}"
        stored = await storage.write(key, await asyncio.to_thread(path.read_bytes))
        files.append({"name": path.name, "key": key, "size_bytes": stored.size_bytes})
    report = json.loads((out / "report.json").read_text(encoding="utf-8"))
    await _update(
        run_id,
        attempt=attempt,
        status=AnalysisStatus.DONE,
        phase="done",
        progress=1.0,
        files=files,
        modules=report.get("modules"),
        pipeline_version=report.get("provenance", {}).get("pipeline_version"),
        error_code=None,
        error_detail=None,
        finished_at=utcnow(),
    )


async def analysis_once(settings: Settings | None = None) -> bool:
    """Один проход: вернуть оборванные, взять запуск и выполнить. True — запуск был."""
    settings = settings or get_settings()
    await requeue_stale(settings)
    claim = await claim_next()
    if claim is None:
        return False
    try:
        await run_one(claim.run_id, settings, attempt=claim.attempt)
    except asyncio.CancelledError:
        raise
    except LostRunError:
        log.warning("analysis %s was taken over by another worker; dropping this attempt", claim.run_id)
    except Exception as exc:
        log.exception("analysis run crashed")
        try:
            await _fail(claim.run_id, "analysis_crashed", f"{type(exc).__name__}: {exc}", attempt=claim.attempt)
        except LostRunError:
            log.warning("analysis %s was taken over by another worker", claim.run_id)
    return True


async def _loop() -> None:
    settings = get_settings()
    while True:
        try:
            worked = await analysis_once(settings)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("analysis worker pass failed")
            worked = False
        if not worked:
            await asyncio.sleep(settings.analysis_poll_seconds)


def start_analysis_worker() -> asyncio.Task | None:
    if not get_settings().analysis_worker_enabled:
        return None
    return asyncio.create_task(_loop(), name="analysis")


async def stop_analysis_worker(task: asyncio.Task | None) -> None:
    if task is None:
        return
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass
