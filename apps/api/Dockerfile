# syntax=docker/dockerfile:1.7
# API и экспериментальный обработчик используют одну сборку FFmpeg без GPL-компонентов.
FROM python:3.13-slim-bookworm AS ffmpeg-build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config \
    && rm -rf /var/lib/apt/lists/*
# Исходники официального тега FFmpeg 8.1.3, проверяются до распаковки.
ADD --checksum=sha256:09f990289327d3ebfedf4fc15cae3f884a65dab7a5aac7bbb5b01ff83900efd9 \
    https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/refs/tags/n8.1.3 /tmp/ffmpeg.tar.gz
WORKDIR /tmp/ffmpeg
RUN tar -xzf /tmp/ffmpeg.tar.gz --strip-components=1 \
    && ./configure --prefix=/opt/ffmpeg --enable-shared --disable-static \
       --disable-gpl --disable-nonfree --disable-autodetect --disable-network \
       --disable-doc --disable-debug --disable-ffplay --disable-x86asm \
    && make -j"$(nproc)" && make install \
    && mkdir -p /opt/ffmpeg/share/source \
    && cp COPYING.LGPLv2.1 /opt/ffmpeg/share/ \
    && cp /tmp/ffmpeg.tar.gz /opt/ffmpeg/share/source/

FROM python:3.13-slim-bookworm
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/srv/.venv \
    PATH="/srv/.venv/bin:/opt/ffmpeg/bin:$PATH" \
    LD_LIBRARY_PATH=/opt/ffmpeg/lib
COPY --from=ffmpeg-build /opt/ffmpeg /opt/ffmpeg
RUN ffmpeg -version && ffprobe -version \
    && ffmpeg -hide_banner -L 2>&1 | tr '\n' ' ' | grep -q 'GNU Lesser General Public License'
# Анализ записей (расшифровка и лицо): тяжёлые библиотеки (~1 ГБ) и веса моделей отдельно, см. docs/DEPLOY.md и docs/LICENSES.md
ARG INSTALL_ANALYSIS=false
COPY --from=ghcr.io/astral-sh/uv:0.12.24 /uv /usr/local/bin/uv
WORKDIR /srv
# Зависимости отдельным слоем: пересобираются только при изменении lock-файла
COPY pyproject.toml uv.lock ./
RUN if [ "$INSTALL_ANALYSIS" = "true" ]; then \
      uv sync --frozen --no-dev --no-install-project --extra analysis; \
    else \
      uv sync --frozen --no-dev --no-install-project; \
    fi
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
