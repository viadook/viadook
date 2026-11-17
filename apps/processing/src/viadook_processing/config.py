from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PROCESSING_", env_file=".env", extra="ignore")

    database_url: str = "postgresql://processing:processing_dev_password@localhost:55442/processing"
    api_token: SecretStr = Field(min_length=16)
    s3_endpoint_url: str = "http://localhost:9000"
    s3_access_key_id: str
    s3_secret_access_key: SecretStr
    s3_region: str = "us-east-1"
    s3_bucket: str = "viadook-recordings"
    lease_seconds: int = Field(default=60, ge=3)
    max_attempts: int = Field(default=3, ge=1, le=10)
    job_timeout_seconds: int = Field(default=7200, ge=1)
    max_bundle_bytes: int = Field(default=16 * 1024 * 1024, ge=1)
    ffmpeg: str = "ffmpeg"
    models_dir: Path = Path("models")
    whisper_model: str = "small"
    cpu_threads: int = Field(default=4, ge=1)
    worker_enabled: bool = True
