"""Явная инициализация S3-корзины при запуске среды: python -m app.storage.bootstrap."""

from app.core.config import get_settings


def main() -> None:
    settings = get_settings()
    if settings.storage_backend == "s3":
        from app.storage.s3 import S3Storage

        S3Storage(settings).ensure_bucket()


if __name__ == "__main__":
    main()
