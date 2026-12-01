# syntax=docker/dockerfile:1
# Build context: the repository root (the threat-model page renders README.md).

# ---- build: bundle the frontend and generate nginx security headers ----------
FROM node:24-alpine AS build
WORKDIR /src/frontend
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY frontend/ ./
COPY README.md /src/README.md
RUN npm run build \
 && node scripts/nginx-headers.mjs > /src/security-headers.conf

# ---- runtime: static files served by unprivileged nginx ----------------------
FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /src/frontend/dist /usr/share/nginx/html
EXPOSE 8080
