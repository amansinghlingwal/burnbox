"""Regression tests for the fixes in SECURITY_REVIEW.md (M1-M3)."""

import asyncio
import base64
import os
import re
import threading

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.middleware import SECURITY_HEADERS, RateLimitMiddleware, RateLimitRule
from app.ratelimit import InMemorySlidingWindowLimiter
from app.store import PasteStore, StorageFullError

from conftest import FakeClock, b64, make_body


def body_with_ciphertext_bytes(n, **overrides):
    return make_body(**{"ciphertext": b64(os.urandom(n)), "max_views": 100, **overrides})


# --------------------------------------------------------------------------
# M1: storage quota
# --------------------------------------------------------------------------

@pytest.fixture
def quota_store(tmp_path, clock):
    return PasteStore(str(tmp_path / "quota.db"), clock=clock, max_total_bytes=1000)


@pytest.fixture
def quota_client(quota_store):
    app = create_app(store=quota_store, trusted_proxy_count=0, create_limit=10_000, read_limit=10_000)
    with TestClient(app) as c:
        yield c


def test_storage_quota_rejects_create_with_503_and_retry_after(quota_client):
    assert quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(600)).status_code == 201
    assert quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(400)).status_code == 201  # exactly full
    r = quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(16))
    assert r.status_code == 503
    assert r.headers["retry-after"] == "60"
    assert r.json() == {"detail": "Storage is temporarily full. Try again later."}


def test_storage_quota_frees_space_when_pastes_expire(quota_client, clock):
    quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(1000, expires_in_seconds=60))
    assert quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(16)).status_code == 503
    clock.advance(60)  # expired rows no longer count, even before cleanup runs
    assert quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(16)).status_code == 201


def test_storage_quota_frees_space_when_pastes_are_burned(quota_client):
    paste_id = quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(1000, max_views=1)).json()["id"]
    assert quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(16)).status_code == 503
    assert quota_client.get(f"/api/pastes/{paste_id}").status_code == 200
    assert quota_client.post("/api/pastes", json=body_with_ciphertext_bytes(16)).status_code == 201


def test_storage_quota_holds_under_concurrent_creates(tmp_path):
    store = PasteStore(str(tmp_path / "race.db"), max_total_bytes=100 * 10)
    barrier = threading.Barrier(30)
    outcomes = []
    lock = threading.Lock()

    def worker(i):
        barrier.wait()
        try:
            store.create(f"{i:022d}", ciphertext=b"x" * 100, iv=b"i" * 12, salt=None,
                         has_password=False, expires_in_seconds=60, max_views=1)
            result = "ok"
        except StorageFullError:
            result = "full"
        with lock:
            outcomes.append(result)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(30)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    assert outcomes.count("ok") == 10
    assert outcomes.count("full") == 20


def test_storage_quota_must_be_positive(tmp_path):
    with pytest.raises(ValueError):
        PasteStore(str(tmp_path / "x.db"), max_total_bytes=0)


def test_storage_quota_env_var_is_validated(tmp_path, monkeypatch):
    monkeypatch.setenv("BURNBOX_MAX_STORAGE_BYTES", "lots")
    with pytest.raises(ValueError, match="BURNBOX_MAX_STORAGE_BYTES"):
        create_app(str(tmp_path / "x.db"))


def test_storage_quota_defaults_to_1_gib(tmp_path, monkeypatch):
    monkeypatch.delenv("BURNBOX_MAX_STORAGE_BYTES", raising=False)
    app = create_app(str(tmp_path / "x.db"))
    assert app.state.store.max_total_bytes == 1024 ** 3


# --------------------------------------------------------------------------
# M2: rate limit is enforced before the body is read
# --------------------------------------------------------------------------

def test_rate_limited_client_gets_429_without_body_being_parsed(store):
    app = create_app(store=store, trusted_proxy_count=0,
                     rate_limiter=InMemorySlidingWindowLimiter(clock=FakeClock()))
    with TestClient(app) as c:
        for _ in range(10):
            c.post("/api/pastes", json=make_body())
        # Previously this was parsed first and returned 422.
        r = c.post("/api/pastes", content=b"{not json", headers={"content-type": "application/json"})
        assert r.status_code == 429
        assert r.headers["retry-after"] == "60"
        # Even a body over the size limit is turned away by the rate limiter first.
        r = c.post("/api/pastes", content=b"x" * (10 * 1024 * 1024 + 1))
        assert r.status_code == 429


def test_rate_limit_middleware_never_reads_the_body_when_limited():
    downstream_called = False

    async def app(scope, receive, send):
        nonlocal downstream_called
        downstream_called = True

    body_reads = 0

    async def receive():
        nonlocal body_reads
        body_reads += 1
        return {"type": "http.request", "body": b"x" * 1024, "more_body": False}

    sent = []

    async def send(message):
        sent.append(message)

    mw = RateLimitMiddleware(
        app,
        limiter=InMemorySlidingWindowLimiter(clock=FakeClock()),
        rules=[RateLimitRule("POST", re.compile("/api/pastes"), "create", 1)],
        window_seconds=60,
    )
    scope = {"type": "http", "method": "POST", "path": "/api/pastes", "headers": [], "client": ("1.2.3.4", 1)}

    asyncio.run(mw(scope, receive, send))  # first request: allowed, passed through
    assert downstream_called
    downstream_called = False
    sent.clear()

    asyncio.run(mw(scope, receive, send))  # second: limited
    assert not downstream_called
    assert body_reads == 0
    assert sent[0]["status"] == 429
    assert (b"retry-after", b"60") in sent[0]["headers"]


def test_rate_limit_middleware_ignores_unmatched_routes():
    calls = 0

    async def app(scope, receive, send):
        nonlocal calls
        calls += 1

    mw = RateLimitMiddleware(
        app,
        limiter=InMemorySlidingWindowLimiter(),
        rules=[RateLimitRule("POST", re.compile("/api/pastes"), "create", 1)],
        window_seconds=60,
    )
    for method, path in [("DELETE", "/api/pastes/x"), ("GET", "/other"), ("POST", "/api/other")] * 3:
        asyncio.run(mw({"type": "http", "method": method, "path": path, "headers": [], "client": ("1.1.1.1", 1)},
                       None, None))
    assert calls == 9


@pytest.mark.parametrize("kwargs", [{"create_limit": 0}, {"read_limit": 0}, {"rate_window": 0}])
def test_non_positive_rate_limits_are_rejected_at_startup(store, kwargs):
    app = create_app(store=store, trusted_proxy_count=0, **kwargs)
    # Middleware is built when the app starts.
    with pytest.raises(ValueError, match="positive"):
        with TestClient(app):
            pass


def test_limiter_rejects_non_positive_limit():
    lim = InMemorySlidingWindowLimiter()
    with pytest.raises(ValueError):
        asyncio.run(lim.hit("k", 0, 60))


# --------------------------------------------------------------------------
# M3: security headers on every API response
# --------------------------------------------------------------------------

EXPECTED = {k.decode(): v.decode() for k, v in SECURITY_HEADERS}


def test_expected_header_values():
    assert EXPECTED["x-content-type-options"] == "nosniff"
    assert EXPECTED["referrer-policy"] == "no-referrer"
    assert EXPECTED["strict-transport-security"].startswith("max-age=63072000")
    assert "frame-ancestors 'none'" in EXPECTED["content-security-policy"]
    assert EXPECTED["content-security-policy"].startswith("default-src 'none'")
    assert EXPECTED["cache-control"] == "no-store"
    assert EXPECTED["x-frame-options"] == "DENY"


def test_security_headers_on_every_kind_of_response(tmp_path):
    store = PasteStore(str(tmp_path / "h.db"), max_total_bytes=100)
    app = create_app(store=store, trusted_proxy_count=0, max_body_bytes=4096, create_limit=3,
                     rate_limiter=InMemorySlidingWindowLimiter(clock=FakeClock()))
    with TestClient(app) as c:
        # max_views=5 so the GET below does not burn it (the 503 needs it to still use quota).
        created = c.post("/api/pastes", json=make_body(ciphertext=b64(os.urandom(64)), max_views=5))
        responses = {
            201: created,
            200: c.get(f"/api/pastes/{created.json()['id']}"),
            404: c.get("/api/pastes/" + "A" * 22),
            422: c.post("/api/pastes", json={"bad": 1}),
            503: c.post("/api/pastes", json=make_body(ciphertext=b64(os.urandom(64)))),
            429: c.post("/api/pastes", json=make_body()),
            413: c.post("/api/does-not-exist", content=b"x" * 5000),
            405: c.put("/api/pastes"),
        }
        nested_404 = c.get("/")
    responses["root-404"] = nested_404
    for label, r in responses.items():
        if isinstance(label, int):
            assert r.status_code == label, (label, r.status_code, r.text)
        for name, value in EXPECTED.items():
            assert r.headers.get(name) == value, (label, name)


def test_security_headers_are_not_duplicated(client):
    r = client.get("/api/pastes/" + "A" * 22)
    for name in EXPECTED:
        assert len(r.headers.get_list(name)) == 1, name
