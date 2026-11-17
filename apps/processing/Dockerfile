# syntax=docker/dockerfile:1.7
# Сборка из корня репозитория: docker build -f apps/processing/Dockerfile .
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
COPY --from=ghcr.io/astral-sh/uv:0.12.24 /uv /usr/local/bin/uv
WORKDIR /repo/apps/processing
COPY packages/contracts /repo/packages/contracts
COPY apps/processing/pyproject.toml apps/processing/uv.lock ./
COPY apps/processing/src ./src
COPY apps/processing/scripts ./scripts
ARG INSTALL_ANALYSIS=false
RUN if [ "$INSTALL_ANALYSIS" = "true" ]; then uv sync --frozen --no-dev --extra analysis; else uv sync --frozen --no-dev; fi
RUN useradd --system --uid 10002 processing && mkdir -p /data/models && chown processing /data/models
USER processing
EXPOSE 8090
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8090/health', timeout=4)"
CMD ["uvicorn", "viadook_processing.main:app", "--host", "0.0.0.0", "--port", "8090"]
