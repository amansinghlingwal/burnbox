"""burnbox API: stores and serves opaque encrypted pastes.

Zero-knowledge: the server only handles ciphertext, IV and salt. It never
receives plaintext or keys (the key lives in the URL fragment, which browsers
never send to the server).
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import math
import os
import re
import secrets
from datetime import datetime, timezone
from typing import Annotated

from fastapi import FastAPI, HTTPException, Path, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response

from .middleware import (
    BodySizeLimitMiddleware,
    RateLimitMiddleware,
    RateLimitRule,
    SafeAccessLogMiddleware,
    SecurityHeadersMiddleware,
)
from .budget import EgressBudget, UploadBudget
from .ratelimit import InMemorySlidingWindowLimiter, RateLimiter, client_ip
from .schemas import (
    GCM_TAG_BYTES,
    MAX_EXPIRES_SECONDS,
    MAX_VIEWS,
    PASTE_ID_PATTERN,
    CreatePasteRequest,
    CreatePasteResponse,
    OwnerPaste,
    OwnerPastesResponse,
    PasteResponse,
    ReportRequest,
    b64decode,
    b64url_encode,
)
from .store import PasteInfo, PasteStore, StorageFullError

log = logging.getLogger("burnbox")

MAX_BODY_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_CONTENT_BYTES = 7 * 1024 * 1024  # the page's own limit; a lower one can be set
MIN_EXPIRY_LIMIT_SECONDS = 600  # the shortest lifetime the page offers
# What the browser adds to the content: a 5-byte prefix and a header of up to
# 4096 bytes (it holds the file name) before encrypting, then the GCM tag.
ENVELOPE_BYTES = 5 + 4096 + GCM_TAG_BYTES
REQUEST_JSON_BYTES = 1024  # the JSON around the ciphertext in an upload
REPORT_BODY_BYTES = 1024
MAX_STORAGE_BYTES = 1024 * 1024 * 1024  # 1 GiB of live ciphertext
CLEANUP_INTERVAL_SECONDS = 60
CREATE_LIMIT_PER_MINUTE = 10
READ_LIMIT_PER_MINUTE = 30
RATE_WINDOW_SECONDS = 60
STORAGE_FULL_RETRY_AFTER = "60"
# Egress (bytes sent out). See budget.py for why request counts aren't enough.
CLIENT_EGRESS_BYTES = 200 * 1024 * 1024            # per client IP...
CLIENT_EGRESS_WINDOW_SECONDS = 3600                # ...per hour
SERVER_EGRESS_BYTES = 20 * 1024 * 1024 * 1024      # whole server...
SERVER_EGRESS_WINDOW_SECONDS = 86_400              # ...per day
CLIENT_UPLOAD_WINDOW_SECONDS = 3600                # upload allowance per client IP and hour
MAX_CONCURRENT_UPLOADS = 16


def _int_from_env(name: str, default: int | None, *, minimum: int, maximum: int | None = None) -> int | None:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    allowed = f">= {minimum}" if maximum is None else f"from {minimum} to {maximum}"
    try:
        value = int(raw)
    except ValueError:
        raise ValueError(f"{name} must be an integer {allowed}") from None
    if value < minimum or (maximum is not None and value > maximum):
        raise ValueError(f"{name} must be an integer {allowed}")
    return value


def _flag_from_env(name: str) -> bool:
    raw = os.environ.get(name, "").strip()
    if raw not in ("", "0", "1"):
        raise ValueError(f"{name} must be 1 or 0")
    return raw == "1"


PasteId = Annotated[str, Path(pattern=PASTE_ID_PATTERN)]

NOT_FOUND = "Paste not found"

# ---- owner tokens -------------------------------------------------------------
# A 256-bit random token returned once at creation. Only SHA-256(token) is
# stored; with 256 bits of entropy a fast hash is enough (nothing to guess).
# The token lets its holder list and burn the paste. It is NOT an encryption key.
OWNER_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")


def new_owner_token() -> str:
    return secrets.token_urlsafe(32)


def hash_owner_token(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


def owner_hash_from_request(request: Request) -> bytes:
    """Read `Authorization: Bearer <token>`. Missing -> 401; anything else that
    is not a valid token for some paste -> 404 (same as a wrong token).
    The token itself never appears in errors or logs."""
    header = request.headers.get("authorization")
    if not header:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Owner token required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    scheme, _, token = header.partition(" ")
    token = token.strip()
    if scheme.lower() != "bearer" or not OWNER_TOKEN_RE.fullmatch(token):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return hash_owner_token(token)


def _wire_bytes(ciphertext_bytes: int) -> int:
    """Response size for a paste: base64 grows data by 4/3, plus the JSON around it."""
    return (ciphertext_bytes + 2) // 3 * 4 + 256


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _owner_view(info: PasteInfo) -> OwnerPaste:
    return OwnerPaste(
        id=info.id,
        created_at=_iso(info.created_at),
        expires_at=_iso(info.expires_at),
        max_views=info.max_views,
        views=info.views,
        status=info.status,
    )


async def _cleanup_loop(
    store: PasteStore, limiter: RateLimiter, interval: float, *budgets: EgressBudget | UploadBudget | None
) -> None:
    while True:
        await asyncio.sleep(interval)
        try:
            removed = await asyncio.to_thread(store.purge_expired)
            if removed:
                log.info("cleanup: removed %d expired paste(s)", removed)
            # Purge old page images (incl. deleted ciphertext) from the -wal file.
            await asyncio.to_thread(store.checkpoint)
            await limiter.sweep()
            for budget in budgets:
                if budget is not None:
                    budget.sweep()
        except Exception:
            # Log only the exception type, never data.
            log.exception("cleanup: failed")


def create_app(
    db_path: str | None = None,
    *,
    store: PasteStore | None = None,
    max_body_bytes: int = MAX_BODY_BYTES,
    cleanup_interval: float = CLEANUP_INTERVAL_SECONDS,
    rate_limiter: RateLimiter | None = None,
    trusted_proxy_count: int | None = None,
    create_limit: int = CREATE_LIMIT_PER_MINUTE,
    read_limit: int = READ_LIMIT_PER_MINUTE,
    rate_window: float = RATE_WINDOW_SECONDS,
    egress_budget: EgressBudget | None = None,
    max_concurrent_uploads: int | None = None,
    max_content_bytes: int | None = None,
    max_expiry_seconds: int | None = None,
    max_views: int | None = None,
    upload_budget: UploadBudget | None = None,
    reports: bool | None = None,
) -> FastAPI:
    if store is None:
        store = PasteStore(
            db_path or os.environ.get("BURNBOX_DB", "burnbox.db"),
            max_total_bytes=_int_from_env("BURNBOX_MAX_STORAGE_BYTES", MAX_STORAGE_BYTES, minimum=1),
        )
    if rate_limiter is None:
        rate_limiter = InMemorySlidingWindowLimiter()
    if trusted_proxy_count is None:
        trusted_proxy_count = _int_from_env("TRUSTED_PROXY_COUNT", 0, minimum=0)
    if egress_budget is None:
        egress_budget = EgressBudget(
            per_client_bytes=_int_from_env("BURNBOX_CLIENT_EGRESS_BYTES_PER_HOUR", CLIENT_EGRESS_BYTES, minimum=1),
            per_client_window=CLIENT_EGRESS_WINDOW_SECONDS,
            server_bytes=_int_from_env("BURNBOX_MAX_EGRESS_BYTES_PER_DAY", SERVER_EGRESS_BYTES, minimum=1),
            server_window=SERVER_EGRESS_WINDOW_SECONDS,
        )
    if upload_budget is None:
        allowance = _int_from_env("BURNBOX_CLIENT_UPLOAD_BYTES_PER_HOUR", None, minimum=1)
        if allowance is not None:
            upload_budget = UploadBudget(per_client_bytes=allowance, window=CLIENT_UPLOAD_WINDOW_SECONDS)
    if max_concurrent_uploads is None:
        max_concurrent_uploads = _int_from_env("BURNBOX_MAX_CONCURRENT_UPLOADS", MAX_CONCURRENT_UPLOADS, minimum=1)
    if max_content_bytes is None:
        max_content_bytes = _int_from_env("BURNBOX_MAX_CONTENT_BYTES", None, minimum=1, maximum=MAX_CONTENT_BYTES)
    if max_expiry_seconds is None:
        max_expiry_seconds = _int_from_env(
            "BURNBOX_MAX_EXPIRY_SECONDS", MAX_EXPIRES_SECONDS, minimum=MIN_EXPIRY_LIMIT_SECONDS, maximum=MAX_EXPIRES_SECONDS)
    if max_views is None:
        max_views = _int_from_env("BURNBOX_MAX_VIEWS", MAX_VIEWS, minimum=1, maximum=MAX_VIEWS)
    if reports is None:
        reports = _flag_from_env("BURNBOX_REPORTS")
    if max_content_bytes is not None:
        # Base64 grows the ciphertext by 4/3. A longer body can't be valid, so
        # it is refused before it is read.
        longest = (max_content_bytes + ENVELOPE_BYTES + 2) // 3 * 4 + REQUEST_JSON_BYTES
        max_body_bytes = min(max_body_bytes, longest)

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI):
        task = asyncio.create_task(_cleanup_loop(store, rate_limiter, cleanup_interval, egress_budget, upload_budget))
        try:
            yield
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    app = FastAPI(title="burnbox", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.store = store

    # The last-added middleware is outermost:
    #   access log -> security headers -> rate limit -> body size limit -> app
    # - Headers wrap everything, so 413/429 responses get them too.
    # - The rate limit runs before any body bytes are read.
    app.add_middleware(
        BodySizeLimitMiddleware,
        max_bytes=max_body_bytes,
        max_concurrent=max_concurrent_uploads,
        small_bodies={"/api/reports": REPORT_BODY_BYTES},
    )
    app.add_middleware(
        RateLimitMiddleware,
        limiter=rate_limiter,
        rules=[
            RateLimitRule("POST", re.compile(r"/api/pastes/?"), "create", create_limit),
            RateLimitRule("GET", re.compile(r"/api/pastes/[^/]+"), "read", read_limit),
            # Owner endpoints: same limits as reading and creating.
            RateLimitRule("GET", re.compile(r"/api/owner/pastes/?"), "owner-read", read_limit),
            RateLimitRule("DELETE", re.compile(r"/api/owner/pastes/[^/]+"), "owner-burn", create_limit),
            RateLimitRule("POST", re.compile(r"/api/reports/?"), "report", create_limit),
        ],
        window_seconds=rate_window,
        trusted_proxy_count=trusted_proxy_count,
    )
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(SafeAccessLogMiddleware)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        # FastAPI's default 422 echoes the submitted input. Return only the
        # field location and message so user data never appears in errors.
        errors = [
            {"loc": [str(p) for p in e.get("loc", ())], "msg": e.get("msg", "Invalid value")}
            for e in exc.errors()
        ]
        if any(e["loc"][:1] == ["path"] for e in errors):
            return JSONResponse({"detail": NOT_FOUND}, status_code=404)
        return JSONResponse({"detail": errors}, status_code=422)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        """Liveness check for containers and load balancers. Not rate limited."""
        return {"status": "ok"}

    @app.post("/api/pastes", status_code=status.HTTP_201_CREATED, response_model=CreatePasteResponse)
    def create_paste(body: CreatePasteRequest, request: Request) -> CreatePasteResponse:
        for field, limit in (("expires_in_seconds", max_expiry_seconds), ("max_views", max_views)):
            if getattr(body, field) > limit:
                raise RequestValidationError(
                    [{"loc": ("body", field), "msg": f"Input should be less than or equal to {limit}"}])
        ciphertext = b64decode(body.ciphertext)
        if max_content_bytes is not None and len(ciphertext) > max_content_bytes + ENVELOPE_BYTES:
            raise HTTPException(status_code=413, detail="Payload too large")
        # While the server-wide egress budget is spent, reads are refused. Don't
        # hand out a link that would expire before anyone could open it.
        with egress_budget.lock:
            wait = egress_budget.server_wait(_wire_bytes(len(ciphertext)))
        if wait > body.expires_in_seconds:
            log.warning("create: server egress budget reached")
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Too much traffic right now. Try again later.",
                headers={"Retry-After": str(math.ceil(wait))},
            )
        client = client_ip(request.scope, trusted_proxy_count)
        paste_id = secrets.token_urlsafe(16)
        owner_token = new_owner_token()
        with upload_budget.lock if upload_budget else contextlib.nullcontext():
            if upload_budget:
                decision = upload_budget.check(client, len(ciphertext))
                if not decision.allowed:
                    raise HTTPException(
                        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                        detail="Upload limit reached for now. Try again later.",
                        headers={"Retry-After": decision.retry_after_header},
                    )
            try:
                store.create(
                    paste_id,
                    ciphertext=ciphertext,
                    iv=b64decode(body.iv),
                    salt=b64decode(body.salt) if body.salt is not None else None,
                    has_password=body.has_password,
                    expires_in_seconds=body.expires_in_seconds,
                    max_views=body.max_views,
                    owner_hash=hash_owner_token(owner_token),
                )
            except StorageFullError:
                log.warning("create: storage quota reached")
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Storage is temporarily full. Try again later.",
                    headers={"Retry-After": STORAGE_FULL_RETRY_AFTER},
                ) from None
            if upload_budget:
                upload_budget.record(client, len(ciphertext))
        return CreatePasteResponse(id=paste_id, owner_token=owner_token)

    @app.get("/api/pastes/{paste_id}", response_model=PasteResponse)
    def get_paste(paste_id: PasteId, request: Request) -> PasteResponse:
        # Check the egress budgets before using up a view: a refused read keeps it.
        client = client_ip(request.scope, trusted_proxy_count)
        with egress_budget.lock:
            size = store.readable_size(paste_id)
            if size is None:
                store.consume(paste_id)  # wipes it now if it expired but wasn't swept yet
                raise HTTPException(status_code=404, detail=NOT_FOUND)
            wire = _wire_bytes(size)  # what actually goes out: base64 in JSON
            decision = egress_budget.check(client, wire)
            if not decision.allowed:
                if decision.refused_by == "server":
                    log.warning("read: server egress budget reached")
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="Too much traffic right now. Try again later; the link still works.",
                        headers={"Retry-After": decision.retry_after_header},
                    )
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Download limit reached for now. Try again later; the link still works.",
                    headers={"Retry-After": decision.retry_after_header},
                )
            paste = store.consume(paste_id)
            if paste is None:
                raise HTTPException(status_code=404, detail=NOT_FOUND)
            egress_budget.record(client, wire)
        return PasteResponse(
            ciphertext=b64url_encode(paste.ciphertext),
            iv=b64url_encode(paste.iv),
            salt=b64url_encode(paste.salt) if paste.salt is not None else None,
            has_password=paste.has_password,
        )

    # There is deliberately no unauthenticated DELETE /api/pastes/{id}: burning
    # early requires the owner token (see SECURITY_REVIEW.md, L3). A public site
    # can turn on reports, which let anyone who has a link delete its content.
    if reports:
        @app.post("/api/reports", status_code=status.HTTP_202_ACCEPTED, response_class=Response)
        def report(body: ReportRequest) -> Response:
            # The same answer whether or not the link still worked.
            store.delete(body.id)
            return Response(status_code=status.HTTP_202_ACCEPTED)

    @app.get("/api/owner/pastes", response_model=OwnerPastesResponse)
    def list_owned(request: Request) -> OwnerPastesResponse:
        pastes = store.list_owned(owner_hash_from_request(request))
        if not pastes:
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        return OwnerPastesResponse(pastes=[_owner_view(p) for p in pastes])

    @app.delete("/api/owner/pastes/{paste_id}", response_model=OwnerPaste)
    def burn_owned(paste_id: PasteId, request: Request) -> OwnerPaste:
        info = store.burn_owned(paste_id, owner_hash_from_request(request))
        if info is None:
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        return _owner_view(info)

    return app
