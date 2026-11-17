"""S3 streaming transfers. Downloaded bytes are validated before algorithm execution."""

import hashlib
from pathlib import Path

import boto3
from botocore.config import Config
from viadook_contracts.jobs import ObjectRef, ResultFile

from viadook_processing.config import Settings


class ObjectIntegrityError(Exception):
    pass


class Objects:
    def __init__(self, settings: Settings):
        self.bucket = settings.s3_bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url,
            aws_access_key_id=settings.s3_access_key_id,
            aws_secret_access_key=settings.s3_secret_access_key.get_secret_value(),
            region_name=settings.s3_region,
            config=Config(
                signature_version="s3v4",
                connect_timeout=10,
                read_timeout=60,
                retries={"max_attempts": 3, "mode": "standard"},
                s3={"addressing_style": "path"},
            ),
        )

    def download(self, ref: ObjectRef, target: Path, max_bytes: int | None = None) -> Path:
        if ref.bucket != self.bucket:
            raise ObjectIntegrityError("bucket_not_allowed")
        if max_bytes is not None and ref.size_bytes > max_bytes:
            raise ObjectIntegrityError("object_too_large")
        response = self.client.get_object(Bucket=ref.bucket, Key=ref.key)
        body = response["Body"]
        digest = hashlib.sha256()
        size = 0
        try:
            if response["ContentLength"] != ref.size_bytes:
                raise ObjectIntegrityError("size_mismatch")
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("wb") as dest:
                for chunk in body.iter_chunks(chunk_size=1024 * 1024):
                    size += len(chunk)
                    if size > ref.size_bytes:
                        raise ObjectIntegrityError("size_mismatch")
                    digest.update(chunk)
                    dest.write(chunk)
            if size != ref.size_bytes:
                raise ObjectIntegrityError("size_mismatch")
            if ref.sha256 is not None and digest.hexdigest() != ref.sha256:
                raise ObjectIntegrityError("checksum_mismatch")
            return target
        except BaseException:
            target.unlink(missing_ok=True)
            raise
        finally:
            body.close()

    def upload(self, path: Path, key: str) -> ResultFile:
        # A new attempt owns a disjoint prefix; old workers cannot overwrite its files.
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
            handle.seek(0)
            self.client.upload_fileobj(handle, self.bucket, key)
        return ResultFile(name=path.name, key=key, size_bytes=path.stat().st_size, sha256=digest.hexdigest())
