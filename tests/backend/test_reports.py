"""Reporting a link: anyone who has a link can have its content deleted at once.

Off unless BURNBOX_REPORTS=1. The answer never says whether the link existed,
and reports have their own rate limit, body limit and no upload slot, so
uploads can't block them.
"""

import logging

import pytest
from fastapi.testclient import TestClient

from app.main import create_app

from conftest import make_body

UNKNOWN = "A" * 22


def app_with(store, **kw):
    kw.setdefault("reports", True)
    return TestClient(create_app(store=store, **kw))


@pytest.fixture
def client(store):
    with app_with(store) as c:
        yield c


def create(client, **overrides):
    r = client.post("/api/pastes", json=make_body(**overrides))
    assert r.status_code == 201
    return r.json()


def report(client, paste_id):
    return client.post("/api/reports", json={"id": paste_id})


def test_a_report_deletes_the_content_at_once(client, store):
    paste = create(client, max_views=5)
    r = report(client, paste["id"])
    assert (r.status_code, r.content) == (202, b"")
    assert store.readable_size(paste["id"]) is None
    assert client.get(f"/api/pastes/{paste['id']}").status_code == 404
    mine = client.get("/api/owner/pastes", headers={"Authorization": f"Bearer {paste['owner_token']}"})
    assert mine.json()["pastes"][0]["status"] == "burned"


def test_the_answer_never_says_whether_the_link_existed(client):
    live, used = create(client)["id"], create(client)["id"]
    assert client.get(f"/api/pastes/{used}").status_code == 200
    answers = [report(client, i) for i in (live, live, used, UNKNOWN)]
    assert {(a.status_code, a.content, tuple(sorted(a.headers.items()))) for a in answers} == {
        (202, b"", tuple(sorted(answers[0].headers.items())))}


@pytest.mark.parametrize("body", [
    {"id": f"https://burnbox.example/p/{UNKNOWN}#c2VjcmV0LWtleQ"},
    {"id": "too-short"},
    {"id": UNKNOWN + "\n"},
    {"id": 5},
    {"id": UNKNOWN, "key": "c2VjcmV0LWtleQ"},
    {},
])
def test_anything_but_an_id_is_refused_without_repeating_it(client, body):
    r = client.post("/api/reports", json=body)
    assert r.status_code == 422
    assert "c2VjcmV0" not in r.text and "too-short" not in r.text


def test_reports_have_their_own_rate_limit(client):
    assert [report(client, UNKNOWN).status_code for _ in range(11)] == [202] * 10 + [429]
    assert create(client)["id"]


def test_a_report_gets_through_while_all_upload_slots_are_taken(store):
    app = create_app(store=store, reports=True, max_concurrent_uploads=1)
    client = TestClient(app)
    paste_id = create(client)["id"]
    slots = app.middleware_stack
    while not hasattr(slots, "in_flight"):
        slots = slots.app
    slots.in_flight = 1  # as if a slow upload were running
    assert client.post("/api/pastes", json=make_body()).status_code == 503
    assert report(client, paste_id).status_code == 202
    assert store.readable_size(paste_id) is None


@pytest.mark.parametrize("path", ["/api/reports", "/api/reports/"])
def test_a_report_body_is_small(client, path):
    assert client.post(path, content=b" " * 1025).status_code == 413
    # Without a length in advance (chunked) as well.
    assert client.post(path, content=iter([b" " * 600, b" " * 600])).status_code == 413


def test_reports_are_off_unless_configured(store, monkeypatch):
    monkeypatch.delenv("BURNBOX_REPORTS", raising=False)
    c = TestClient(create_app(store=store))
    paste_id = create(c)["id"]
    assert report(c, paste_id).status_code == 404
    assert store.readable_size(paste_id) is not None


@pytest.mark.parametrize("value, status", [("1", 202), ("0", 404), ("", 404)])
def test_the_setting(store, monkeypatch, value, status):
    monkeypatch.setenv("BURNBOX_REPORTS", value)
    assert report(TestClient(create_app(store=store)), UNKNOWN).status_code == status


def test_a_wrong_setting_stops_the_start(store, monkeypatch):
    monkeypatch.setenv("BURNBOX_REPORTS", "yes")
    with pytest.raises(ValueError, match="BURNBOX_REPORTS"):
        create_app(store=store)


def test_the_id_is_never_logged(client, caplog):
    caplog.set_level(logging.DEBUG)
    paste_id = create(client)["id"]
    report(client, paste_id)
    text = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("burnbox"))
    assert "POST /api/reports 202" in text
    assert paste_id not in caplog.text
