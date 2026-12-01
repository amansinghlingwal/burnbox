"""Cost and availability protections: egress (bandwidth) budgets and the cap on
uploads buffered at once. See backend/app/budget.py and SECURITY_REVIEW.md (C1, C2)."""

import asyncio
import os

import pytest
from fastapi.testclient import TestClient

from app.budget import EgressBudget
from app.main import create_app
from app.middleware import BodySizeLimitMiddleware

from conftest import FakeClock, b64, make_body

KB = 1024


def budget(clock, *, client=100 * KB, server=1000 * KB):
    return EgressBudget(per_client_bytes=client, per_client_window=3600,
                        server_bytes=server, server_window=86_400, clock=clock)


def app_with(store, clock, egress, **kw):
    # Generous request-count limits so only the byte budgets are being tested.
    return TestClient(create_app(store=store, egress_budget=egress, read_limit=10_000, create_limit=10_000, **kw))


def big_paste(client, size, views=100):
    r = client.post("/api/pastes", json=make_body(ciphertext=b64(os.urandom(size)), max_views=views, expires_in_seconds=86_400))
    assert r.status_code == 201
    return r.json()["id"]


# ---- the attack this prevents ----------------------------------------------------------

def test_one_client_cannot_pull_a_big_paste_over_and_over(store, clock):
    """Before: 30 reads/min of a 7 MB paste = ~300 MB/min per IP. Now the bytes
    sent to one client are capped, whatever the request-count limit allows."""
    c = app_with(store, clock, budget(clock, client=100 * KB))
    pid = big_paste(c, 22 * KB)  # ~30 KB on the wire (base64 in JSON)
    codes = [c.get(f"/api/pastes/{pid}").status_code for _ in range(10)]
    assert codes[:3] == [200, 200, 200]          # ~90 KB: fits
    assert codes[3:] == [429] * 7                  # the 4th would pass 100 KB
    r = c.get(f"/api/pastes/{pid}")
    assert int(r.headers["retry-after"]) > 0
    assert "link still works" in r.json()["detail"]


def test_a_refused_read_keeps_its_view(store, clock):
    c = app_with(store, clock, budget(clock, client=50 * KB))
    pid = big_paste(c, 30 * KB, views=2)
    assert c.get(f"/api/pastes/{pid}").status_code == 200
    assert c.get(f"/api/pastes/{pid}").status_code == 429   # over budget: view not used
    clock.advance(3601)                                       # budget window passes
    assert c.get(f"/api/pastes/{pid}").status_code == 200    # the second view is still there
    assert c.get(f"/api/pastes/{pid}").status_code == 404    # and now it's burned


def test_many_clients_hit_the_server_wide_ceiling(store, clock):
    """Rotating IPs doesn't help: the whole server has a daily egress cap."""
    egress = budget(clock, client=10_000 * KB, server=100 * KB)
    c = app_with(store, clock, egress, trusted_proxy_count=1)
    pid = big_paste(c, 22 * KB)
    codes = [c.get(f"/api/pastes/{pid}", headers={"X-Forwarded-For": f"203.0.113.{i}"}).status_code
             for i in range(1, 8)]
    assert codes[:3] == [200, 200, 200]
    assert set(codes[3:]) == {503}
    r = c.get(f"/api/pastes/{pid}", headers={"X-Forwarded-For": "198.51.100.9"})
    assert r.status_code == 503 and int(r.headers["retry-after"]) > 0


def test_a_paste_bigger_than_the_whole_budget_is_still_readable_once(store, clock):
    c = app_with(store, clock, budget(clock, client=10 * KB, server=10 * KB))
    pid = big_paste(c, 30 * KB)
    assert c.get(f"/api/pastes/{pid}").status_code == 200
    assert c.get(f"/api/pastes/{pid}").status_code in (429, 503)


def test_missing_pastes_cost_nothing(store, clock):
    egress = budget(clock, client=1 * KB)
    c = app_with(store, clock, egress)
    for _ in range(5):
        assert c.get("/api/pastes/AAAAAAAAAAAAAAAAAAAAAA").status_code == 404
    pid = big_paste(c, 512)
    assert c.get(f"/api/pastes/{pid}").status_code == 200


def test_budget_unit_sliding_window_and_sweep():
    clock = FakeClock()
    b = budget(clock, client=100, server=1000)
    assert b.check("a", 60).allowed
    b.record("a", 60)
    d = b.check("a", 60)
    assert not d.allowed and d.refused_by == "client" and 0 < d.retry_after <= 3600
    assert b.check("b", 60).allowed                 # another client has its own share
    clock.advance(3601)
    assert b.check("a", 60).allowed                 # window passed
    b.sweep()
    assert "a" not in b._clients


def test_budget_rejects_bad_config():
    with pytest.raises(ValueError):
        EgressBudget(per_client_bytes=0, per_client_window=1, server_bytes=1, server_window=1)


# ---- memory: uploads buffered at once ----------------------------------------------------

def test_uploads_over_the_concurrency_cap_get_a_quick_503():
    """Many slow uploads at once (each buffered up to 10 MB) could exhaust memory.
    Past the cap, new uploads are turned away immediately, before any body is read."""
    entered = asyncio.Event()
    release = asyncio.Event()

    async def slow_app(scope, receive, send):
        entered.set()
        await release.wait()
        await send({"type": "http.response.start", "status": 201, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    mw = BodySizeLimitMiddleware(slow_app, max_bytes=1000, max_concurrent=1)

    async def request(sent):
        async def receive():
            return {"type": "http.request", "body": b"{}", "more_body": False}

        async def send(msg):
            sent.append(msg)

        await mw({"type": "http", "method": "POST", "headers": []}, receive, send)

    async def scenario():
        first, second = [], []
        t1 = asyncio.create_task(request(first))
        await entered.wait()                         # one upload in progress
        await request(second)                        # a second one is refused at once
        assert second[0]["status"] == 503
        assert (b"retry-after", b"5") in second[0]["headers"]
        release.set()
        await t1
        assert first[0]["status"] == 201
        assert mw.in_flight == 0                     # the slot is freed afterwards
        third = []
        await request(third)                         # and accepts again
        assert third[0]["status"] == 201

    asyncio.run(scenario())


def test_reads_are_not_counted_against_the_upload_cap():
    calls = []

    async def app(scope, receive, send):
        calls.append(scope["method"])

    mw = BodySizeLimitMiddleware(app, max_bytes=10, max_concurrent=1)
    mw.in_flight = 1  # pretend an upload is in progress

    async def run():
        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(msg):
            pass

        await mw({"type": "http", "method": "GET", "headers": []}, receive, send)

    asyncio.run(run())
    assert calls == ["GET"]
