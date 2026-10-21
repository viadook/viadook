# API сервиса. Сборка из папки apps/api: docker build -t viadook-api apps/api
FROM python:3.13-slim-bookworm
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/srv/.venv \
    PATH="/srv/.venv/bin:$PATH"
# ffmpeg — внешняя программа для записей с устройств (docs/LICENSES.md: выбор сборки за владельцем продукта)
ARG INSTALL_FFMPEG=true
RUN if [ "$INSTALL_FFMPEG" = "true" ]; then       apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*;     fi
# Анализ записей (расшифровка и лицо): тяжёлые библиотеки (~1 ГБ) и веса моделей отдельно, см. docs/DEPLOY.md и docs/LICENSES.md
ARG INSTALL_ANALYSIS=false
COPY --from=ghcr.io/astral-sh/uv:0.12.24 /uv /usr/local/bin/uv
WORKDIR /srv
# Зависимости отдельным слоем: пересобираются только при изменении lock-файла
COPY pyproject.toml uv.lock ./
RUN if [ "$INSTALL_ANALYSIS" = "true" ]; then uv sync --frozen --no-dev --no-install-project --extra analysis; \n    else uv sync --frozen --no-dev --no-install-project; fi
COPY alembic.ini docker-entrypoint.sh ./
COPY app ./app
COPY migrations ./migrations
COPY scripts/download_analysis_models.py ./scripts/download_analysis_models.py
RUN useradd --system --uid 10001 api && mkdir -p /data/recordings /data/models && chown api /data/recordings /data/models
USER api
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/api/v1/health', timeout=4)"
ENTRYPOINT ["./docker-entrypoint.sh"]
