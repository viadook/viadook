"""Общий контракт файлового и S3-хранилища; S3 проверяется на настоящем сервере."""

import asyncio
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from botocore.response import StreamingBody
from botocore.stub import Stubber
from pydantic import SecretStr

from app.core.config import Settings
from app.storage.base import StoredObject
from app.storage.local import LocalStorage
from app.storage.s3 import S3Storage


async def test_write_read_stat_and_missing_objects(object_backend):
    assert await object_backend.stat("interviews/absent.webm") is None
    with pytest.raises(FileNotFoundError), object_backend.open("interviews/absent.webm"):
        pass
    item = await object_backend.write("interviews/a/part", b"first chunk")
    assert item.key == "interviews/a/part" and item.size_bytes == 11
    assert (await object_backend.stat(item.key)).size_bytes == 11
    with object_backend.open(item.key) as stream:
        assert stream.read(5) == b"first"
        assert stream.read() == b" chunk"
    await object_backend.delete([item.key, "interviews/missing"])
    assert await object_backend.stat(item.key) is None


async def test_upload_file_preserves_source_and_content(object_backend, tmp_path):
    source: Path = tmp_path / "original.webm"
    data = b"0123456789" * 1_000_000  # превышает порог multipart; не держим видео целиком при передаче
    await asyncio.to_thread(source.write_bytes, data)
    stored = await object_backend.write_file("interviews/a/final.webm", source)
    assert stored.size_bytes == len(data)
    assert await asyncio.to_thread(source.read_bytes) == data
    with object_backend.open(stored.key) as stream:
        assert stream.read() == data


async def test_signed_s3_download_supports_range_and_utf8_filename(object_backend):
    if isinstance(object_backend, LocalStorage):
        pytest.skip("Local FileResponse is covered by the results API tests")
    stored = await object_backend.write("interviews/a/camera.webm", b"0123456789")
    response = await object_backend.serve(stored, filename="Камера.webm", media_type="video/webm", inline=False)
    assert response.status_code == 307
    assert response.headers["cache-control"] == "private, no-store"
    url = response.headers["location"]
    params = parse_qs(urlparse(url).query)
    assert "Камера.webm" not in params["response-content-disposition"][0]  # имя закодировано по RFC 5987
    async with httpx.AsyncClient(trust_env=False) as client:
        result = await client.get(url, headers={"Range": "bytes=2-5"})
    assert result.status_code == 206, result.text
    assert result.content == b"2345"
    assert result.headers["content-range"] == "bytes 2-5/10"
    assert result.headers["content-type"].startswith("video/webm")


async def test_s3_inline_range_streams_and_closes_object():
    backend = S3Storage(Settings(s3_access_key="test-key", s3_secret_key=SecretStr("test-secret")))
    obj = StoredObject("interviews/a/camera.webm", size_bytes=10)
    raw_body = BytesIO(b"2345")
    with Stubber(backend.client) as stub:
        stub.add_response(
            "get_object",
            {"Body": StreamingBody(raw_body, 4), "ContentLength": 4, "ContentRange": "bytes 2-5/10"},
            {"Bucket": backend.bucket, "Key": obj.key, "Range": "bytes=2-5"},
        )
        response = await backend.serve(
            obj, filename="Камера.webm", media_type="video/webm", inline=True, range_header="bytes=2-5"
        )
        stub.assert_no_pending_responses()

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=response), base_url="http://test") as client:
        result = await client.get("/")
    assert result.status_code == 206 and result.content == b"2345"
    assert result.headers["content-range"] == "bytes 2-5/10"
    assert result.headers["content-length"] == "4"
    assert result.headers["cache-control"] == "private, no-store"
    assert raw_body.closed
