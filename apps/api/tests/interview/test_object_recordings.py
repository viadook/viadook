"""Запись с устройства, выдача и прототип анализа с локальным диском и настоящим S3."""

import io
import json
import zipfile
from datetime import timedelta

import httpx
import pytest

from app.core.clock import utcnow
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.errors import StorageUnavailableError
from app.models import Interview, LocalRecording
from app.models.enums import InterviewStatus, Role
from app.services import local_recordings
from app.services.local_recordings import chunk_key
from app.storage import get_storage
from app.storage.local import LocalStorage
from app.workers.postprocess import postprocess_once
from tests.interview.test_analysis_api import CONSENT, finish
from tests.interview.test_local_recordings import put, sha, started
from tests.processing_fixtures import complete_run


@pytest.fixture
async def lead(make_account, login):
    account = await make_account("lead@example.com", Role.RESEARCHER)
    return account, await login(account)


@pytest.fixture
def object_storage(object_backend, storage_dir, monkeypatch):
    storage = object_backend
    monkeypatch.setenv("UX_FFMPEG_PATH", "missing-ffmpeg-for-test")
    if isinstance(storage, LocalStorage):
        monkeypatch.setenv("UX_STORAGE_BACKEND", "local")
        monkeypatch.setenv("UX_RECORDINGS_DIR", str(storage.root))
    else:
        monkeypatch.setenv("UX_STORAGE_BACKEND", "s3")
        monkeypatch.setenv("UX_S3_ENDPOINT_URL", storage.settings.s3_endpoint_url)
        monkeypatch.setenv("UX_S3_PUBLIC_ENDPOINT_URL", storage.settings.s3_public_endpoint_url)
        monkeypatch.setenv("UX_S3_BUCKET", storage.bucket)
        monkeypatch.setenv("UX_S3_ACCESS_KEY", "viadook_dev")
        monkeypatch.setenv("UX_S3_SECRET_KEY", "viadook_dev_storage_password")
    get_settings.cache_clear()
    get_storage.cache_clear()
    yield get_storage()
    get_storage.cache_clear()
    get_settings.cache_clear()


async def test_chunks_archive_access_and_analysis(
    object_storage, lead, anon, seed_interview, media, make_account, login, monkeypatch
):
    _, client, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    chunks = [b"first-", b"second-", b"third"]
    for index in (2, 0, 1):
        assert (await put(rclient, auth, rec["id"], index, chunks[index])).status_code == 200
    whole = b"".join(chunks)
    response = await rclient.post(
        f"/respondent/recordings/{rec['id']}/complete",
        headers=auth,
        json={"chunk_count": 3, "total_bytes": len(whole), "duration_ms": 10_000, "sha256": sha(whole)},
    )
    assert response.status_code == 200, response.text
    result = (await client.get(f"/interviews/{seeded.interview_id}/results")).json()
    (file,) = result["files"]
    assert file["primary"] and file["origin"] == "client_local"
    await postprocess_once()
    for index in range(3):
        assert await object_storage.stat(chunk_key(seeded.interview_id, rec["id"], index)) is None
    file_url = f"/interviews/{seeded.interview_id}/files/{file['id']}"
    playback = await client.get(file_url)
    assert playback.status_code == 200 and playback.content == whole
    assert playback.headers["content-length"] == str(len(whole))
    assert playback.headers["cache-control"] == "private, no-store"
    part = await client.get(file_url, headers={"Range": "bytes=0-4"})
    assert part.status_code == 206 and part.content == b"first"
    assert part.headers["content-range"] == f"bytes 0-4/{len(whole)}"
    download = await client.get(file_url, params={"download": "true"})
    if isinstance(object_storage, LocalStorage):
        assert download.content == whole
    else:
        assert download.status_code == 307
        async with httpx.AsyncClient(trust_env=False) as direct:
            fetched = await direct.get(download.headers["location"], headers={"Range": "bytes=0-4"})
        assert fetched.status_code == 206 and fetched.content == b"first"
    stranger = await login(await make_account("stranger@example.com", Role.RESEARCHER))
    assert (await stranger.get(file_url)).status_code == 404
    assert (await anon().get(file_url)).status_code == 401

    archive = await client.get(f"/interviews/{seeded.interview_id}/archive.zip")
    with zipfile.ZipFile(io.BytesIO(archive.content)) as zip_file:
        assert zip_file.read(file["file_name"]) == whole

    await finish(seeded)
    base = f"/interviews/{seeded.interview_id}/analysis"
    started_run = await client.post(base, json=CONSENT)
    assert started_run.status_code == 202
    import uuid

    from app.models import ProcessingSubmission
    from app.services.processing import canonical_json
    from app.workers.processing_bridge import dispatch_one

    run_id = started_run.json()["run"]["id"]
    async with get_sessionmaker()() as db:
        submission = await db.get(ProcessingSubmission, uuid.UUID(run_id))
        assert submission is not None
        assert submission.bundle["tracks"], "Processor must receive a frozen primary object reference"
        for track in submission.bundle["tracks"]:
            with object_storage.open(track["object"]["key"]) as stream:
                assert stream.read() == whole

    def accept(request):
        payload = json.loads(request.content)
        with object_storage.open(payload["input"]["key"]) as stream:
            assert stream.read() == canonical_json(submission.bundle)
        return httpx.Response(
            202,
            json={
                **{k: payload[k] for k in ("job_id", "workspace_id", "interview_id")},
                "status": "queued",
                "created_at": payload["requested_at"],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(accept), base_url="http://processor") as remote:
        assert await dispatch_one(remote)
    await complete_run(run_id)
    state = (await client.get(base)).json()
    assert state["run"]["status"] == "done"
    assert (await client.get(f"{base}/report")).status_code == 200
    key = f"interviews/{seeded.interview_id}/analysis/{run_id}/attempt-1/input-manifest.json"
    with object_storage.open(key) as stream:
        snapshot = json.load(stream)
    assert snapshot["interview"]["id"] == str(seeded.interview_id)


async def test_cleanup_failure_cannot_roll_back_the_completed_recording(
    object_storage, lead, anon, seed_interview, media, monkeypatch
):
    import uuid

    _, _, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    assert (await put(rclient, auth, rec["id"], 0, b"recorded-data")).status_code == 200
    delete = object_storage.delete

    async def partial_failure(keys):
        await delete(keys[:1])
        raise StorageUnavailableError()

    monkeypatch.setattr(object_storage, "delete", partial_failure)
    done = await rclient.post(
        f"/respondent/recordings/{rec['id']}/complete",
        headers=auth,
        json={"chunk_count": 1, "total_bytes": 13, "duration_ms": 1000},
    )
    assert done.status_code == 200, done.text
    with pytest.raises(StorageUnavailableError):
        async with get_sessionmaker()() as db, db.begin():
            await local_recordings.cleanup_completed(db, object_storage)
    async with get_sessionmaker()() as db:
        recording = await db.get(LocalRecording, uuid.UUID(rec["id"]))
        assert recording is not None
        assert recording.status.value == "ready" and recording.chunks_cleaned_at is None
    monkeypatch.setattr(object_storage, "delete", delete)
    async with get_sessionmaker()() as db, db.begin():
        assert await local_recordings.cleanup_completed(db, object_storage) == 1


async def test_failed_recording_without_first_chunk_cleans_the_unused_tail(
    object_storage, lead, anon, seed_interview, media
):
    import uuid

    _, _, seeded, rclient, auth, rec = await started(anon, lead, seed_interview, media)
    assert (await put(rclient, auth, rec["id"], 1, b"unused-tail")).status_code == 200
    async with get_sessionmaker()() as db, db.begin():
        interview = await db.get(Interview, seeded.interview_id)
        recording = await db.get(LocalRecording, uuid.UUID(rec["id"]))
        assert interview is not None and recording is not None
        interview.status, interview.ended_at = InterviewStatus.FINISHED, utcnow() - timedelta(hours=1)
        recording.updated_at = utcnow() - timedelta(hours=2)
    await postprocess_once()
    key = chunk_key(seeded.interview_id, rec["id"], 1)
    assert await object_storage.stat(key) is None
