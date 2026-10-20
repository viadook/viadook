from functools import lru_cache
from pathlib import Path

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
    # Выключайте на дополнительных копиях API, подключённых к общей БД (иначе две сверки спорят, ADR 0008)
    reconciler_enabled: bool = True
    reconcile_interval_seconds: float = 2.0
    # Через сколько секунд после завершения интервью закрывать комнату (дать Egress дописать файлы)
    room_close_delay_seconds: float = 10.0

    recordings_dir: Path = Path("../../infra/data/recordings")
    # Путь, под которым Egress видит ту же папку (см. infra/docker-compose.yml)
    egress_out_dir: str = "/out"


@lru_cache
def get_settings() -> Settings:
    return Settings()
