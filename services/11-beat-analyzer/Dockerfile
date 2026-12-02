# Build for arm64:  docker buildx build --platform linux/arm64 -t beat-analyzer services/11-beat-analyzer
# UNVERIFIED: this file has not been built (no Docker on the build machine). B2 CI builds it.
FROM public.ecr.aws/lambda/python:3.12-arm64

# Static arm64 ffmpeg (the Node ffmpeg layer is not available to image Lambdas).
RUN dnf install -y tar xz && \
    curl -fsSL https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-arm64-static.tar.xz -o /tmp/ff.tar.xz && \
    tar -xJf /tmp/ff.tar.xz -C /tmp && \
    cp /tmp/ffmpeg-*-arm64-static/ffmpeg /usr/local/bin/ffmpeg && \
    rm -rf /tmp/ff.tar.xz /tmp/ffmpeg-* && dnf clean all

COPY requirements.txt ${LAMBDA_TASK_ROOT}/
RUN pip install --no-cache-dir -r requirements.txt

COPY beat ${LAMBDA_TASK_ROOT}/beat
COPY handler.py warm.py ${LAMBDA_TASK_ROOT}/

# Pre-warm numba so the first request does not compile. Generic CPU so the cache works on any Graviton.
ENV NUMBA_CPU_NAME=generic NUMBA_BAKED_CACHE=/opt/numba-cache FFMPEG_BIN=/usr/local/bin/ffmpeg
# shortcut: the CI build runs arm64 under QEMU, where librosa gave non-finite numbers ("Input must be finite") and failed the
# build. A failed warm-up only skips the cache (the first request compiles instead). Remove "|| ..." when CI builds on a native arm64 runner.
RUN NUMBA_CACHE_DIR=/opt/numba-cache python warm.py || echo "WARN: numba pre-warm failed, first request will compile"

# Runtime cache dir is /tmp (read-only image); handler copies the baked cache there before importing librosa.
ENV NUMBA_CACHE_DIR=/tmp/numba-cache
CMD ["handler.handler"]
