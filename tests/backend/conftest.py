import base64
import os
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "backend")))

from app.main import create_app  # noqa: E402
from app.store import PasteStore  # noqa: E402


class FakeClock:
    def __init__(self, start: float = 1_000_000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def b64url_decode(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def make_body(**overrides):
    """A valid create-paste body with fake (random-looking) encrypted data."""
    body = {
        "ciphertext": b64(os.urandom(64)),
        "iv": b64(os.urandom(12)),
        "has_password": False,
        "expires_in_seconds": 3600,
        "max_views": 1,
    }
    body.update(overrides)
    return body


@pytest.fixture
def clock():
    return FakeClock()


@pytest.fixture
def store(tmp_path, clock):
    return PasteStore(str(tmp_path / "test.db"), clock=clock)


@pytest.fixture
def client(store):
    # General API tests make many requests from one test client, so they run with
    # very high limits. test_ratelimit.py exercises the real default limits.
    app = create_app(store=store, trusted_proxy_count=0, create_limit=10_000, read_limit=10_000)
    with TestClient(app) as c:
        yield c
