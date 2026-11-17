"""Real object storage transfers, integrity checks and cleanup on corrupt input."""

import hashlib
import os
from uuid import uuid4

import pytest
from viadook_contracts.jobs import ObjectRef

from viadook_processing.objects import ObjectIntegrityError, Objects


@pytest.fixture
def objects(settings):
    if not os.getenv("PROCESSING_TEST_S3_ENDPOINT_URL"):
        pytest.skip("Set PROCESSING_TEST_S3_ENDPOINT_URL to test real S3")
    settings.s3_bucket = "viadook-processing-test-" + uuid4().hex
    backend = Objects(settings)
    backend.client.create_bucket(Bucket=backend.bucket)
    try:
        yield backend
    finally:
        response = backend.client.list_objects_v2(Bucket=backend.bucket)
        for item in response.get("Contents", []):
            backend.client.delete_object(Bucket=backend.bucket, Key=item["Key"])
        backend.client.delete_bucket(Bucket=backend.bucket)


@pytest.mark.s3
def test_s3_round_trip_and_integrity_failures(objects, tmp_path):
    source = tmp_path / "source.json"
    data = b'{"test": "fixture"}'
    source.write_bytes(data)
    uploaded = objects.upload(source, "isolated/report.json")
    assert uploaded.size_bytes == len(data)
    assert uploaded.sha256 == hashlib.sha256(data).hexdigest()
    ref = ObjectRef(bucket=objects.bucket, key=uploaded.key, size_bytes=uploaded.size_bytes, sha256=uploaded.sha256)
    target = tmp_path / "download.json"
    assert objects.download(ref, target).read_bytes() == data
    assert objects.download(ref.model_copy(update={"sha256": None}), target).read_bytes() == data
    for bad in [ref.model_copy(update={"sha256": "0" * 64}), ref.model_copy(update={"size_bytes": 1})]:
        with pytest.raises(ObjectIntegrityError):
            objects.download(bad, target)
        assert not target.exists()
    with pytest.raises(ObjectIntegrityError, match="bucket_not_allowed"):
        objects.download(ref.model_copy(update={"bucket": "another-workspace"}), target)
    with pytest.raises(ObjectIntegrityError, match="object_too_large"):
        objects.download(ref, target, max_bytes=1)
