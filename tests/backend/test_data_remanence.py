"""L2: burned, deleted and expired ciphertext must not linger on disk."""

import os
from pathlib import Path

import pytest

from app.store import PasteStore


def disk_bytes(db_path: str) -> bytes:
    data = b""
    for suffix in ("", "-wal", "-shm", "-journal"):
        p = Path(db_path + suffix)
        if p.exists():
            data += p.read_bytes()
    return data


def make(store, paste_id, ciphertext, **kw):
    store.create(paste_id, ciphertext=ciphertext, iv=b"i" * 12, salt=None, has_password=False,
                 expires_in_seconds=kw.get("expires", 60), max_views=kw.get("max_views", 1))


@pytest.fixture
def setup(tmp_path, clock):
    db = str(tmp_path / "r.db")
    store = PasteStore(db, clock=clock)
    marker = os.urandom(32)
    # 20 KB spans several overflow pages, so both inline and overflow pages are checked.
    ciphertext = marker * 640
    make(store, "keepkeepkeepkeepkeep01", os.urandom(512), max_views=5)  # unrelated live row
    return store, db, marker, ciphertext


def test_marker_is_on_disk_while_paste_is_live(setup):
    store, db, marker, ciphertext = setup
    make(store, "A" * 22, ciphertext)
    store.checkpoint()
    assert marker in disk_bytes(db)  # sanity: the scan can find it


def test_burned_paste_is_wiped_from_disk(setup):
    store, db, marker, ciphertext = setup
    make(store, "A" * 22, ciphertext, max_views=1)
    assert store.consume("A" * 22) is not None
    store.checkpoint()
    assert marker not in disk_bytes(db)


def test_manually_deleted_paste_is_wiped_from_disk(setup):
    store, db, marker, ciphertext = setup
    make(store, "A" * 22, ciphertext)
    assert store.delete("A" * 22)
    store.checkpoint()
    assert marker not in disk_bytes(db)


def test_expired_paste_is_wiped_from_disk(setup, clock):
    store, db, marker, ciphertext = setup
    make(store, "A" * 22, ciphertext, expires=10)
    clock.advance(11)
    assert store.purge_expired() == 1
    store.checkpoint()
    assert marker not in disk_bytes(db)


def test_checkpoint_truncates_wal(setup):
    store, db, marker, ciphertext = setup
    make(store, "A" * 22, ciphertext)
    store.checkpoint()
    wal = Path(db + "-wal")
    assert not wal.exists() or wal.stat().st_size == 0


def test_cleanup_loop_checkpoints(tmp_path, clock):
    import time
    from fastapi.testclient import TestClient
    from app.main import create_app

    db = str(tmp_path / "loop.db")
    store = PasteStore(db, clock=clock)
    marker = os.urandom(32)
    make(store, "A" * 22, marker * 640, max_views=1)
    store.consume("A" * 22)
    with TestClient(create_app(store=store, trusted_proxy_count=0, cleanup_interval=0.05)):
        deadline = time.monotonic() + 5
        while marker in disk_bytes(db) and time.monotonic() < deadline:
            time.sleep(0.05)
    assert marker not in disk_bytes(db)
