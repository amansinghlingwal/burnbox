# syntax=docker/dockerfile:1

# ---- build: install dependencies into a virtualenv ---------------------------
FROM python:3.14-slim AS build
ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
COPY requirements.txt constraints.txt /build/
RUN pip install -r /build/requirements.txt -c /build/constraints.txt

# ---- runtime: slim image, no build tools, non-root ---------------------------
FROM python:3.14-slim AS runtime
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    BURNBOX_DB=/data/burnbox.db

RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin burnbox \
 && mkdir /data \
 && chown burnbox:burnbox /data

COPY --from=build /opt/venv /opt/venv
COPY app /srv/app
WORKDIR /srv

USER burnbox
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request, sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3).status == 200 else 1)"]

# - One worker: the rate limiter is in-process (see README, "Known limitations").
# - --no-access-log: uvicorn's access log prints full paths (paste ids); the app
#   logs route templates instead.
# - --no-proxy-headers: the app reads X-Forwarded-For itself, only when
#   TRUSTED_PROXY_COUNT is set.
CMD ["uvicorn", "--factory", "app.main:create_app", \
     "--host", "0.0.0.0", "--port", "8000", "--workers", "1", \
     "--no-access-log", "--no-proxy-headers", "--no-server-header"]
