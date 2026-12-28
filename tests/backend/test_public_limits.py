"""Lower limits for a public site: size, lifetime and opens per link.

Unset settings must leave everything as it was. The values used on the public
site are in deploy/public-site.settings.
"""

import contextlib
import os
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.main import ENVELOPE_BYTES, create_app

from conftest import b64, make_body

MB = 1024 * 1024


def app_with(store, **kw):
    return TestClient(create_app(store=store, create_limit=10_000, read_limit=10_000, **kw))


def create(client, size=64, **overrides):
    return client.post("/api/pastes", json=make_body(ciphertext=b64(os.urandom(size)), **overrides))


def rows(store):
    with contextlib.closing(sqlite3.connect(store.db_path)) as conn:
        return conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0]


# ---- size ------------------------------------------------------------------------------

def test_the_envelope_is_the_most_the_browser_adds():
    # 5 bytes of prefix, a header of up to 4096 bytes (it holds the file name),
    # and the 16-byte tag of AES-GCM.
    assert ENVELOPE_BYTES == 5 + 4096 + 16


def test_the_largest_allowed_content_fits_exactly(store):
    c = app_with(store, max_content_bytes=2 * MB)
    assert create(c, 2 * MB + ENVELOPE_BYTES).status_code == 201


def test_one_byte_more_is_refused(store):
    c = app_with(store, max_content_bytes=2 * MB)
    r = create(c, 2 * MB + ENVELOPE_BYTES + 1)
    assert r.status_code == 413
    assert r.json() == {"detail": "Payload too large"}
    assert rows(store) == 0


def test_a_far_too_large_body_is_refused_by_its_length_alone(store):
    c = app_with(store, max_content_bytes=1000)

    def never_read():
        raise AssertionError("the body was read")
        yield b""

    r = c.post("/api/pastes", content=never_read(), headers={"Content-Length": str(3 * MB)})
    assert r.status_code == 413


# ---- lifetime and opens ----------------------------------------------------------------

@pytest.mark.parametrize("overrides, field", [
    ({"expires_in_seconds": 3601}, "expires_in_seconds"),
    ({"max_views": 6}, "max_views"),
])
def test_a_longer_life_or_more_opens_are_refused(store, overrides, field):
    c = app_with(store, max_expiry_seconds=3600, max_views=5)
    r = create(c, **overrides)
    assert r.status_code == 422
    [error] = r.json()["detail"]
    assert set(error) == {"loc", "msg"}
    assert error["loc"] == ["body", field]
    assert str(overrides[field]) not in r.text


def test_the_highest_allowed_values_work(store):
    c = app_with(store, max_expiry_seconds=3600, max_views=5)
    assert create(c, expires_in_seconds=3600, max_views=5).status_code == 201


# ---- settings --------------------------------------------------------------------------

SETTINGS = ("BURNBOX_MAX_CONTENT_BYTES", "BURNBOX_MAX_EXPIRY_SECONDS", "BURNBOX_MAX_VIEWS")


def test_without_settings_nothing_changes(store, monkeypatch):
    for name in SETTINGS:
        monkeypatch.delenv(name, raising=False)
    c = app_with(store)
    r = create(c, 7 * MB + ENVELOPE_BYTES, expires_in_seconds=86_400, max_views=100)
    assert r.status_code == 201


def test_the_limits_come_from_the_environment(store, monkeypatch):
    monkeypatch.setenv("BURNBOX_MAX_CONTENT_BYTES", "1000")
    monkeypatch.setenv("BURNBOX_MAX_EXPIRY_SECONDS", "3600")
    monkeypatch.setenv("BURNBOX_MAX_VIEWS", "5")
    c = app_with(store)
    assert create(c, 1000 + ENVELOPE_BYTES, expires_in_seconds=3600, max_views=5).status_code == 201
    assert create(c, 1000 + ENVELOPE_BYTES + 1).status_code == 413
    assert create(c, expires_in_seconds=3601).status_code == 422
    assert create(c, max_views=6).status_code == 422


@pytest.mark.parametrize("name, value", [
    ("BURNBOX_MAX_CONTENT_BYTES", "0"),
    ("BURNBOX_MAX_CONTENT_BYTES", str(7 * MB + 1)),
    ("BURNBOX_MAX_EXPIRY_SECONDS", "599"),
    ("BURNBOX_MAX_EXPIRY_SECONDS", "86401"),
    ("BURNBOX_MAX_VIEWS", "0"),
    ("BURNBOX_MAX_VIEWS", "101"),
    ("BURNBOX_MAX_VIEWS", "5x"),
])
def test_a_wrong_setting_stops_the_start_and_names_itself(store, monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    with pytest.raises(ValueError, match=name):
        create_app(store=store)
