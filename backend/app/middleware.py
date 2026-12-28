"""Pure-ASGI middleware: body size limit, no-store caching, and safe access logs."""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Mapping
from dataclasses import dataclass

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .ratelimit import RateLimiter, client_ip

log = logging.getLogger("burnbox.access")


async def _send_json(send: Send, status: int, detail: str, extra_headers: list | None = None) -> None:
    body = json.dumps({"detail": detail}).encode()
    headers = [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode()),
        (b"connection", b"close"),
        *(extra_headers or []),
    ]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": body})


class BodySizeLimitMiddleware:
    """Reject request bodies over `max_bytes` without reading the whole body.

    - A Content-Length over the limit is rejected before reading any body bytes.
    - Bodies without Content-Length (chunked) are read chunk by chunk and rejected
      as soon as the running total passes the limit.
    - Paths in `small_bodies` have their own, small limit and take no upload slot,
      so they still work while uploads keep the server busy.
    """

    def __init__(
        self, app: ASGIApp, max_bytes: int, max_concurrent: int = 16, small_bodies: Mapping[str, int] | None = None
    ) -> None:
        if max_concurrent <= 0:
            raise ValueError("max_concurrent must be positive")
        self.app = app
        self.max_bytes = max_bytes
        # Each upload is buffered in memory (up to max_bytes, plus parsing
        # copies). Many slow uploads at once from many IPs could exhaust memory
        # and crash the server, so only this many bodies are handled at a time;
        # the rest get a quick 503 with Retry-After.
        self.max_concurrent = max_concurrent
        self.in_flight = 0
        self.small_bodies = dict(small_bodies or {})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        small = self.small_bodies.get(scope.get("path", "").rstrip("/"))
        limit = self.max_bytes if small is None else small
        headers = dict(scope.get("headers") or [])
        content_length = headers.get(b"content-length")
        if content_length is not None:
            try:
                declared = int(content_length)
            except ValueError:
                await _send_json(send, 400, "Invalid Content-Length")
                return
            if declared > limit:
                await _send_json(send, 413, "Payload too large")
                return

        if scope["method"] not in ("POST", "PUT", "PATCH"):
            await self.app(scope, receive, send)
            return
        if small is not None:
            await self._buffered(scope, receive, send, limit)
            return
        if self.in_flight >= self.max_concurrent:
            await _send_json(send, 503, "Server busy. Try again shortly.", [(b"retry-after", b"5")])
            return
        self.in_flight += 1
        try:
            await self._buffered(scope, receive, send, limit)
        finally:
            self.in_flight -= 1

    async def _buffered(self, scope: Scope, receive: Receive, send: Send, limit: int) -> None:
        # Read the body up to the limit, then replay it to the app.
        chunks: list[bytes] = []
        total = 0
        more = True
        while more:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            total += len(chunk)
            if total > limit:
                await _send_json(send, 413, "Payload too large")
                return
            chunks.append(chunk)
            more = message.get("more_body", False)

        body = b"".join(chunks)
        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await receive()

        await self.app(scope, replay, send)


@dataclass(frozen=True)
class RateLimitRule:
    method: str
    path: re.Pattern[str]
    bucket: str
    limit: int


class RateLimitMiddleware:
    """Per-IP rate limiting that runs BEFORE the request body is read.

    Doing this in middleware (rather than a FastAPI dependency) means a client
    that is already over its limit cannot make the server buffer, parse and
    decode up to 10 MB per request: it gets a 429 straight away. Every request
    that matches a rule counts, including ones that later fail validation or 404.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        limiter: RateLimiter,
        rules: list[RateLimitRule],
        window_seconds: float,
        trusted_proxy_count: int = 0,
    ) -> None:
        for rule in rules:
            if rule.limit <= 0:
                raise ValueError("rate limits must be positive")
        if window_seconds <= 0:
            raise ValueError("rate limit window must be positive")
        self.app = app
        self.limiter = limiter
        self.rules = rules
        self.window = window_seconds
        self.trusted_proxy_count = trusted_proxy_count

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            for rule in self.rules:
                if scope["method"] == rule.method and rule.path.fullmatch(scope["path"]):
                    ip = client_ip(scope, self.trusted_proxy_count)
                    result = await self.limiter.hit(f"{rule.bucket}:{ip}", rule.limit, self.window)
                    if not result.allowed:
                        await _send_json(
                            send, 429, "Too many requests",
                            [(b"retry-after", result.retry_after_header.encode())],
                        )
                        return
                    break
        await self.app(scope, receive, send)


# Sent on every response. The API only serves JSON, so its CSP forbids
# everything. The HTML page's own headers are defined in
# frontend/security-headers.js (see SECURITY_REVIEW.md).
SECURITY_HEADERS: list[tuple[bytes, bytes]] = [
    (b"cache-control", b"no-store"),
    (b"pragma", b"no-cache"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-content-type-options", b"nosniff"),
    # Browsers ignore HSTS over plain HTTP, so this is safe in dev and takes
    # effect once served over HTTPS.
    (b"strict-transport-security", b"max-age=63072000; includeSubDomains"),
    (b"content-security-policy",
     b"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"),
    (b"x-frame-options", b"DENY"),
    (b"cross-origin-opener-policy", b"same-origin"),
    (b"cross-origin-resource-policy", b"same-origin"),
    (b"permissions-policy", b"camera=(), microphone=(), geolocation=(), interest-cohort=()"),
]
_SECURITY_HEADER_NAMES = {k for k, _ in SECURITY_HEADERS}


class SecurityHeadersMiddleware:
    """Add security headers (no-store, nosniff, HSTS, CSP, no-referrer, ...) to
    every response, including errors, 413s and 429s."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = [
                    (k, v) for k, v in message.get("headers", [])
                    if k.lower() not in _SECURITY_HEADER_NAMES
                ]
                message = {**message, "headers": headers + SECURITY_HEADERS}
            await send(message)

        await self.app(scope, receive, send_with_headers)


class SafeAccessLogMiddleware:
    """Access log that records the route template (e.g. /api/pastes/{paste_id}),
    never the concrete path, query string, or body. Use this instead of
    uvicorn's access log, which logs full URLs."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        start = time.perf_counter()
        status = 0

        async def capture(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, capture)
        finally:
            route = scope.get("route")
            template = getattr(route, "path", None) or "<unmatched>"
            log.info("%s %s %s %.1fms", scope["method"], template, status,
                     (time.perf_counter() - start) * 1000)
