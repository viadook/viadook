from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="UX_", extra="ignore")

    database_url: str = "postgresql+asyncpg://ux:ux_dev_password@localhost:55442/ux"
    # Адреса, с которых разрешены изменяющие запросы (проверка Origin, защита от CSRF)
    allowed_origins: list[str] = ["http://localhost:3000"]
    # Публичный базовый адрес веба: из него строятся ссылки для респондента и приглашения
    web_base_url: str = "http://localhost:3000"

    session_cookie_name: str = "ux_session"
    session_ttl_days: int = 14
    cookie_secure: bool = False  # True за HTTPS
    invite_ttl_days: int = 7
    respondent_link_ttl_days: int = 7
    login_max_failures: int = 5
    login_window_minutes: int = 15

    # LiveKit: адрес для браузеров и адрес для вызовов API с сервера
    livekit_public_url: str = "ws://localhost:7880"
    livekit_api_url: str = "http://localhost:7880"
    livekit_api_key: str = "devkey"
    livekit_api_secret: str = "devsecret_devsecret_devsecret_devsecret"
    livekit_token_ttl_minutes: int = 10
    # "livekit" — настоящий сервер, "fake" — заглушка для тестов и работы без Docker
    media_backend: str = "livekit"
    # Выключайте на дополнительных копиях API, подключённых к общей БД (иначе две сверки спорят)
    reconciler_enabled: bool = True
    reconcile_interval_seconds: float = 2.0
    # Через сколько секунд после завершения интервью закрывать комнату (дать Egress дописать файлы)
    room_close_delay_seconds: float = 10.0

    # Запись на устройстве участника (LOCAL_RECORDING.md)
    local_recording_enabled: bool = True
    local_chunk_max_bytes: int = 32 * 1024 * 1024
    local_recording_max_chunks: int = 20_000  # при куске в 4 с — больше 20 часов
    local_recording_max_bytes: int = 24 * 1024**3
    local_upload_grace_hours: int = 72  # сколько после конца интервью принимаем недогруженные куски
    local_stale_minutes: int = 30  # без новых кусков столько — склеиваем непрерывное начало (INCOMPLETE)
    clock_max_skew_seconds: int = 600  # больше — часы устройства считаем неисправными
    # Внешняя программа ffmpeg: ремукс WebM (длительность и индекс перемотки) и расшифровка звука для совмещения.
    # Не найдена — эти шаги пропускаются, запись и загрузка работают.
    ffmpeg_path: str = "ffmpeg"
    postprocess_enabled: bool = True
    postprocess_interval_seconds: float = 10.0

    # Экспериментальный прототип анализа (ANALYSIS_FORMAT.md §7): отдельный сервис, одна задача за раз.
    # Модели (face_landmarker.task, whisper-<имя>/) лежат в models_dir; нет модели — модуль пропускается, отчёт строится
    # по остальным.
    analysis_poll_seconds: float = 5.0
    analysis_models_dir: Path = Path("../../infra/data/models")
    analysis_whisper_model: str = "small"
    analysis_language: str = "ru"
    analysis_cpu_threads: int = 4
    analysis_vad: str = "auto"  # auto — Silero, если установлена; energy — только по громкости (для тестов)
    analysis_timeout_seconds: int = 4 * 3600
    analysis_stale_seconds: int = 120  # столько без сигнала от воркера — запуск считается оборванным
    analysis_max_attempts: int = 2

    recordings_dir: Path = Path("../../infra/data/recordings")
    # Путь, под которым Egress видит ту же папку (см. infra/docker-compose.yml)
    egress_out_dir: str = "/out"

    storage_backend: Literal["local", "s3"] = "local"
    s3_endpoint_url: str | None = None
    # Адрес для браузера может отличаться от адреса внутри Compose; ссылки подписываются для него отдельно.
    s3_public_endpoint_url: str | None = None
    s3_egress_endpoint_url: str | None = None
    s3_bucket: str = "viadook-recordings"
    s3_region: str = "us-east-1"
    s3_access_key: str = ""
    s3_secret_key: SecretStr = SecretStr("")
    s3_presign_seconds: int = 3600


@lru_cache
def get_settings() -> Settings:
    return Settings()
