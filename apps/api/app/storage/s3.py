"""S3-совместимое хранилище: RustFS локально, сменный endpoint на других серверах."""

import asyncio
import mimetypes
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path, PurePosixPath
from typing import BinaryIO, cast
from urllib.parse import quote

from boto3.exceptions import S3UploadFailedError
from boto3.s3.transfer import TransferConfig
from boto3.session import Session
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from botocore.response import StreamingBody
from starlette.responses import RedirectResponse, Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from app.core.config import Settings
from app.core.errors import NotFoundError, StorageUnavailableError, problem
from app.storage.base import StoredObject

TRANSFER = TransferConfig(multipart_threshold=8 * 1024**2, multipart_chunksize=8 * 1024**2, max_concurrency=2)
STREAM_CHUNK_BYTES = 256 * 1024
PRIVATE = {"Cache-Control": "private, no-store"}


class _ObjectResponse(StreamingResponse):
    def __init__(self, body: StreamingBody, *, status_code: int, headers: dict[str, str], media_type: str):
        self.object_body = body
        super().__init__(body.iter_chunks(STREAM_CHUNK_BYTES), status_code, headers, media_type)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.object_body.close()


def _key(key: str) -> str:
    if not key or key.startswith("/") or "\\" in key or any(p in (".", "..", "") for p in key.split("/")):
        raise ValueError("invalid storage key")
    return key


def _missing(exc: ClientError) -> bool:
    return str(exc.response.get("Error", {}).get("Code")) in {"404", "NoSuchKey", "NotFound"}


class S3Storage:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.bucket = settings.s3_bucket
        session = Session()
        config = Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=5,
            read_timeout=60,
            retries={"mode": "standard", "total_max_attempts": 3},
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
        )
        options = {
            "region_name": settings.s3_region,
            "aws_access_key_id": settings.s3_access_key,
            "aws_secret_access_key": settings.s3_secret_key.get_secret_value(),
            "config": config,
        }
        self.client = session.client("s3", endpoint_url=settings.s3_endpoint_url, **options)
        self.public_client = session.client(
            "s3", endpoint_url=settings.s3_public_endpoint_url or settings.s3_endpoint_url, **options
        )

    def ensure_bucket(self) -> None:
        """Только для явной инициализации инфраструктуры; обычные запросы корзину не создают."""
        try:
            self.client.head_bucket(Bucket=self.bucket)
        except ClientError as exc:
            if not _missing(exc):
                raise
            options = (
                {}
                if self.settings.s3_region == "us-east-1"
                else {"CreateBucketConfiguration": {"LocationConstraint": self.settings.s3_region}}
            )
            self.client.create_bucket(Bucket=self.bucket, **options)

    def egress_filepath(self, key: str) -> str:
        return _key(key)

    def key_from_egress_path(self, path: str) -> str:
        return _key(path)

    def local_path(self, key: str) -> Path | None:
        _key(key)
        return None

    @contextmanager
    def open(self, key: str) -> Iterator[BinaryIO]:
        try:
            response = self.client.get_object(Bucket=self.bucket, Key=_key(key))
            body = response["Body"]
            try:
                yield cast(BinaryIO, body)
            finally:
                body.close()
        except ClientError as exc:
            if _missing(exc):
                raise FileNotFoundError(key) from exc
            raise StorageUnavailableError() from exc
        except BotoCoreError as exc:
            raise StorageUnavailableError() from exc

    async def stat(self, key: str) -> StoredObject | None:
        def _stat():
            try:
                response = self.client.head_object(Bucket=self.bucket, Key=_key(key))
                return StoredObject(key=key, size_bytes=response["ContentLength"])
            except ClientError as exc:
                if _missing(exc):
                    return None
                raise StorageUnavailableError() from exc
            except BotoCoreError as exc:
                raise StorageUnavailableError() from exc

        return await asyncio.to_thread(_stat)

    async def write(self, key: str, data: bytes) -> StoredObject:
        try:
            await asyncio.to_thread(self.client.put_object, Bucket=self.bucket, Key=_key(key), Body=data)
        except (BotoCoreError, ClientError) as exc:
            raise StorageUnavailableError() from exc
        return StoredObject(key=key, size_bytes=len(data))

    async def write_file(self, key: str, path: Path) -> StoredObject:
        try:
            await asyncio.to_thread(
                self.client.upload_file,
                str(path),
                self.bucket,
                _key(key),
                ExtraArgs={"ContentType": mimetypes.guess_type(key)[0] or "application/octet-stream"},
                Config=TRANSFER,
            )
        except (BotoCoreError, ClientError, S3UploadFailedError) as exc:
            raise StorageUnavailableError() from exc
        size = await asyncio.to_thread(lambda: path.stat().st_size)
        return StoredObject(key=key, size_bytes=size)

    async def delete(self, keys: list[str]) -> None:
        # Удаляем временные чанки; архивирование интервью не удаляет исходные записи.
        validated = [_key(key) for key in keys]
        for start in range(0, len(validated), 1000):
            try:
                response = await asyncio.to_thread(
                    self.client.delete_objects,
                    Bucket=self.bucket,
                    Delete={"Objects": [{"Key": key} for key in validated[start : start + 1000]], "Quiet": True},
                )
                if response.get("Errors"):
                    raise StorageUnavailableError()
            except (BotoCoreError, ClientError) as exc:
                raise StorageUnavailableError() from exc

    async def serve(
        self,
        obj: StoredObject,
        *,
        filename: str,
        media_type: str | None,
        inline: bool,
        range_header: str | None = None,
    ) -> Response:
        key = _key(obj.key)
        disposition = "inline" if inline else "attachment"
        content_disposition = f"{disposition}; filename*=UTF-8''{quote(filename, safe='')}"
        content_type = media_type or mimetypes.guess_type(PurePosixPath(key).name)[0] or "application/octet-stream"
        if inline:
            # Плееру и фоновой загрузке нужен один адрес с проверкой сессии, в том числе при отдельном домене S3.
            try:
                params_with_range = {"Range": range_header} if range_header else {}
                result = await asyncio.to_thread(
                    self.client.get_object, Bucket=self.bucket, Key=key, **params_with_range
                )
            except ClientError as exc:
                if _missing(exc):
                    raise NotFoundError("File not found", code="file_not_found") from exc
                if exc.response.get("Error", {}).get("Code") == "InvalidRange":
                    response = problem(416, "invalid_range", "Range not satisfiable", "Range not satisfiable")
                    response.headers.update(
                        {**PRIVATE, "Accept-Ranges": "bytes", "Content-Range": f"bytes */{obj.size_bytes}"}
                    )
                    return response
                raise StorageUnavailableError() from exc
            except BotoCoreError as exc:
                raise StorageUnavailableError() from exc

            headers = {
                **PRIVATE,
                "Accept-Ranges": "bytes",
                "Content-Length": str(result["ContentLength"]),
                "Content-Disposition": content_disposition,
            }
            content_range = result.get("ContentRange")
            if content_range:
                headers["Content-Range"] = content_range
            return _ObjectResponse(
                result["Body"], status_code=206 if content_range else 200, headers=headers, media_type=content_type
            )

        params = {
            "Bucket": self.bucket,
            "Key": key,
            "ResponseContentDisposition": content_disposition,
            "ResponseContentType": content_type,
        }
        url = self.public_client.generate_presigned_url(
            "get_object", Params=params, ExpiresIn=self.settings.s3_presign_seconds
        )
        return RedirectResponse(url, status_code=307, headers=PRIVATE)
