"""Общий контракт хранилищ проверяется на диске и, по запросу, на настоящем S3."""

import importlib
import importlib.util
import os
import uuid

import boto3
import pytest
from pydantic import SecretStr

from app.core.config import Settings
from app.storage.local import LocalStorage


@pytest.fixture(params=["local", "s3"])
def object_backend(request, tmp_path):
    if request.param == "local":
        return LocalStorage(tmp_path / "objects", "/out")
    endpoint = os.environ.get("UX_TEST_S3_ENDPOINT_URL")
    if endpoint is None:
        pytest.skip("Set UX_TEST_S3_ENDPOINT_URL to test a real S3 server")
    spec = importlib.util.find_spec("app.storage.s3")
    assert spec is not None, "An S3 backend is required to move recordings off the API disk"
    module = importlib.import_module("app.storage.s3")
    backend = module.S3Storage(
        Settings(
            s3_endpoint_url=endpoint,
            s3_public_endpoint_url=endpoint,
            s3_bucket="viadook-test-" + uuid.uuid4().hex,
            s3_access_key="viadook_dev",
            s3_secret_key=SecretStr("viadook_dev_storage_password"),
        )
    )
    backend.ensure_bucket()
    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id="viadook_dev",
        aws_secret_access_key="viadook_dev_storage_password",
        region_name="us-east-1",
    )

    def cleanup():
        for page in client.get_paginator("list_objects_v2").paginate(Bucket=backend.bucket):
            objects = [{"Key": item["Key"]} for item in page.get("Contents", [])]
            if objects:
                client.delete_objects(Bucket=backend.bucket, Delete={"Objects": objects})
        client.delete_bucket(Bucket=backend.bucket)

    request.addfinalizer(cleanup)
    return backend
