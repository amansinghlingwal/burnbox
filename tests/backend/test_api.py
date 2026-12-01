import asyncio
import base64
import json
import logging
import os
import threading
import time

import pytest
from fastapi.testclient import TestClient

from app.main import MAX_BODY_BYTES, create_app
from app.middleware import BodySizeLimitMiddleware

from conftest import b64, b64url_decode, make_body


def create(client, **overrides):
    body = make_body(**overrides)
    r = client.post("/api/pastes", json=body)
    assert r.status_code == 201, r.text
    return r.json()["id"], body


# --------------------------------------------------------------------------
# Create and fetch
# --------------------------------------------------------------------------

def test_create_and_fetch_round_trips_opaque_data(client):
    paste_id, body = create(client, max_views=5)
    assert len(paste_id) == 22  # 128 bits, base64url

    r = client.get(f"/api/pastes/{paste_id}")
    assert r.status_code == 200
    data = r.json()
    assert b64url_decode(data["ciphertext"]) == base64.b64decode(body["ciphertext"])
    assert b64url_decode(data["iv"]) == base64.b64decode(body["iv"])
    assert data["salt"] is None
    assert data["has_password"] is False


def test_password_paste_returns_salt(client):
    salt = os.urandom(16)
    paste_id, _ = create(client, has_password=True, salt=b64(salt))
    data = client.get(f"/api/pastes/{paste_id}").json()
    assert data["has_password"] is True
    assert b64url_decode(data["salt"]) == salt


def test_accepts_base64url_input(client):
    ct = os.urandom(40)
    body = make_body(ciphertext=base64.urlsafe_b64encode(ct).decode().rstrip("="))
    paste_id = client.post("/api/pastes", json=body).json()["id"]
    assert b64url_decode(client.get(f"/api/pastes/{paste_id}").json()["ciphertext"]) == ct


def test_ids_are_unique(client):
    ids = {create(client)[0] for _ in range(50)}
    assert len(ids) == 50


def test_cache_control_no_store_on_all_paste_responses(client):
    created = client.post("/api/pastes", json=make_body())
    fetched = client.get(f"/api/pastes/{created.json()['id']}")
    missing = client.get("/api/pastes/" + "A" * 22)
    invalid = client.post("/api/pastes", json={"bad": 1})
    owned = client.post("/api/pastes", json=make_body()).json()
    auth = {"Authorization": f"Bearer {owned['owner_token']}"}
    listed = client.get("/api/owner/pastes", headers=auth)
    burned = client.delete(f"/api/owner/pastes/{owned['id']}", headers=auth)
    for r in (created, fetched, missing, invalid, listed, burned):
        assert r.headers["cache-control"] == "no-store", r.request.method


# --------------------------------------------------------------------------
# View limits
# --------------------------------------------------------------------------

def test_burn_after_one_view(client, store):
    paste_id, _ = create(client, max_views=1)
    assert client.get(f"/api/pastes/{paste_id}").status_code == 200
    assert not store.exists(paste_id)  # deleted on the last allowed view
    assert client.get(f"/api/pastes/{paste_id}").status_code == 404


def test_max_views_counts_down(client, store):
    paste_id, _ = create(client, max_views=3)
    for _ in range(3):
        assert client.get(f"/api/pastes/{paste_id}").status_code == 200
    assert not store.exists(paste_id)
    assert client.get(f"/api/pastes/{paste_id}").status_code == 404


def test_unauthenticated_delete_is_not_allowed(client, store):
    # Burning early needs the owner token (tests/backend/test_owner.py).
    paste_id, _ = create(client, max_views=10)
    assert client.delete(f"/api/pastes/{paste_id}").status_code == 405
    assert store.exists(paste_id)
    assert client.get(f"/api/pastes/{paste_id}").status_code == 200


def test_unknown_and_malformed_ids_are_404(client):
    assert client.get("/api/pastes/" + "A" * 22).status_code == 404
    for bad in ("short", "A" * 23, "A" * 21 + "!", "../../etc"):
        assert client.get(f"/api/pastes/{bad}").status_code == 404


# --------------------------------------------------------------------------
# Expiry
# --------------------------------------------------------------------------

def test_expired_paste_returns_404_and_is_deleted(client, store, clock):
    paste_id, _ = create(client, expires_in_seconds=60, max_views=5)
    clock.advance(59)
    assert client.get(f"/api/pastes/{paste_id}").status_code == 200
    clock.advance(1)  # now exactly at expires_at
    assert client.get(f"/api/pastes/{paste_id}").status_code == 404
    assert not store.exists(paste_id)


def test_purge_expired_removes_only_expired_rows(client, store, clock):
    short_id, _ = create(client, expires_in_seconds=10)
    long_id, _ = create(client, expires_in_seconds=1000)
    clock.advance(11)
    assert store.purge_expired() == 1
    assert not store.exists(short_id)
    assert store.exists(long_id)


def test_background_cleanup_task_deletes_expired_rows(store, clock):
    with TestClient(create_app(store=store, cleanup_interval=0.05)) as c:
        paste_id = c.post("/api/pastes", json=make_body(expires_in_seconds=5)).json()["id"]
        clock.advance(6)
        deadline = time.monotonic() + 5
        while store.exists(paste_id) and time.monotonic() < deadline:
            time.sleep(0.02)
        assert not store.exists(paste_id)


def test_default_cleanup_interval_is_60_seconds():
    from app.main import CLEANUP_INTERVAL_SECONDS
    assert CLEANUP_INTERVAL_SECONDS == 60


# --------------------------------------------------------------------------
# Concurrency
# --------------------------------------------------------------------------

def _race(n, fn):
    barrier = threading.Barrier(n)
    results = [None] * n

    def worker(i):
        barrier.wait()
        results[i] = fn()

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    return results


@pytest.mark.parametrize("round_", range(5))
def test_concurrent_single_view_store_level(store, round_):
    store.create("A" * 22, ciphertext=b"x" * 32, iv=b"i" * 12, salt=None,
                 has_password=False, expires_in_seconds=60, max_views=1)
    results = _race(32, lambda: store.consume("A" * 22))
    assert sum(r is not None for r in results) == 1


def test_concurrent_single_view_over_http(client):
    paste_id, _ = create(client, max_views=1)
    results = _race(16, lambda: client.get(f"/api/pastes/{paste_id}").status_code)
    assert sorted(results) == [200] + [404] * 15


def test_concurrent_max_views_never_exceeded(client):
    paste_id, _ = create(client, max_views=5)
    results = _race(20, lambda: client.get(f"/api/pastes/{paste_id}").status_code)
    assert results.count(200) == 5
    assert results.count(404) == 15


# --------------------------------------------------------------------------
# Payload size
# --------------------------------------------------------------------------

def test_oversized_payload_rejected_by_content_length(client):
    body = b"x" * (MAX_BODY_BYTES + 1)
    r = client.post("/api/pastes", content=body, headers={"content-type": "application/json"})
    assert r.status_code == 413
    assert r.headers["cache-control"] == "no-store"


def test_payload_just_under_limit_is_accepted(store):
    # Build a valid body whose total size is close to (but under) the limit.
    limit = 64 * 1024
    with TestClient(create_app(store=store, max_body_bytes=limit)) as c:
        body = make_body(ciphertext=b64(os.urandom(40_000)))
        assert len(json.dumps(body)) < limit
        assert c.post("/api/pastes", json=body).status_code == 201
        big = make_body(ciphertext=b64(os.urandom(60_000)))
        assert len(json.dumps(big)) > limit
        assert c.post("/api/pastes", json=big).status_code == 413


def test_chunked_oversized_body_rejected_before_reading_it_all():
    """Without Content-Length, the middleware must stop reading as soon as the
    limit is passed, not buffer the whole body."""
    app_called = False

    async def app(scope, receive, send):
        nonlocal app_called
        app_called = True

    chunk_size, total_chunks, limit = 1024, 1000, 10 * 1024
    chunks_read = 0

    async def receive():
        nonlocal chunks_read
        chunks_read += 1
        return {"type": "http.request", "body": b"x" * chunk_size,
                "more_body": chunks_read < total_chunks}

    sent = []

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/api/pastes", "headers": []}
    asyncio.run(BodySizeLimitMiddleware(app, max_bytes=limit)(scope, receive, send))

    assert sent[0]["status"] == 413
    assert not app_called
    assert chunks_read == limit // chunk_size + 1  # stopped right after crossing the limit


# --------------------------------------------------------------------------
# Input validation
# --------------------------------------------------------------------------

SECRET_MARKER = "SECRETMARKERSECRETMARKER"


@pytest.mark.parametrize(
    "overrides",
    [
        {"ciphertext": "not base64!!" + SECRET_MARKER},
        {"ciphertext": ""},
        {"ciphertext": b64(b"short")},              # shorter than a GCM tag
        {"iv": b64(os.urandom(16))},                 # IV must be 12 bytes
        {"iv": SECRET_MARKER + "$$"},
        {"has_password": True},                      # salt missing
        {"salt": b64(os.urandom(16))},               # salt without password
        {"has_password": True, "salt": b64(b"tiny")},
        {"has_password": "yes"},
        {"expires_in_seconds": 0},
        {"expires_in_seconds": 86_401},
        {"expires_in_seconds": "3600"},              # strict: no string coercion
        {"expires_in_seconds": 1.5},
        {"max_views": 0},
        {"max_views": 101},
        {"max_views": True},
        {"key": SECRET_MARKER},                      # unknown fields (e.g. a key) rejected
    ],
)
def test_invalid_input_rejected(client, overrides):
    r = client.post("/api/pastes", json=make_body(**overrides))
    assert r.status_code == 422
    assert SECRET_MARKER not in r.text
    assert "input" not in r.json()["detail"][0]


@pytest.mark.parametrize("field", ["ciphertext", "iv", "has_password", "expires_in_seconds", "max_views"])
def test_missing_required_field_rejected(client, field):
    body = make_body()
    del body[field]
    assert client.post("/api/pastes", json=body).status_code == 422


def test_non_json_body_rejected_without_echo(client):
    r = client.post("/api/pastes", content=b"{" + SECRET_MARKER.encode(),
                    headers={"content-type": "application/json"})
    assert r.status_code == 422
    assert SECRET_MARKER not in r.text


def test_boundary_values_accepted(client):
    for overrides in ({"max_views": 1, "expires_in_seconds": 1},
                      {"max_views": 100, "expires_in_seconds": 86_400}):
        assert client.post("/api/pastes", json=make_body(**overrides)).status_code == 201


# --------------------------------------------------------------------------
# Logging
# --------------------------------------------------------------------------

def test_logs_never_contain_bodies_ids_or_ciphertext(client, caplog):
    caplog.set_level(logging.DEBUG)
    paste_id, body = create(client)
    client.get(f"/api/pastes/{paste_id}")
    client.post("/api/pastes", json=make_body(iv=SECRET_MARKER))
    # Only server-side loggers; the test's own HTTP client (httpx) logs URLs by design.
    logged = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    assert "/api/pastes/{paste_id}" in logged  # route template is logged
    for secret in (paste_id, body["ciphertext"], body["iv"], SECRET_MARKER):
        assert secret not in logged


def test_health_endpoint(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}
    assert r.headers["cache-control"] == "no-store"


def test_health_endpoint_is_not_rate_limited(store):
    with TestClient(create_app(store=store, trusted_proxy_count=0, read_limit=1)) as c:
        for _ in range(50):
            assert c.get("/api/health").status_code == 200


def test_full_flow_writes_no_secrets_to_any_log(client, caplog):
    """Capture every logger (app, uvicorn, fastapi, root) through create, read,
    owner list, burn and error paths: no ciphertext, IV, id or owner token."""
    caplog.set_level(logging.DEBUG)
    body = make_body(max_views=2)
    created = client.post("/api/pastes", json=body).json()
    pid, token = created["id"], created["owner_token"]
    auth = {"Authorization": f"Bearer {token}"}
    client.get(f"/api/pastes/{pid}")
    client.get("/api/owner/pastes", headers=auth)
    client.delete(f"/api/owner/pastes/{pid}", headers=auth)
    client.get(f"/api/pastes/{pid}")                               # 404 after burn
    client.post("/api/pastes", json=make_body(iv=SECRET_MARKER))   # 422
    client.get("/api/owner/pastes", headers={"Authorization": f"Bearer {token}!"})
    logged = "\n".join(
        f"{r.name} {r.getMessage()} {r.exc_text or ''}" for r in caplog.records if not r.name.startswith("httpx")
    )
    assert "burnbox.access" in logged
    for secret in (pid, token, body["ciphertext"], body["iv"], SECRET_MARKER):
        assert secret not in logged
