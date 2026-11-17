# pyright: reportOptionalMemberAccess=false
"""Анализ записей: права и изоляция, жизненный цикл запуска, воркер, выдача отчёта, манифест и архив."""

import asyncio
import io
import json
import uuid
import zipfile
from datetime import timedelta

import numpy as np
import pytest
from sqlalchemy import update

from app.analysis import insights
from app.core.clock import utcnow
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.models import AnalysisRun, Interview, RecordingSegment
from app.models.enums import InterviewStatus, Role, SegmentStatus, Source, TrackKind
from app.services import media_tools
from app.storage import get_storage
from app.workers import analysis as worker
from tests.factories import grant_client
from tests.test_insights import RATE, _encode, _harmonic, _scenario, _write_wav

needs_ffmpeg = pytest.mark.skipif(media_tools.ffmpeg_path("ffmpeg") is None, reason="ffmpeg не установлен")
CONSENT = {"confirm_consent": True, "transcript": False, "face": False}


@pytest.fixture
async def lead(make_account, login):
    account = await make_account("lead@example.com", Role.RESEARCHER)
    return account, await login(account)


async def finish(seeded) -> None:
    now = utcnow()
    async with get_sessionmaker()() as s, s.begin():
        await s.execute(
            update(Interview)
            .where(Interview.id == seeded.interview_id)
            .values(status=InterviewStatus.FINISHED, started_at=now - timedelta(seconds=100), ended_at=now)
        )


async def add_track(seeded, source=Source.MICROPHONE, *, role="respondent", key="interviews/x/mic-1.webm") -> uuid.UUID:
    """Готовая дорожка на всё интервью (после `finish`): начало и конец совпадают с интервью, сдвиг нулевой."""
    async with get_sessionmaker()() as s, s.begin():
        interview = await s.get(Interview, seeded.interview_id)
        segment = RecordingSegment(
            workspace_id=interview.workspace_id,
            interview_id=interview.id,
            device_key="computer",
            role=role,
            source=source,
            kind=TrackKind.AUDIO if source == Source.MICROPHONE else TrackKind.VIDEO,
            segment_no=1,
            storage_key=key,
            mime_type="audio/webm",
            status=SegmentStatus.COMPLETED,
            started_at=interview.started_at,
            ended_at=interview.ended_at,
            duration_ms=100_000,
            size_bytes=1000,
        )
        s.add(segment)
        await s.flush()
        return segment.id


async def analysed(lead, seed_interview, storage_dir):
    """Завершённое интервью с одной дорожкой респондента и поставленным в очередь запуском."""
    account, client = lead
    seeded = await seed_interview(account, status=InterviewStatus.FINISHED)
    await finish(seeded)
    await add_track(seeded)
    return account, client, seeded


def fake_process(report_json: str, *, code: int = 0, terminal: dict | None = None):
    """Подмена процесса анализа: пишет файлы в out_dir из job.json и сообщает события."""

    def run(job, events, cancel, timeout):
        spec = json.loads(job.read_text(encoding="utf-8"))
        out = job.parent / "out"
        out.mkdir(exist_ok=True)
        if code == 0:
            (out / "report.json").write_text(report_json, encoding="utf-8")
            (out / "signals-voice.jsonl").write_text('{"x":1}\n', encoding="utf-8")
        events.put({"event": "progress", "phase": "audio", "fraction": 0.5})
        events.put(terminal or ({"event": "done"} if code == 0 else {"event": "error", "code": "no_usable_tracks"}))
        events.put(None)
        assert spec["consent"] is True and spec["manifest"]["interview"]["id"]
        return code, "", False

    return run


REPORT = insights.build_report(_scenario()).model_dump_json()


# ---------- права и изоляция


async def test_requires_login(anon):
    c = anon()
    iid = uuid.uuid4()
    for method, path in (
        ("get", f"/interviews/{iid}/analysis"),
        ("post", f"/interviews/{iid}/analysis"),
        ("get", f"/interviews/{iid}/analysis/report"),
        ("get", f"/interviews/{iid}/analysis/transcript"),
        ("post", f"/interviews/{iid}/analysis/{uuid.uuid4()}/archive"),
    ):
        assert (await getattr(c, method)(path)).status_code in {401, 403}, path


async def test_other_workspace_and_other_client_get_404(lead, make_account, login, seed_interview, storage_dir):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    stranger = await login(await make_account("stranger@example.com", Role.ADMIN))  # другое пространство
    teammate_account = await make_account("mate@example.com", Role.RESEARCHER, workspace_id=account.workspace_id)
    teammate = await login(teammate_account)  # то же пространство, но не в команде клиента
    base = f"/interviews/{seeded.interview_id}/analysis"
    for other in (stranger, teammate):
        assert (await other.get(base)).status_code == 404
        assert (await other.post(base, json=CONSENT)).status_code == 404
        assert (await other.get(f"{base}/report")).status_code == 404
        assert (await other.get(f"{base}/transcript")).status_code == 404
    assert (await stranger.post(f"{base}/{uuid.uuid4()}/archive")).status_code == 404
    assert (await teammate.post(f"{base}/{uuid.uuid4()}/archive")).status_code == 403  # роль проверяется первой
    await grant_client(teammate_account, seeded.client_id)
    assert (await teammate.get(base)).status_code == 200


async def test_only_admin_archives(lead, make_account, login, seed_interview, storage_dir, monkeypatch):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    monkeypatch.setattr(worker, "_run_process", fake_process(REPORT))
    base = f"/interviews/{seeded.interview_id}/analysis"
    assert (await client.post(base, json=CONSENT)).status_code == 202
    assert await worker.analysis_once()
    run_id = (await client.get(base)).json()["run"]["id"]
    assert (await client.post(f"{base}/{run_id}/archive")).status_code == 403
    admin = await login(await make_account("admin@example.com", Role.ADMIN, workspace_id=account.workspace_id))
    archived = await admin.post(f"{base}/{run_id}/archive")
    assert archived.status_code == 200 and archived.json()["report_run_id"] is None
    assert (await client.get(f"{base}/report")).status_code == 404


# ---------- запуск


async def test_start_preconditions(lead, seed_interview, storage_dir):
    account, client = lead
    seeded = await seed_interview(account, status=InterviewStatus.RUNNING)
    base = f"/interviews/{seeded.interview_id}/analysis"
    status = (await client.get(base)).json()
    assert status["can_start"] is False and status["cannot_start_reason"] == "interview_not_finished"
    assert status["run"] is None and set(status["capabilities"]) == {"ffmpeg", "transcript", "face"}
    early = await client.post(base, json=CONSENT)
    assert early.status_code == 409 and early.json()["code"] == "interview_not_finished"

    await finish(seeded)
    empty = await client.post(base, json=CONSENT)
    assert empty.status_code == 409 and empty.json()["code"] == "no_tracks"

    await add_track(seeded)
    no_consent = await client.post(base, json={**CONSENT, "confirm_consent": False})
    assert no_consent.status_code == 422 and no_consent.json()["code"] == "consent_required"
    assert (await client.post(base, json={})).status_code == 422
    started = await client.post(base, json=CONSENT)
    assert started.status_code == 202
    body = started.json()
    assert body["run"]["status"] == "queued" and body["can_start"] is False
    assert body["cannot_start_reason"] == "analysis_in_progress"
    again = await client.post(base, json=CONSENT)
    assert again.status_code == 409 and again.json()["code"] == "analysis_in_progress"
    assert (await client.get(f"{base}/report")).json()["code"] == "analysis_not_found"


async def test_interviewer_track_alone_is_not_enough(lead, seed_interview, storage_dir):
    account, client = lead
    seeded = await seed_interview(account, status=InterviewStatus.FINISHED)
    await finish(seeded)
    await add_track(seeded, role="interviewer")
    response = await client.post(f"/interviews/{seeded.interview_id}/analysis", json=CONSENT)
    assert response.status_code == 409 and response.json()["code"] == "no_tracks"


# ---------- воркер


async def test_worker_stores_results_and_they_reach_manifest_and_archive(
    lead, seed_interview, storage_dir, monkeypatch
):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    monkeypatch.setattr(worker, "_run_process", fake_process(REPORT))
    base = f"/interviews/{seeded.interview_id}/analysis"
    assert (await client.post(base, json=CONSENT)).status_code == 202
    assert await worker.analysis_once() is True
    assert await worker.analysis_once() is False  # очередь пуста

    status = (await client.get(base)).json()
    run = status["run"]
    assert run["status"] == "done" and run["progress"] == 1.0 and run["finished_at"]
    assert status["report_run_id"] == run["id"] and status["can_start"] is True
    assert run["modules"] is not None and run["pipeline_version"]

    report = (await client.get(f"{base}/report")).json()
    assert report["interview_id"] == json.loads(REPORT)["interview_id"] and report["stages"]
    assert (await client.get(f"{base}/transcript")).json()["code"] == "transcript_not_found"  # модуль не отрабатывал

    key = f"interviews/{seeded.interview_id}/analysis/{run['id']}/attempt-1/report.json"
    assert get_storage().local_path(key).is_file()

    manifest = json.loads((await client.get(f"/interviews/{seeded.interview_id}/manifest.json")).text)
    assert manifest["analysis"]["status"] == "done" and manifest["analysis"]["run_id"] == run["id"]
    assert manifest["analysis"]["files"] == ["input-manifest.json", "marks.csv", "report.json", "signals-voice.jsonl"]

    archive = await client.get(f"/interviews/{seeded.interview_id}/archive.zip")
    names = zipfile.ZipFile(io.BytesIO(archive.content)).namelist()
    assert {"analysis/report.json", "analysis/signals-voice.jsonl", "manifest.json"} <= set(names)


async def test_rerun_keeps_previous_report_until_new_one_is_done(lead, seed_interview, storage_dir, monkeypatch):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"
    monkeypatch.setattr(worker, "_run_process", fake_process(REPORT))
    await client.post(base, json=CONSENT)
    await worker.analysis_once()
    first = (await client.get(base)).json()["run"]["id"]

    await client.post(base, json=CONSENT)
    status = (await client.get(base)).json()
    assert status["run"]["status"] == "queued" and status["report_run_id"] == first
    assert (await client.get(f"{base}/report")).status_code == 200  # пока считается новый, виден прежний

    monkeypatch.setattr(worker, "_run_process", fake_process("", code=1))
    await worker.analysis_once()
    status = (await client.get(base)).json()
    assert status["run"]["status"] == "failed" and status["run"]["error_code"] == "no_usable_tracks"
    assert status["report_run_id"] == first and status["can_start"] is True


async def test_failure_without_event_is_reported_as_crash(lead, seed_interview, storage_dir, monkeypatch):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"

    def crash(job, events, cancel, timeout):
        events.put(None)
        return -9, "Killed", False

    monkeypatch.setattr(worker, "_run_process", crash)
    await client.post(base, json=CONSENT)
    await worker.analysis_once()
    run = (await client.get(base)).json()["run"]
    assert run["status"] == "failed" and run["error_code"] == "analysis_crashed"


async def test_timeout_is_reported(lead, seed_interview, storage_dir, monkeypatch):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"

    def slow(job, events, cancel, timeout):
        events.put(None)
        return -9, "", True

    monkeypatch.setattr(worker, "_run_process", slow)
    await client.post(base, json=CONSENT)
    await worker.analysis_once()
    assert (await client.get(base)).json()["run"]["error_code"] == "timeout"


async def test_stale_run_is_requeued_then_failed(lead, seed_interview, storage_dir):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"
    await client.post(base, json=CONSENT)
    settings = get_settings()
    assert await worker.requeue_stale(settings) == 0  # в очереди, а не в работе
    claim = await worker.claim_next()
    assert claim is not None and claim.attempt == 1 and await worker.claim_next() is None
    run_id = claim.run_id
    assert await worker.requeue_stale(settings) == 0  # сигнал только что был

    async def age() -> None:
        async with get_sessionmaker()() as s, s.begin():
            await s.execute(
                update(AnalysisRun)
                .where(AnalysisRun.id == run_id)
                .values(heartbeat_at=utcnow() - timedelta(seconds=settings.analysis_stale_seconds + 5))
            )

    await age()
    assert await worker.requeue_stale(settings) == 1
    assert (await client.get(base)).json()["run"]["status"] == "queued"
    again = await worker.claim_next()  # вторая попытка
    assert again == worker.Claim(run_id, 2)
    await age()
    assert await worker.requeue_stale(settings) == 1
    run = (await client.get(base)).json()["run"]
    assert run["status"] == "failed" and run["error_code"] == "interrupted"


async def test_late_worker_cannot_write_into_a_run_taken_over(lead, seed_interview, storage_dir, tmp_path):
    account, client, seeded = await analysed(lead, seed_interview, storage_dir)
    base = f"/interviews/{seeded.interview_id}/analysis"
    await client.post(base, json=CONSENT)
    settings = get_settings()
    first = await worker.claim_next()
    assert first is not None
    async with get_sessionmaker()() as s, s.begin():
        await s.execute(
            update(AnalysisRun)
            .where(AnalysisRun.id == first.run_id)
            .values(heartbeat_at=utcnow() - timedelta(seconds=settings.analysis_stale_seconds + 5))
        )
    assert await worker.requeue_stale(settings) == 1
    second = await worker.claim_next()
    assert second == worker.Claim(first.run_id, 2)
    # завис первый воркер: ни прогресс, ни результат, ни ошибка от его попытки не принимаются
    with pytest.raises(worker.LostRunError):
        await worker._update(first.run_id, attempt=first.attempt, progress=0.5)
    with pytest.raises(worker.LostRunError):
        await worker._store(first.run_id, tmp_path, get_storage(), first.attempt)
    with pytest.raises(worker.LostRunError):
        await worker._fail(first.run_id, "analysis_crashed", attempt=first.attempt)
    await worker._update(second.run_id, attempt=second.attempt, progress=0.5)  # новый владелец пишет свободно
    run = (await client.get(base)).json()["run"]
    assert run["status"] == "running" and run["error_code"] is None


async def test_slow_old_publication_cannot_overwrite_the_new_attempt(
    lead, seed_interview, storage_dir, tmp_path, monkeypatch
):
    _, client, seeded = await analysed(lead, seed_interview, storage_dir)
    await client.post(f"/interviews/{seeded.interview_id}/analysis", json=CONSENT)
    first = await worker.claim_next()
    assert first is not None
    old_report, new_report = json.loads(REPORT), json.loads(REPORT)
    old_report["provenance"]["pipeline_version"] = "old"
    new_report["provenance"]["pipeline_version"] = "new"
    old, new = tmp_path / "old", tmp_path / "new"
    old.mkdir()
    new.mkdir()
    (old / "report.json").write_text(json.dumps(old_report))
    (new / "report.json").write_text(json.dumps(new_report))
    entered, release = asyncio.Event(), asyncio.Event()
    storage = get_storage()
    write = storage.write

    async def slow_write(key, data):
        if json.loads(data)["provenance"]["pipeline_version"] == "old":
            entered.set()
            await release.wait()
        return await write(key, data)

    monkeypatch.setattr(storage, "write", slow_write)
    old_task = asyncio.create_task(worker._store(first.run_id, old, storage, first.attempt))
    await asyncio.wait_for(entered.wait(), timeout=2)
    async with get_sessionmaker()() as db, db.begin():
        await db.execute(
            update(AnalysisRun)
            .where(AnalysisRun.id == first.run_id)
            .values(heartbeat_at=utcnow() - timedelta(seconds=get_settings().analysis_stale_seconds + 5))
        )
    await worker.requeue_stale(get_settings())
    second = await worker.claim_next()
    assert second is not None
    await worker._store(second.run_id, new, storage, second.attempt)
    release.set()
    with pytest.raises(worker.LostRunError):
        await old_task
    async with get_sessionmaker()() as db:
        run = await db.get(AnalysisRun, second.run_id)
        assert run is not None and run.files is not None
        with storage.open(run.files[0]["key"]) as stream:
            report = json.load(stream)
    assert report["provenance"]["pipeline_version"] == "new"


# ---------- настоящий процесс анализа на настоящих файлах


def _speech(total: int, rng, offset: int) -> np.ndarray:
    data = rng.normal(0, 0.001, total * RATE).astype(np.float32)
    for start in range(offset, total - 10, 15):
        data[start * RATE : (start + 4) * RATE] += _harmonic(4, 150 + offset * 10)
    return data


@needs_ffmpeg
async def test_real_process_end_to_end(lead, seed_interview, storage_dir, tmp_path, monkeypatch):
    monkeypatch.setenv("UX_ANALYSIS_VAD", "energy")  # синтетические гармоники нейросеть не сочтёт речью
    get_settings.cache_clear()
    account, client = lead
    seeded = await seed_interview(account, status=InterviewStatus.FINISHED)
    await finish(seeded)
    storage = get_storage()
    rng = np.random.default_rng(5)
    for role, shift in (("respondent", 5), ("interviewer", 1)):
        wav = tmp_path / f"{role}.wav"
        _write_wav(wav, _speech(100, rng, shift))
        webm = tmp_path / f"{role}.webm"
        _encode(wav, webm)
        key = f"interviews/{seeded.interview_id}/{role}-computer-microphone-1.webm"
        await storage.write(key, webm.read_bytes())
        await add_track(seeded, role=role, key=key)
    base = f"/interviews/{seeded.interview_id}/analysis"
    assert (await client.post(base, json=CONSENT)).status_code == 202
    assert await worker.analysis_once() is True
    status = (await client.get(base)).json()
    assert status["run"]["status"] == "done", status
    report = (await client.get(f"{base}/report")).json()
    states = {m["key"]: m["state"] for m in report["modules"]}
    assert states["audio"] == "used"
    assert report["overall"]["respondent_turns"] > 0 and len(report["series"]["difficulty"]) == 100
