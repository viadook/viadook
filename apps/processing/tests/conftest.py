import os
from uuid import uuid4

import asyncpg
import pytest
from pydantic import SecretStr

from viadook_processing.config import Settings
from viadook_processing.store import Store


@pytest.fixture
def settings() -> Settings:
    return Settings(
        api_token=SecretStr("viadook_test_processing_token"),
        s3_access_key_id="viadook_dev",
        s3_secret_access_key=SecretStr("viadook_dev_storage_password"),
        s3_endpoint_url=os.getenv("PROCESSING_TEST_S3_ENDPOINT_URL", "http://localhost:59000"),
        lease_seconds=3,
        max_attempts=2,
        worker_enabled=False,
    )


@pytest.fixture
async def store(settings):
    dsn = os.getenv("PROCESSING_TEST_DATABASE_URL")
    if not dsn:
        pytest.skip("PROCESSING_TEST_DATABASE_URL is not set")
    schema = "processing_test_" + uuid4().hex
    admin = await asyncpg.connect(dsn)
    await admin.execute(f'CREATE SCHEMA "{schema}"')
    pool = await asyncpg.create_pool(dsn, min_size=1, max_size=6, server_settings={"search_path": schema})
    assert pool is not None
    instance = Store(pool, settings.lease_seconds, settings.max_attempts)
    await instance.bootstrap()
    try:
        yield instance
    finally:
        await pool.close()
        await admin.execute(f'DROP SCHEMA "{schema}" CASCADE')
        await admin.close()
