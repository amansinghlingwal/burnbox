"""Owner tokens: listing and burning your own pastes without accounts."""

import hashlib
import logging
import re
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.store as store_module
from app.main import create_app
from app.ratelimit import InMemorySlidingWindowLimiter
from app.store import TOMBSTONE_RETENTION_SECONDS

from conftest import FakeClock, make_body

TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")


def create(client, **overrides):
    r = client.post("/api/pastes", json=make_body(**overrides))
    assert r.status_code == 201, r.text
    return r.json()


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def owned(client, token):
    return client.get("/api/owner/pastes", headers=auth(token))


# --------------------------------------------------------------------------
# Token issue and storage
# --------------------------------------------------------------------------

def test_create_returns_a_256_bit_owner_token(client):
    a, b = create(client), create(client)
    for p in (a, b):
        assert TOKEN_RE.fullmatch(p["owner_token"])  # 32 random bytes, base64url
    assert a["owner_token"] != b["owner_token"]


def test_only_the_sha256_of_the_token_is_stored(client, store):
    p = create(client)
    token = p["owner_token"]
    con = sqlite3.connect(store.db_path)
    (stored,) = con.execute("SELECT owner_hash FROM pastes WHERE id = ?", (p["id"],)).fetchone()
    con.close()
    assert stored == hashlib.sha256(token.encode()).digest()
    store.checkpoint()
    raw = b"".join(Path(store.db_path + s).read_bytes() for s in ("", "-wal") if Path(store.db_path + s).exists())
    assert token.encode() not in raw


# --------------------------------------------------------------------------
# Listing: a token sees only its own pastes
# --------------------------------------------------------------------------

def test_token_sees_only_its_own_paste(client):
    a, b = create(client, max_views=3), create(client, max_views=5)
    ra, rb = owned(client, a["owner_token"]), owned(client, b["owner_token"])
    assert ra.status_code == rb.status_code == 200
    assert [p["id"] for p in ra.json()["pastes"]] == [a["id"]]
    assert [p["id"] for p in rb.json()["pastes"]] == [b["id"]]


def test_listing_returns_metadata_only(client, clock):
    p = create(client, max_views=4, expires_in_seconds=600)
    client.get(f"/api/pastes/{p['id']}")
    [item] = owned(client, p["owner_token"]).json()["pastes"]
    assert set(item) == {"id", "created_at", "expires_at", "max_views", "views", "status"}
    assert item["views"] == 1 and item["max_views"] == 4 and item["status"] == "active"
    assert item["created_at"].endswith("Z") and item["expires_at"].endswith("Z")
    text = owned(client, p["owner_token"]).text
    for secret_field in ("ciphertext", "iv", "salt"):
        assert f'"{secret_field}"' not in text


@pytest.mark.parametrize(
    "header",
    [
        "Bearer " + "A" * 43,          # well-formed but wrong
        "Bearer short",                # malformed
        "Bearer " + "A" * 42 + "!",    # bad characters
        "Basic dXNlcjpwYXNz",          # wrong scheme
        "Bearer",                      # no token
    ],
)
def test_wrong_or_malformed_token_gets_404(client, header):
    create(client)
    r = client.get("/api/owner/pastes", headers={"Authorization": header})
    assert r.status_code == 404
    assert r.json() == {"detail": "Paste not found"}


def test_missing_token_gets_401(client):
    r = client.get("/api/owner/pastes")
    assert r.status_code == 401
    assert r.headers["www-authenticate"] == "Bearer"


# --------------------------------------------------------------------------
# Status: active, burned, expired
# --------------------------------------------------------------------------

def status_of(client, p):
    return owned(client, p["owner_token"]).json()["pastes"][0]["status"]


def test_status_burned_after_last_view(client, store):
    p = create(client, max_views=1)
    assert client.get(f"/api/pastes/{p['id']}").status_code == 200
    assert status_of(client, p) == "burned"
    assert not store.exists(p["id"])  # content wiped, only metadata left


def test_status_expired(client, clock):
    p = create(client, expires_in_seconds=60, max_views=5)
    clock.advance(61)
    assert status_of(client, p) == "expired"
    assert client.get(f"/api/pastes/{p['id']}").status_code == 404


def test_tombstone_is_removed_after_retention(client, store, clock):
    p = create(client, expires_in_seconds=60, max_views=1)
    client.get(f"/api/pastes/{p['id']}")  # burned
    clock.advance(60 + TOMBSTONE_RETENTION_SECONDS - 1)
    store.purge_expired()
    assert status_of(client, p) == "burned"
    clock.advance(1)
    store.purge_expired()
    assert store.status(p["id"]) is None
    assert owned(client, p["owner_token"]).status_code == 404


# --------------------------------------------------------------------------
# Burning early
# --------------------------------------------------------------------------

def test_owner_can_burn_early(client, store):
    p = create(client, max_views=10)
    r = client.delete(f"/api/owner/pastes/{p['id']}", headers=auth(p["owner_token"]))
    assert r.status_code == 200
    assert r.json()["status"] == "burned"
    assert not store.exists(p["id"])
    assert client.get(f"/api/pastes/{p['id']}").status_code == 404
    # Burning again is harmless and reports the same state.
    again = client.delete(f"/api/owner/pastes/{p['id']}", headers=auth(p["owner_token"]))
    assert again.status_code == 200 and again.json()["status"] == "burned"


def test_wrong_token_cannot_burn(client, store):
    victim, attacker = create(client, max_views=2), create(client)
    r = client.delete(f"/api/owner/pastes/{victim['id']}", headers=auth(attacker["owner_token"]))
    assert r.status_code == 404
    assert store.exists(victim["id"])
    assert client.get(f"/api/pastes/{victim['id']}").status_code == 200


def test_burn_requires_a_token(client, store):
    p = create(client)
    assert client.delete(f"/api/owner/pastes/{p['id']}").status_code == 401
    assert client.delete(f"/api/owner/pastes/{'A' * 22}", headers=auth(p["owner_token"])).status_code == 404
    assert store.exists(p["id"])


def test_burn_and_list_use_constant_time_comparison(client, monkeypatch):
    calls = []
    real = store_module.hmac.compare_digest

    def spy(a, b):
        calls.append((len(a), len(b)))
        return real(a, b)

    monkeypatch.setattr(store_module.hmac, "compare_digest", spy)
    p = create(client)
    owned(client, p["owner_token"])
    client.delete(f"/api/owner/pastes/{p['id']}", headers=auth("B" * 43))
    client.delete(f"/api/owner/pastes/{p['id']}", headers=auth(p["owner_token"]))
    assert calls == [(32, 32)] * 3


# --------------------------------------------------------------------------
# Rate limits
# --------------------------------------------------------------------------

def test_owner_endpoints_are_rate_limited(store):
    app = create_app(store=store, trusted_proxy_count=0, rate_limiter=InMemorySlidingWindowLimiter(clock=FakeClock()))
    with TestClient(app) as c:
        token = "A" * 43
        for _ in range(30):
            assert c.get("/api/owner/pastes", headers=auth(token)).status_code == 404
        r = c.get("/api/owner/pastes", headers=auth(token))
        assert r.status_code == 429 and r.headers["retry-after"] == "60"
        for _ in range(10):
            assert c.delete(f"/api/owner/pastes/{'A' * 22}", headers=auth(token)).status_code == 404
        assert c.delete(f"/api/owner/pastes/{'A' * 22}", headers=auth(token)).status_code == 429


# --------------------------------------------------------------------------
# The token never appears in logs or error messages
# --------------------------------------------------------------------------

def test_token_never_appears_in_logs(client, caplog):
    caplog.set_level(logging.DEBUG)
    p = create(client, max_views=2)
    token = p["owner_token"]
    owned(client, token)
    client.delete(f"/api/owner/pastes/{p['id']}", headers=auth(token))
    client.delete(f"/api/owner/pastes/{'A' * 22}", headers=auth(token))  # 404 path
    client.get("/api/owner/pastes", headers={"Authorization": f"Bearer {token}x"})  # malformed
    server_logs = "\n".join(
        f"{r.getMessage()} {r.exc_text or ''}" for r in caplog.records if not r.name.startswith("httpx")
    )
    assert "/api/owner/pastes" in server_logs  # the requests were logged...
    assert token not in server_logs           # ...without the token
    assert p["id"] not in server_logs         # ...or the paste id


def test_token_not_echoed_in_error_responses(client):
    token = create(client)["owner_token"]
    for r in (
        client.get("/api/owner/pastes", headers={"Authorization": f"Bearer {token}!"}),
        client.delete(f"/api/owner/pastes/{'A' * 22}", headers=auth(token)),
        client.delete("/api/owner/pastes/bad-id", headers=auth(token)),
    ):
        assert token not in r.text
