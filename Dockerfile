# The public site in one container, for hosts that run a single one: nginx serves
# the page and passes API calls on to the server, which nothing else can reach.
# Its limits are in deploy/public-site.settings.
#
# For a copy of your own, use docker-compose.yml.

# ---- page ----------------------------------------------------------------------
FROM node:24-alpine AS page
WORKDIR /src/frontend
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY frontend/ ./
# The threat-model page renders the README.
COPY README.md /src/README.md
COPY deploy/public-site.settings /src/deploy/public-site.settings
RUN npm run build:public \
 && node scripts/nginx-headers.mjs > /src/security-headers.conf

# ---- server packages -----------------------------------------------------------
FROM python:3.14-slim AS packages
ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
COPY backend/requirements.txt backend/constraints.txt /build/
RUN /opt/venv/bin/pip install -r /build/requirements.txt -c /build/constraints.txt

# ---- runtime: no build tools, no admin rights ----------------------------------
FROM python:3.14-slim AS runtime
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends nginx \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir /data \
 && chown 1001:1001 /data
COPY --from=packages /opt/venv /opt/venv
COPY backend/app /srv/app
COPY deploy/start.py deploy/nginx.conf deploy/public-site.settings /srv/deploy/
COPY --from=page /src/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=page /src/frontend/dist /usr/share/nginx/html
WORKDIR /srv

# It works with any other user id too. It writes to DATA_DIR and /tmp only.
USER 1001:1001
EXPOSE 8080
CMD ["python", "deploy/start.py"]
