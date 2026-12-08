# pyright: reportOptionalMemberAccess=false, reportArgumentType=false
"""Запись на устройстве: куски, докачка, права, закрытие недогруженных, совмещение по звуку."""

import hashlib
import io
import json
import uuid
from datetime import UTC, datetime, timedelta
from functools import partial

import numpy as np
import pytest
from sqlalchemy import select

from app.core.clock import to_ms, utcnow
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.models import Interview, LocalRecording, RecordingSegment
from app.models.enums import (
    InterviewStatus,
    LocalRecordingStatus,
    RecordingOrigin,
    Role,
    SegmentStatus,
    Source,
    TrackKind,
)
from app.services import local_recordings, local_sync
from app.services.results import ResultsData, primary_ids
from app.storage import get_storage
from tests.factories import grant_client
from tests.interview.test_flow import open_and_connect
from tests.test_sync_align import as_server_copy, speech_like

MIME = "video/webm;codecs=vp9,opus"
AUDIO_PROFILE = {"profile": "computer", "devices": [{"device": "computer", "sources": ["camera", "microphone"]}]}


@pytest.fixture
async def lead(make_account, login):
    account = await make_account("lead@example.com", Role.RESEARCHER)
    return account, await login(account)


def body(source="camera", mime=MIME, **extra):
    return {"source": source, "mime_type": mime, "has_sync_audio": True, "started_at_ms": to_ms(utcnow()), **extra}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def put(client, auth, rec_id, index, data, *, claimed=None, base="/respondent/recordings"):
    return await client.put(
        f"{base}/{rec_id}/chunks/{index}",
        content=data,
        headers={**auth, "X-Content-SHA256": claimed or sha(data), "content-type": "application/octet-stream"},
    )


async def started(anon, lead, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    r = await rclient.post("/respondent/recordings", json=body(), headers=auth)
    assert r.status_code == 201, r.text
    return account, client, seeded, rclient, auth, r.json()


async def test_chunks_arrive_out_of_order_and_assemble(lead, anon, seed_interview, media):
    _, client, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    assert rec["status"] == "uploading" and rec["segment_no"] == 1 and rec["received_ranges"] == []
    chunks = [b"A" * 1000, b"B" * 2000, b"C" * 500]
    for index in (2, 0, 1):
        ack = await put(rclient, auth, rec["id"], index, chunks[index])
        assert ack.status_code == 200 and ack.json()["duplicate"] is False
    again = await put(rclient, auth, rec["id"], 1, chunks[1])  # повтор после потери ответа
    assert again.status_code == 200 and again.json()["duplicate"] is True and again.json()["received_chunks"] == 3

    listed = (await rclient.get("/respondent/recordings", headers=auth)).json()
    assert listed[0]["received_ranges"] == [[0, 2]]

    whole = b"".join(chunks)
    done = await rclient.post(
        f"/respondent/recordings/{rec['id']}/complete",
        json={"chunk_count": 3, "total_bytes": len(whole), "duration_ms": 12_000, "sha256": sha(whole)},
        headers=auth,
    )
    assert done.status_code == 200, done.text
    out = done.json()
    assert out["status"] == "ready" and out["size_bytes"] == len(whole) and out["duration_ms"] == 12_000

    async with get_sessionmaker()() as s, s.begin():
        await local_recordings.cleanup_completed(s, get_storage())
    stored = get_storage().local_path(f"interviews/{seeded.interview_id}/respondent-computer-camera-local-1.webm")
    assert stored is not None and stored.read_bytes() == whole
    assert not list(stored.parent.glob("local/*/chunk-*"))  # куски убраны

    repeated = await rclient.post(
        f"/respondent/recordings/{rec['id']}/complete",
        json={"chunk_count": 3, "total_bytes": len(whole), "duration_ms": 12_000},
        headers=auth,
    )
    assert repeated.status_code == 200 and repeated.json()["status"] == "ready"  # идемпотентно

    results = (await client.get(f"/interviews/{seeded.interview_id}/results")).json()
    (file,) = results["files"]
    assert file["origin"] == "client_local" and file["primary"] is True and file["sync_method"] == "client_clock"
    assert file["file_name"] == "respondent-computer-camera-local-1.webm" and file["available"] is True

    manifest = (await client.get(f"/interviews/{seeded.interview_id}/manifest.json")).json()
    (track,) = manifest["tracks"]
    assert track["origin"] == "client_local" and track["primary"] is True
    assert track["sync"]["method"] == "client_clock" and manifest["sync"]["method"] == "client_clock"
    assert manifest["schema_version"] == 3

    archive = await client.get(f"/interviews/{seeded.interview_id}/archive.zip")
    assert archive.status_code == 200 and b"respondent-computer-camera-local-1.webm" in archive.content


async def test_chunk_errors_and_missing_chunks(lead, anon, seed_interview, media):
    _, _, _, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    rid = rec["id"]
    assert (await put(rclient, auth, rid, 0, b"x" * 100)).status_code == 200
    conflict = await put(rclient, auth, rid, 0, b"y" * 100)
    assert conflict.status_code == 409 and conflict.json()["code"] == "chunk_conflict"
    bad = await put(rclient, auth, rid, 1, b"z" * 10, claimed="0" * 64)
    assert bad.status_code == 422 and bad.json()["code"] == "checksum_mismatch"
    empty = await put(rclient, auth, rid, 1, b"")
    assert empty.status_code == 422 and empty.json()["code"] == "chunk_size_invalid"
    far = await put(rclient, auth, rid, 10**6, b"q")
    assert far.status_code == 422 and far.json()["code"] == "chunk_index_invalid"

    missing = await rclient.post(
        f"/respondent/recordings/{rid}/complete",
        json={"chunk_count": 3, "total_bytes": 100, "duration_ms": 1000},
        headers=auth,
    )
    assert missing.status_code == 409 and missing.json()["code"] == "chunks_missing"
    assert missing.json()["missing"] == [1, 2]
    wrong_total = await rclient.post(
        f"/respondent/recordings/{rid}/complete",
        json={"chunk_count": 1, "total_bytes": 99, "duration_ms": 1000},
        headers=auth,
    )
    assert wrong_total.status_code == 409 and wrong_total.json()["code"] == "chunk_count_mismatch"
    # Число кусков больше предела сервера отклоняется сразу, без перебора всех номеров
    huge = await rclient.post(
        f"/respondent/recordings/{rid}/complete",
        json={"chunk_count": 10**12, "total_bytes": 100, "duration_ms": 1000},
        headers=auth,
    )
    assert huge.status_code == 409 and huge.json()["code"] == "chunk_count_mismatch"
    wrong_hash = await rclient.post(
        f"/respondent/recordings/{rid}/complete",
        json={"chunk_count": 1, "total_bytes": 100, "duration_ms": 1000, "sha256": "f" * 64},
        headers=auth,
    )
    assert wrong_hash.status_code == 422 and wrong_hash.json()["code"] == "checksum_mismatch"
    ok = await rclient.post(
        f"/respondent/recordings/{rid}/complete",
        json={"chunk_count": 1, "total_bytes": 100, "duration_ms": 1000},
        headers=auth,
    )
    assert ok.status_code == 200
    late = await put(rclient, auth, rid, 1, b"late")
    assert late.status_code == 409 and late.json()["code"] == "recording_closed"


async def test_start_validation(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, _ = await started(anon, lead, seed_interview, media)
    bad_mime = await rclient.post("/respondent/recordings", json=body(mime="audio/webm"), headers=auth)
    assert bad_mime.status_code == 422 and bad_mime.json()["code"] == "unsupported_format"  # камера — видео
    exe = await rclient.post("/respondent/recordings", json=body(mime="video/x-msvideo"), headers=auth)
    assert exe.status_code == 422 and exe.json()["code"] == "unsupported_format"
    skew = await rclient.post(
        "/respondent/recordings", json=body(started_at_ms=to_ms(utcnow()) - 3_600_000), headers=auth
    )
    assert skew.status_code == 422 and skew.json()["code"] == "clock_invalid"
    mic = await rclient.post("/respondent/recordings", json=body("microphone", "audio/webm;codecs=opus"), headers=auth)
    assert mic.status_code == 201 and mic.json()["kind"] == "audio"
    second_camera = await rclient.post("/respondent/recordings", json=body(), headers=auth)
    assert second_camera.json()["segment_no"] == 2  # перезапуск рекордера — новый сегмент

    # интервьюер не пишет экран; планируемое интервью ещё не принимает записи
    screen = await client.post(f"/interviews/{seeded.interview_id}/recordings", json=body("screen"))
    assert screen.status_code == 422 and screen.json()["code"] == "source_not_allowed"
    planned = await seed_interview(account)
    early = await client.post(f"/interviews/{planned.interview_id}/recordings", json=body("camera"))
    assert early.status_code == 409 and early.json()["code"] == "interview_not_started"


async def test_interviewer_records_own_camera(lead, anon, seed_interview, media):
    _, client, seeded, _, _, _ = await started(anon, lead, seed_interview, media)
    base = f"/interviews/{seeded.interview_id}/recordings"
    rec = await client.post(base, json=body("microphone", "audio/webm;codecs=opus"))
    assert rec.status_code == 201, rec.text
    rid = rec.json()["id"]
    data = b"voice" * 100
    ack = await client.put(f"{base}/{rid}/chunks/0", content=data, headers={"X-Content-SHA256": sha(data)})
    assert ack.status_code == 200
    done = await client.post(
        f"{base}/{rid}/complete", json={"chunk_count": 1, "total_bytes": len(data), "duration_ms": 5000}
    )
    assert done.status_code == 200 and done.json()["status"] == "ready"
    files = (await client.get(f"/interviews/{seeded.interview_id}/results")).json()["files"]
    assert {(f["role"], f["source"], f["origin"]) for f in files} >= {("interviewer", "microphone", "client_local")}


async def test_access_rules(lead, anon, seed_interview, media, make_account, login):
    account, client, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    rid = rec["id"]
    # без входа
    nobody = anon()
    assert (await nobody.post("/respondent/recordings", json=body())).status_code == 401
    assert (await nobody.get("/respondent/recordings")).status_code == 401
    assert (await nobody.post(f"/interviews/{seeded.interview_id}/recordings", json=body())).status_code == 401
    # респондент другого интервью не видит чужую запись
    other_seed = await seed_interview(account)
    await client.post(f"/interviews/{other_seed.interview_id}/open")
    stranger_client = anon()
    s = await stranger_client.post(
        f"/respondent/links/{other_seed.link_token}/sessions",
        json={"device": "computer", "consent": True, "consent_version": "2026-10-v1"},
    )
    stranger = {"Authorization": f"Bearer {s.json()['token']}"}
    assert (await put(stranger_client, stranger, rid, 0, b"hack")).status_code == 404
    assert (
        await stranger_client.post(
            f"/respondent/recordings/{rid}/complete",
            json={"chunk_count": 1, "total_bytes": 4, "duration_ms": 1},
            headers=stranger,
        )
    ).status_code == 404
    assert (await stranger_client.get("/respondent/recordings", headers=stranger)).json() == []
    # аккаунт другого пространства и интервьюер без доступа к клиенту
    outsider = await login(await make_account("out@example.com", Role.RESEARCHER))
    assert (await outsider.post(f"/interviews/{seeded.interview_id}/recordings", json=body())).status_code == 404
    no_client = await make_account("noclient@example.com", Role.RESEARCHER, workspace_id=account.workspace_id)
    nc = await login(no_client)
    assert (await nc.get(f"/interviews/{seeded.interview_id}/recordings")).status_code == 404
    granted = await make_account("granted@example.com", Role.RESEARCHER, workspace_id=account.workspace_id)
    await grant_client(granted, seeded.client_id)
    assert (await (await login(granted)).get(f"/interviews/{seeded.interview_id}/recordings")).status_code == 200
    # интервьюер не может дописывать записи респондента, даже зная номер
    foreign = await client.put(f"/interviews/{seeded.interview_id}/recordings/{rid}/chunks/0", content=b"x" * 10)
    assert foreign.status_code == 404


async def test_upload_window_closes_after_interview(lead, anon, seed_interview, media):
    _, _, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    async with get_sessionmaker()() as s, s.begin():
        interview = await s.get(Interview, seeded.interview_id)
        interview.status = InterviewStatus.FINISHED
        interview.ended_at = utcnow() - timedelta(hours=get_settings().local_upload_grace_hours + 1)
    late = await put(rclient, auth, rec["id"], 0, b"late")
    assert late.status_code == 410 and late.json()["code"] == "upload_window_closed"


async def test_stale_upload_keeps_continuous_prefix(lead, anon, seed_interview, media):
    _, _, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    for index, data in ((0, b"aaa"), (1, b"bbb"), (3, b"ddd")):  # кусок 2 потерян
        assert (await put(rclient, auth, rec["id"], index, data)).status_code == 200
    storage, settings = get_storage(), get_settings()
    async with get_sessionmaker()() as s, s.begin():
        interview = await s.get(Interview, seeded.interview_id)
        quiet = utcnow() - timedelta(minutes=settings.local_stale_minutes + 1)
        interview.status, interview.ended_at = InterviewStatus.FINISHED, quiet
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        local.updated_at = quiet
    async with get_sessionmaker()() as s, s.begin():
        assert await local_recordings.close_stale(s, storage, settings) == 1
    async with get_sessionmaker()() as s, s.begin():
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        seg = await s.get(RecordingSegment, local.segment_id)
        assert local.status == LocalRecordingStatus.INCOMPLETE and local.chunk_count == 2
        assert seg.status == SegmentStatus.COMPLETED and seg.size_bytes == 6
        assert storage.local_path(seg.storage_key).read_bytes() == b"aaabbb"
    async with get_sessionmaker()() as s, s.begin():
        await local_recordings.cleanup_completed(s, storage)
    assert storage.local_path(local_recordings.chunk_key(seeded.interview_id, local.id, 3)) is None


async def test_stale_without_any_chunk_fails(lead, anon, seed_interview, media):
    _, _, seeded, _, _, rec = await started(anon, lead, seed_interview, media)
    async with get_sessionmaker()() as s, s.begin():
        interview = await s.get(Interview, seeded.interview_id)
        interview.status, interview.ended_at = InterviewStatus.FINISHED, utcnow() - timedelta(hours=1)
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        local.updated_at = utcnow() - timedelta(hours=2)
    async with get_sessionmaker()() as s, s.begin():
        assert await local_recordings.close_stale(s, get_storage(), get_settings()) == 1
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        assert local.status == LocalRecordingStatus.FAILED


async def test_backlog_from_poor_channel_is_not_closed_right_after_the_end(lead, anon, seed_interview, media):
    """Во время интервью плохой канал копит куски; после конца остаток уходит, запись не закрывается раньше времени."""
    _, _, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    assert (await put(rclient, auth, rec["id"], 0, b"aaa")).status_code == 200
    storage, settings = get_storage(), get_settings()
    async with get_sessionmaker()() as s, s.begin():
        interview = await s.get(Interview, seeded.interview_id)
        interview.status, interview.ended_at = InterviewStatus.FINISHED, utcnow()  # только что закончили
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        local.updated_at = utcnow() - timedelta(minutes=settings.local_stale_minutes + 10)  # куски копились
    async with get_sessionmaker()() as s, s.begin():
        assert await local_recordings.close_stale(s, storage, settings) == 0
    assert (await put(rclient, auth, rec["id"], 1, b"bbb")).status_code == 200
    done = await rclient.post(
        f"/respondent/recordings/{rec['id']}/complete",
        json={"chunk_count": 2, "total_bytes": 6, "duration_ms": 1000},
        headers=auth,
    )
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "ready"


def segment(origin, start, end, *, source=Source.CAMERA, number=1):
    base = utcnow().replace(microsecond=0)
    return RecordingSegment(
        id=uuid.uuid4(),
        role="respondent",
        device_key="computer",
        source=source,
        kind=TrackKind.VIDEO,
        segment_no=number,
        origin=origin,
        storage_key=f"k-{uuid.uuid4().hex}",
        status=SegmentStatus.COMPLETED,
        size_bytes=10,
        started_at=base + timedelta(seconds=start),
        ended_at=base + timedelta(seconds=end),
    )


def data_of(*segments):
    return ResultsData(
        interview=None,
        client_name="",
        project_name="",
        segments=list(segments),
        events=[],
        marks=[],
        stages={},
        sessions=[],
    )  # type: ignore[arg-type]


def test_primary_prefers_device_recording_but_keeps_uncovered_server_parts():
    server_whole = segment(RecordingOrigin.SERVER_EGRESS.value, 0, 100)
    local_whole = segment(RecordingOrigin.CLIENT_LOCAL.value, 1, 99)
    assert primary_ids(data_of(server_whole, local_whole)) == {local_whole.id}
    # запись с устройства оборвалась на 20-й секунде: остальное берём у сервера
    local_short = segment(RecordingOrigin.CLIENT_LOCAL.value, 0, 20)
    assert primary_ids(data_of(server_whole, local_short)) == {server_whole.id, local_short.id}
    # без записи с устройства основной остаётся серверная
    assert primary_ids(data_of(server_whole)) == {server_whole.id}
    other_source = segment(RecordingOrigin.CLIENT_LOCAL.value, 0, 100, source=Source.SCREEN)
    assert primary_ids(data_of(server_whole, other_source)) == {server_whole.id, other_source.id}


@pytest.mark.parametrize("with_screen", [False, True])
async def test_audio_alignment_updates_start_and_manifest(lead, anon, seed_interview, media, with_screen):
    """Общая шкала экрана и звука имеет приоритет над независимым сдвигом к Egress."""
    seed = seed_interview if with_screen else partial(seed_interview, profile=AUDIO_PROFILE)
    account, client, seeded, rclient, auth, rec = await started(anon, lead, seed, media)
    settings, storage = get_settings(), get_storage()
    voice = speech_like(60, seed=21)
    true_start_ms = float(to_ms(utcnow()))
    server_start_ms = true_start_ms - 1_500.0  # сервер начал писать раньше
    server_audio = as_server_copy(voice, true_start_ms - server_start_ms)

    def npy(array) -> bytes:
        buffer = io.BytesIO()
        np.save(buffer, array)
        return buffer.getvalue()

    async with get_sessionmaker()() as s, s.begin():
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        seg = await s.get(RecordingSegment, local.segment_id)
        # грубая оценка устройства ошиблась на 180 мс
        local.client_started_ms = true_start_ms + 180
        seg.started_at = datetime.fromtimestamp((true_start_ms + 180) / 1000, UTC)
        await storage.write(seg.storage_key, npy(voice))
        seg.size_bytes, seg.duration_ms, seg.status = 1, 60_000, SegmentStatus.COMPLETED
        seg.ended_at = seg.started_at + timedelta(seconds=60)
        local.status, local.sync_method = LocalRecordingStatus.READY, "client_clock"
        server_seg = RecordingSegment(
            workspace_id=account.workspace_id,
            interview_id=seeded.interview_id,
            device_key="computer",
            role="respondent",
            source=Source.MICROPHONE,
            kind=TrackKind.AUDIO,
            segment_no=1,
            origin=RecordingOrigin.SERVER_EGRESS.value,
            storage_key=f"interviews/{seeded.interview_id}/respondent-computer-microphone-1.ogg",
            mime_type="audio/ogg",
            status=SegmentStatus.COMPLETED,
            started_at=datetime.fromtimestamp(server_start_ms / 1000, UTC),
            ended_at=datetime.fromtimestamp((server_start_ms + 62_000) / 1000, UTC),
            size_bytes=1,
            duration_ms=62_000,
        )
        s.add(server_seg)
        interview = await s.get(Interview, seeded.interview_id)
        interview.status, interview.started_at, interview.ended_at = (
            InterviewStatus.FINISHED,
            datetime.fromtimestamp(server_start_ms / 1000, UTC),
            utcnow(),
        )
    await storage.write(f"interviews/{seeded.interview_id}/respondent-computer-microphone-1.ogg", npy(server_audio))

    async with get_sessionmaker()() as s, s.begin():
        done = await local_sync.align_pending(s, storage, settings, decode=lambda _ffmpeg, path: np.load(path))
    if with_screen:
        assert done == 0
        manifest = (await client.get(f"/interviews/{seeded.interview_id}/manifest.json")).json()
        local_track = next(t for t in manifest["tracks"] if t["origin"] == "client_local")
        assert local_track["sync"]["method"] == "client_clock"
        assert local_track["start_ms"] == true_start_ms + 180
        return
    assert done == 1
    async with get_sessionmaker()() as s:
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        seg = await s.get(RecordingSegment, local.segment_id)
        assert local.sync_method == "audio_xcorr"
        assert local.sync_offset_ms == pytest.approx(-180, abs=1.5)
        assert abs(to_ms(seg.started_at) - true_start_ms) <= 2
        assert local.sync_error_ms is not None and local.sync_error_ms < 3

    manifest = json.loads((await client.get(f"/interviews/{seeded.interview_id}/manifest.json")).text)
    local_track = next(t for t in manifest["tracks"] if t["origin"] == "client_local")
    assert local_track["sync"]["method"] == "audio_xcorr" and local_track["sync"]["error_ms"] < 3
    assert manifest["sync"]["method"] == "audio_xcorr" and manifest["sync"]["aligned_tracks"] == 1
    assert manifest["sync"]["estimated_error_ms"] < 3
    # второй проход ничего не делает: запись уже совмещена
    async with get_sessionmaker()() as s, s.begin():
        assert await local_sync.align_pending(s, storage, settings, decode=lambda _f, p: np.load(p)) == 0

    async with get_sessionmaker()() as s:
        assert (await s.scalar(select(LocalRecording).where(LocalRecording.sync_attempts > 1))) is None


async def test_alignment_waits_while_egress_writes_server_file(lead, anon, seed_interview, media):
    """Сегмент сервера уже COMPLETED, а файл ещё пуст: попытки не тратятся, совмещение проходит, когда файл дописан."""
    seed = partial(seed_interview, profile=AUDIO_PROFILE)
    account, _client, seeded, _rclient, _auth, rec = await started(anon, lead, seed, media)
    settings, storage = get_settings(), get_storage()
    voice = speech_like(60, seed=22)
    true_start_ms = float(to_ms(utcnow()))
    server_start_ms = true_start_ms - 1_500.0
    server_key = f"interviews/{seeded.interview_id}/respondent-computer-microphone-1.ogg"

    def npy(array) -> bytes:
        buffer = io.BytesIO()
        np.save(buffer, array)
        return buffer.getvalue()

    def decode(_ffmpeg, path):
        return np.load(path) if path.stat().st_size else None  # пустой файл ffmpeg не расшифрует

    async with get_sessionmaker()() as s, s.begin():
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        seg = await s.get(RecordingSegment, local.segment_id)
        local.client_started_ms = true_start_ms + 180
        seg.started_at = datetime.fromtimestamp((true_start_ms + 180) / 1000, UTC)
        await storage.write(seg.storage_key, npy(voice))
        seg.size_bytes, seg.duration_ms, seg.status = 1, 60_000, SegmentStatus.COMPLETED
        seg.ended_at = seg.started_at + timedelta(seconds=60)
        local.status, local.sync_method = LocalRecordingStatus.READY, "client_clock"
        s.add(
            RecordingSegment(
                workspace_id=account.workspace_id,
                interview_id=seeded.interview_id,
                device_key="computer",
                role="respondent",
                source=Source.MICROPHONE,
                kind=TrackKind.AUDIO,
                segment_no=1,
                origin=RecordingOrigin.SERVER_EGRESS.value,
                storage_key=server_key,
                mime_type="audio/ogg",
                status=SegmentStatus.COMPLETED,
                started_at=datetime.fromtimestamp(server_start_ms / 1000, UTC),
                ended_at=datetime.fromtimestamp((server_start_ms + 62_000) / 1000, UTC),
            )
        )
        interview = await s.get(Interview, seeded.interview_id)
        interview.status, interview.started_at, interview.ended_at = (
            InterviewStatus.FINISHED,
            datetime.fromtimestamp(server_start_ms / 1000, UTC),
            utcnow(),
        )
    await storage.write(server_key, b"")  # Egress создал файл, но ещё не дописал

    for _ in range(local_sync.MAX_ATTEMPTS + 1):
        async with get_sessionmaker()() as s, s.begin():
            assert await local_sync.align_pending(s, storage, settings, decode=decode) == 0
    async with get_sessionmaker()() as s:
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        assert local.sync_attempts == 0 and local.sync_method == "client_clock"
        assert (local.sync_details or {}).get("align") == "waiting_reference"

    # предел ожидания вышел — попытка засчитывается
    async with get_sessionmaker()() as s, s.begin():
        interview = await s.get(Interview, seeded.interview_id)
        interview.ended_at = utcnow() - local_sync.REFERENCE_WAIT - timedelta(minutes=1)
    async with get_sessionmaker()() as s, s.begin():
        assert await local_sync.align_pending(s, storage, settings, decode=decode) == 0
    async with get_sessionmaker()() as s:
        assert (await s.get(LocalRecording, uuid.UUID(rec["id"]))).sync_attempts == 1

    await storage.write(server_key, npy(as_server_copy(voice, true_start_ms - server_start_ms)))
    async with get_sessionmaker()() as s, s.begin():
        assert await local_sync.align_pending(s, storage, settings, decode=decode) == 1
    async with get_sessionmaker()() as s:
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        assert local.sync_method == "audio_xcorr"
        assert local.sync_offset_ms == pytest.approx(-180, abs=1.5)


async def test_failed_alignment_costs_exactly_one_attempt(lead, anon, seed_interview, media):
    """Сбой при совмещении тратит одну попытку, а не две; после MAX_ATTEMPTS запись больше не берётся."""
    seed = partial(seed_interview, profile=AUDIO_PROFILE)
    account, _client, seeded, _rclient, _auth, rec = await started(anon, lead, seed, media)
    settings, storage = get_settings(), get_storage()
    start_ms = float(to_ms(utcnow()))
    server_key = f"interviews/{seeded.interview_id}/respondent-computer-microphone-1.ogg"

    async with get_sessionmaker()() as s, s.begin():
        local = await s.get(LocalRecording, uuid.UUID(rec["id"]))
        seg = await s.get(RecordingSegment, local.segment_id)
        local.client_started_ms = start_ms
        seg.started_at = datetime.fromtimestamp(start_ms / 1000, UTC)
        await storage.write(seg.storage_key, b"local")
        seg.size_bytes, seg.duration_ms, seg.status = 1, 60_000, SegmentStatus.COMPLETED
        seg.ended_at = seg.started_at + timedelta(seconds=60)
        local.status, local.sync_method = LocalRecordingStatus.READY, "client_clock"
        s.add(
            RecordingSegment(
                workspace_id=account.workspace_id,
                interview_id=seeded.interview_id,
                device_key="computer",
                role="respondent",
                source=Source.MICROPHONE,
                kind=TrackKind.AUDIO,
                segment_no=1,
                origin=RecordingOrigin.SERVER_EGRESS.value,
                storage_key=server_key,
                mime_type="audio/ogg",
                status=SegmentStatus.COMPLETED,
                started_at=datetime.fromtimestamp(start_ms / 1000, UTC),
                ended_at=datetime.fromtimestamp((start_ms + 62_000) / 1000, UTC),
            )
        )
        interview = await s.get(Interview, seeded.interview_id)
        interview.status, interview.started_at, interview.ended_at = (
            InterviewStatus.FINISHED,
            datetime.fromtimestamp(start_ms / 1000, UTC),
            utcnow(),
        )
    await storage.write(server_key, b"server")

    def broken(_ffmpeg, _path):
        raise RuntimeError("ffmpeg crashed")

    for expected in range(1, local_sync.MAX_ATTEMPTS + 1):
        async with get_sessionmaker()() as s, s.begin():
            assert await local_sync.align_pending(s, storage, settings, decode=broken) == 0
        async with get_sessionmaker()() as s:
            assert (await s.get(LocalRecording, uuid.UUID(rec["id"]))).sync_attempts == expected

    async with get_sessionmaker()() as s, s.begin():
        assert await local_sync.align_pending(s, storage, settings, decode=broken) == 0
    async with get_sessionmaker()() as s:
        assert (await s.get(LocalRecording, uuid.UUID(rec["id"]))).sync_attempts == local_sync.MAX_ATTEMPTS
