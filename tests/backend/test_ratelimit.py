import asyncio
import pytest
from fastapi.testclient import TestClient

from app.main import CREATE_LIMIT_PER_MINUTE, READ_LIMIT_PER_MINUTE, create_app
from app.ratelimit import InMemorySlidingWindowLimiter, client_ip

from conftest import FakeClock, make_body

MISSING_ID = "A" * 22


@pytest.fixture
def limiter_clock():
    return FakeClock(start=500.0)


@pytest.fixture
def make_client(store, limiter_clock):
    """Build a client with the real default limits and a controllable limiter clock."""
    clients = []

    def _make(ip="203.0.113.7", trusted_proxy_count=0):
        app = create_app(
            store=store,
            rate_limiter=InMemorySlidingWindowLimiter(clock=limiter_clock),
            trusted_proxy_count=trusted_proxy_count,
        )
        c = TestClient(app, client=(ip, 40000))
        c.__enter__()
        clients.append(c)
        return c

    yield _make
    for c in clients:
        c.__exit__(None, None, None)


def post(c, **headers):
    return c.post("/api/pastes", json=make_body(max_views=100), headers=headers)


def get(c, **headers):
    return c.get(f"/api/pastes/{MISSING_ID}", headers=headers)


# --------------------------------------------------------------------------
# Limits and Retry-After over HTTP
# --------------------------------------------------------------------------

def test_defaults_are_10_creates_and_30_reads_per_minute():
    assert CREATE_LIMIT_PER_MINUTE == 10
    assert READ_LIMIT_PER_MINUTE == 30


def test_create_limit_is_10_per_minute(make_client):
    c = make_client()
    for _ in range(10):
        assert post(c).status_code == 201
    r = post(c)
    assert r.status_code == 429
    assert r.headers["retry-after"] == "60"
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == {"detail": "Too many requests"}


def test_read_limit_is_30_per_minute_and_counts_404s(make_client):
    c = make_client()
    for _ in range(30):
        assert get(c).status_code == 404  # misses still count (stops id guessing)
    r = get(c)
    assert r.status_code == 429
    assert r.headers["retry-after"] == "60"


def test_read_limit_counts_successful_reads(make_client):
    c = make_client()
    paste_id = c.post("/api/pastes", json=make_body(max_views=100)).json()["id"]
    for _ in range(30):
        assert c.get(f"/api/pastes/{paste_id}").status_code == 200
    assert c.get(f"/api/pastes/{paste_id}").status_code == 429


def test_create_and_read_limits_are_independent(make_client):
    c = make_client()
    for _ in range(10):
        post(c)
    assert post(c).status_code == 429
    assert get(c).status_code == 404  # reads still allowed


def test_invalid_requests_count_toward_the_limit(make_client):
    c = make_client()
    for _ in range(10):
        assert c.post("/api/pastes", json={"bad": 1}).status_code == 422
    assert post(c).status_code == 429


def test_retry_after_counts_down_and_limit_resets(make_client, limiter_clock):
    c = make_client()
    for _ in range(10):
        post(c)
    limiter_clock.advance(25)
    r = post(c)
    assert r.status_code == 429
    assert r.headers["retry-after"] == "35"
    limiter_clock.advance(34.5)
    assert post(c).headers["retry-after"] == "1"  # 0.5s left rounds up to 1
    limiter_clock.advance(0.5)
    assert post(c).status_code == 201


def test_window_slides_rather_than_resetting(make_client, limiter_clock):
    c = make_client()
    for _ in range(5):
        assert post(c).status_code == 201           # t=0
    limiter_clock.advance(30)
    for _ in range(5):
        assert post(c).status_code == 201           # t=30
    limiter_clock.advance(29)
    r = post(c)                                      # t=59: still 10 in window
    assert r.status_code == 429
    assert r.headers["retry-after"] == "1"
    limiter_clock.advance(1)                         # t=60: t=0 batch slides out
    for _ in range(5):
        assert post(c).status_code == 201
    r = post(c)                                      # t=30 batch still in window
    assert r.status_code == 429
    assert r.headers["retry-after"] == "30"


def test_limits_are_per_ip(make_client):
    a = make_client(ip="198.51.100.1")
    b = make_client(ip="198.51.100.2")
    for _ in range(10):
        post(a)
    assert post(a).status_code == 429
    assert post(b).status_code == 201


# --------------------------------------------------------------------------
# X-Forwarded-For handling over HTTP
# --------------------------------------------------------------------------

def test_x_forwarded_for_ignored_by_default(make_client):
    c = make_client()
    for i in range(10):
        assert post(c, **{"X-Forwarded-For": f"10.0.0.{i}"}).status_code == 201
    # Rotating a spoofed header does not escape the socket-address limit.
    assert post(c, **{"X-Forwarded-For": "10.0.0.99"}).status_code == 429


def test_x_forwarded_for_used_with_trusted_proxy(make_client):
    c = make_client(ip="10.0.0.1", trusted_proxy_count=1)  # socket is the proxy
    for _ in range(10):
        assert post(c, **{"X-Forwarded-For": "198.51.100.5"}).status_code == 201
    assert post(c, **{"X-Forwarded-For": "198.51.100.5"}).status_code == 429
    # A different real client behind the same proxy has its own budget.
    assert post(c, **{"X-Forwarded-For": "198.51.100.6"}).status_code == 201


def test_spoofed_prefix_ignored_with_trusted_proxy(make_client):
    c = make_client(ip="10.0.0.1", trusted_proxy_count=1)
    # The client forges a leading entry; the proxy appends the real address.
    for i in range(10):
        assert post(c, **{"X-Forwarded-For": f"1.1.1.{i}, 198.51.100.5"}).status_code == 201
    assert post(c, **{"X-Forwarded-For": "1.1.1.200, 198.51.100.5"}).status_code == 429


# --------------------------------------------------------------------------
# client_ip unit tests
# --------------------------------------------------------------------------

def scope(peer="192.0.2.10", xff=None):
    headers = [(b"x-forwarded-for", v.encode()) for v in ([xff] if isinstance(xff, str) else xff or [])]
    return {"type": "http", "client": (peer, 1234), "headers": headers}


@pytest.mark.parametrize(
    "xff, count, expected",
    [
        (None, 0, "192.0.2.10"),
        ("203.0.113.1", 0, "192.0.2.10"),                     # untrusted: ignored
        ("203.0.113.1", 1, "203.0.113.1"),
        ("6.6.6.6, 203.0.113.1", 1, "203.0.113.1"),            # forged left entry ignored
        ("6.6.6.6, 203.0.113.1, 10.0.0.2", 2, "203.0.113.1"),  # two proxies
        (["6.6.6.6", "203.0.113.1"], 1, "203.0.113.1"),        # multiple header lines
        (None, 1, "192.0.2.10"),                               # header missing: socket
        ("203.0.113.1", 2, "192.0.2.10"),                      # too few hops: socket
        ("not-an-ip", 1, "192.0.2.10"),                        # garbage: socket
        (" 203.0.113.1 ", 1, "203.0.113.1"),
    ],
)
def test_client_ip(xff, count, expected):
    assert client_ip(scope(xff=xff), count) == expected


def test_client_ip_groups_ipv6_by_64():
    a = client_ip(scope(peer="2001:db8:1:2::1"))
    b = client_ip(scope(peer="2001:db8:1:2:ffff::9"))
    other = client_ip(scope(peer="2001:db8:1:3::1"))
    assert a == b == "2001:db8:1:2::/64"
    assert other != a


def test_client_ip_unwraps_ipv4_mapped_ipv6():
    assert client_ip(scope(peer="::ffff:198.51.100.3")) == "198.51.100.3"


# --------------------------------------------------------------------------
# Limiter unit tests
# --------------------------------------------------------------------------

def test_limiter_rejected_hits_are_not_recorded():
    asyncio.run(_rejected_hits_not_recorded())


async def _rejected_hits_not_recorded():
    clock = FakeClock(0)
    lim = InMemorySlidingWindowLimiter(clock=clock)
    assert (await lim.hit("k", 2, 10)).allowed
    assert (await lim.hit("k", 2, 10)).allowed
    for _ in range(50):
        assert not (await lim.hit("k", 2, 10)).allowed
    clock.advance(10)
    assert (await lim.hit("k", 2, 10)).allowed  # hammering while blocked didn't extend the block


def test_limiter_sweep_drops_idle_keys():
    asyncio.run(_sweep_drops_idle_keys())


async def _sweep_drops_idle_keys():
    clock = FakeClock(0)
    lim = InMemorySlidingWindowLimiter(clock=clock)
    await lim.hit("old", 5, 10)
    clock.advance(5)
    await lim.hit("new", 5, 10)
    clock.advance(6)
    await lim.sweep()
    assert set(lim._hits) == {"new"}
