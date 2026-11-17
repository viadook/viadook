"""Обработчик экспериментального прототипа анализа: python -m app.workers.analysis.

Набор модулей нужен для проверки взаимодействия компонентов, а не для достоверной оценки эмоций или затруднений.
Запускается отдельно от API, забирает задания из PostgreSQL по одному и считает каждое дочерним процессом.
Воркер отмечает «жив» (`heartbeat_at`): если его остановили посреди расчёта, при следующем проходе запуск
возвращается в очередь (до `analysis_max_attempts` раз) или завершается ошибкой `interrupted`.
"""

import asyncio
import contextlib
import hashlib
import json
import logging
import os
import queue
import signal
import subprocess
import sys
import tempfile
import threading
import uuid
from collections.abc import Awaitable
from datetime import timedelta
from pathlib import Path
from typing import Any, NamedTuple

from sqlalchemy import select, update

from app.analysis.runner import JobSpec
from app.core.clock import utcnow
from app.core.config import Settings, get_settings
from app.core.db import get_engine, get_sessionmaker
from app.models import AnalysisRun, Interview
from app.models.enums import AnalysisStatus
from app.services import media_tools, results
from app.storage import get_storage
from app.storage.base import StorageBackend
from app.storage.files import materialize_to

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
        options = run.options
        consent_at = run.consent_confirmed_at
    paths: dict[str, str] = {}
    for seg in data.segments:
        if not seg.storage_key or seg.id not in primary:
            continue
        target = work / "tracks" / (str(seg.id) + Path(seg.storage_key).suffix)
        local = await asyncio.to_thread(materialize_to, storage, seg.storage_key, target)
        if local is not None:
            paths[str(seg.id)] = str(local)
    manifest["analysis"] = {**manifest["analysis"], "status": "not_run", "run_id": None, "files": []}
    out = work / "out"
    out.mkdir(parents=True, exist_ok=True)
    raw_manifest = json.dumps(manifest, sort_keys=True, ensure_ascii=False).encode("utf-8")
    (out / "input-manifest.json").write_bytes(raw_manifest)
    (out / "marks.csv").write_text(results.marks_csv(data), encoding="utf-8")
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
        "manifest_sha256": hashlib.sha256(raw_manifest).hexdigest(),
    }
    job = work / "job.json"
    job.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
    JobSpec.load(job)  # поля совпадают с тем, что ждёт процесс анализа
    return job


async def _with_heartbeat[T](run_id: uuid.UUID, attempt: int | None, operation: Awaitable[T], phase: str) -> T:
    """Поддерживает аренду задания во время долгих операций S3 и дожидается их при остановке."""
    task = asyncio.ensure_future(operation)
    try:
        while True:
            done, _ = await asyncio.wait({task}, timeout=1.0)
            if done:
                return await task
            try:
                await _update(run_id, attempt=attempt, heartbeat_at=utcnow(), phase=phase)
            except LostRunError:
                if task.done():
                    return await task
                raise
    finally:
        if not task.done():
            # to_thread нельзя оборвать: ждём завершения чтения до удаления временной папки.
            with contextlib.suppress(Exception):
                await asyncio.shield(task)


async def _prepare_active(
    run_id: uuid.UUID, settings: Settings, storage: StorageBackend, work: Path, attempt: int | None
) -> Path:
    return await _with_heartbeat(run_id, attempt, _prepare(run_id, settings, storage, work), "prepare")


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
            job = await _prepare_active(run_id, settings, storage, work, attempt)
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
            # Остановка воркера или сбой записи прогресса: процесс убираем (запуск вернётся в очередь по таймауту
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
        await _with_heartbeat(run_id, attempt, _store(run_id, work / "out", storage, attempt), "publish")


async def _store(run_id: uuid.UUID, out: Path, storage: StorageBackend, attempt: int | None = None) -> None:
    # Каждая попытка имеет собственные ключи: утративший аренду обработчик не перезапишет новый результат.
    await _update(run_id, attempt=attempt, heartbeat_at=utcnow())
    async with get_sessionmaker()() as s:
        run = await s.get(AnalysisRun, run_id)
        assert run is not None
        interview_id = run.interview_id
        output_attempt = attempt if attempt is not None else run.attempts
    files: list[dict[str, Any]] = []
    for path in await asyncio.to_thread(lambda: sorted(p for p in out.iterdir() if p.is_file())):
        await _update(run_id, attempt=attempt, heartbeat_at=utcnow())
        key = f"interviews/{interview_id}/analysis/{run_id}/attempt-{output_attempt}/{path.name}"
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


async def serve(stop: asyncio.Event) -> None:
    """Жизненный цикл отдельного сервиса: остановить дочерний расчёт до закрытия соединений БД."""
    task = asyncio.create_task(_loop(), name="analysis")
    log.info("Experimental analysis worker started; polling every %s seconds", get_settings().analysis_poll_seconds)
    try:
        await stop.wait()
    finally:
        task.cancel()
        try:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        finally:
            await get_engine().dispose()
        log.info("Experimental analysis worker stopped")


async def _main() -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    # signal.signal работает и в Windows, где loop.add_signal_handler недоступен.
    previous = {
        sig: signal.signal(sig, lambda *_: loop.call_soon_threadsafe(stop.set))
        for sig in (signal.SIGINT, signal.SIGTERM)
    }
    try:
        await serve(stop)
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    asyncio.run(_main())
