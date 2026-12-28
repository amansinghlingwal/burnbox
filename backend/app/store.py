"""SQLite storage for opaque encrypted pastes.

The server only ever stores ciphertext, IV and (optional) salt. It never sees
plaintext or keys.

Concurrency: every read-increment-check runs inside a `BEGIN IMMEDIATE`
transaction, which takes SQLite's write lock up front. Two concurrent fetches
are therefore serialized, so a paste with max_views=1 is handed out exactly once.

Lifecycle: a paste is `active` until its last allowed view (`burned`), an
early burn by its owner (`burned`), or its expiry (`expired`). At that moment
its ciphertext, IV and salt are wiped (overwritten with zeros on disk thanks to
`secure_delete`), leaving a metadata-only tombstone so the owner's dashboard
can show what happened. Tombstones are deleted TOMBSTONE_RETENTION_SECONDS
after the paste's expiry time.

Owner tokens: only SHA-256(token) is stored (`owner_hash`). Tokens are 256-bit
random values, so a fast hash is enough: there is nothing to brute-force.
"""

from __future__ import annotations

import hmac
import sqlite3
import time
from dataclasses import dataclass
from typing import Callable

TOMBSTONE_RETENTION_SECONDS = 24 * 3600

SCHEMA = """
CREATE TABLE IF NOT EXISTS pastes (
    id           TEXT PRIMARY KEY,
    ciphertext   BLOB    NOT NULL,
    iv           BLOB    NOT NULL,
    salt         BLOB,
    has_password INTEGER NOT NULL,
    created_at   REAL    NOT NULL,
    expires_at   REAL    NOT NULL,
    max_views    INTEGER NOT NULL,
    views        INTEGER NOT NULL DEFAULT 0,
    status       TEXT    NOT NULL DEFAULT 'active',
    owner_hash   BLOB
);
CREATE INDEX IF NOT EXISTS idx_pastes_expires_at ON pastes (expires_at);
"""

# Columns added after the first schema; existing databases get them via ALTER TABLE.
MIGRATIONS = {
    "status": "ALTER TABLE pastes ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
    "owner_hash": "ALTER TABLE pastes ADD COLUMN owner_hash BLOB",
}

# Wipe the encrypted content and record why. Used for burns and expiry.
_TOMBSTONE = "UPDATE pastes SET ciphertext = x'', iv = x'', salt = NULL, status = ? WHERE id = ?"

ACTIVE, BURNED, EXPIRED = "active", "burned", "expired"


class StorageFullError(Exception):
    """Raised when storing a paste would exceed the configured storage quota."""


@dataclass(frozen=True)
class Paste:
    ciphertext: bytes
    iv: bytes
    salt: bytes | None
    has_password: bool


@dataclass(frozen=True)
class PasteInfo:
    """Metadata an owner may see. Never includes ciphertext, IV or salt."""
    id: str
    created_at: float
    expires_at: float
    max_views: int
    views: int
    status: str


class PasteStore:
    def __init__(
        self,
        db_path: str,
        clock: Callable[[], float] = time.time,
        max_total_bytes: int | None = None,
    ) -> None:
        """`max_total_bytes` caps the ciphertext bytes held by live (unexpired)
        pastes, so the disk cannot be filled. None means no cap."""
        if max_total_bytes is not None and max_total_bytes <= 0:
            raise ValueError("max_total_bytes must be positive")
        self.db_path = db_path
        self.clock = clock
        self.max_total_bytes = max_total_bytes
        conn = self._connect()
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(SCHEMA)
            columns = {row[1] for row in conn.execute("PRAGMA table_info(pastes)")}
            for column, ddl in MIGRATIONS.items():
                if column not in columns:
                    conn.execute(ddl)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_pastes_owner_hash ON pastes (owner_hash)")
        finally:
            conn.close()

    def _connect(self) -> sqlite3.Connection:
        # One short-lived connection per operation keeps this safe across threads.
        # isolation_level=None lets us issue BEGIN IMMEDIATE ourselves.
        conn = sqlite3.connect(self.db_path, timeout=10, isolation_level=None)
        conn.execute("PRAGMA busy_timeout=10000")
        # Overwrite deleted content with zeros instead of just marking pages free,
        # so burned/expired ciphertext does not linger in the database file.
        conn.execute("PRAGMA secure_delete=ON")
        return conn

    def _transaction(self, fn):
        """Run fn(conn) inside BEGIN IMMEDIATE ... COMMIT (rollback on error)."""
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                result = fn(conn)
                conn.execute("COMMIT")
                return result
            except BaseException:
                conn.execute("ROLLBACK")
                raise
        finally:
            conn.close()

    def checkpoint(self) -> None:
        """Copy the WAL into the main database and truncate the WAL file.

        With WAL, the original page images (including ciphertext of pastes that
        were since wiped) stay in the -wal file until a checkpoint. Run this
        periodically so they are removed from disk."""
        conn = self._connect()
        try:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            conn.close()

    # ---- create / read ------------------------------------------------------

    def create(
        self,
        paste_id: str,
        *,
        ciphertext: bytes,
        iv: bytes,
        salt: bytes | None,
        has_password: bool,
        expires_in_seconds: int,
        max_views: int,
        owner_hash: bytes | None = None,
    ) -> None:
        now = self.clock()

        def run(conn):
            # IMMEDIATE takes the write lock first, so concurrent creates cannot
            # both pass the quota check and overshoot it together.
            if self.max_total_bytes is not None:
                (used,) = conn.execute(
                    "SELECT COALESCE(SUM(length(ciphertext)), 0) FROM pastes"
                    " WHERE status = 'active' AND expires_at > ?",
                    (now,),
                ).fetchone()
                if used + len(ciphertext) > self.max_total_bytes:
                    raise StorageFullError()
            conn.execute(
                "INSERT INTO pastes (id, ciphertext, iv, salt, has_password,"
                " created_at, expires_at, max_views, views, status, owner_hash)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', ?)",
                (paste_id, ciphertext, iv, salt, int(has_password), now,
                 now + expires_in_seconds, max_views, owner_hash),
            )

        self._transaction(run)

    def readable_size(self, paste_id: str) -> int | None:
        """Ciphertext size of a paste that can still be read, without using a
        view (for the egress budget). None if missing, expired, burned or out
        of views."""
        now = self.clock()
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT length(ciphertext) FROM pastes"
                " WHERE id = ? AND status = 'active' AND views < max_views AND expires_at > ?",
                (paste_id, now),
            ).fetchone()
        finally:
            conn.close()
        return None if row is None else int(row[0])

    def consume(self, paste_id: str) -> Paste | None:
        """Atomically count one view and return the paste, or None if it is
        missing, expired, burned or out of views. The content is wiped as soon
        as the last allowed view is handed out, or when found expired."""
        now = self.clock()

        def run(conn):
            row = conn.execute(
                "UPDATE pastes SET views = views + 1"
                " WHERE id = ? AND status = 'active' AND views < max_views AND expires_at > ?"
                " RETURNING ciphertext, iv, salt, has_password, views, max_views",
                (paste_id, now),
            ).fetchone()
            if row is None:
                # Expired but not yet swept: wipe it now.
                conn.execute(
                    "UPDATE pastes SET ciphertext = x'', iv = x'', salt = NULL, status = 'expired'"
                    " WHERE id = ? AND status = 'active' AND expires_at <= ?",
                    (paste_id, now),
                )
                return None
            ciphertext, iv, salt, has_password, views, max_views = row
            if views >= max_views:
                conn.execute(_TOMBSTONE, (BURNED, paste_id))
            return Paste(ciphertext=ciphertext, iv=iv, salt=salt, has_password=bool(has_password))

        return self._transaction(run)

    # ---- owner operations ---------------------------------------------------------

    def _expire_due(self, conn, now: float, where: str = "", params: tuple = ()) -> int:
        return conn.execute(
            "UPDATE pastes SET ciphertext = x'', iv = x'', salt = NULL, status = 'expired'"
            f" WHERE status = 'active' AND expires_at <= ?{where}",
            (now, *params),
        ).rowcount

    def list_owned(self, owner_hash: bytes) -> list[PasteInfo]:
        """All pastes (including tombstones) created with this owner token."""
        now = self.clock()

        def run(conn):
            self._expire_due(conn, now, " AND owner_hash = ?", (owner_hash,))
            rows = conn.execute(
                "SELECT id, created_at, expires_at, max_views, views, status, owner_hash"
                " FROM pastes WHERE owner_hash = ? ORDER BY created_at DESC",
                (owner_hash,),
            ).fetchall()
            # The indexed lookup finds candidates; the constant-time comparison
            # is what grants access.
            return [
                PasteInfo(id=r[0], created_at=r[1], expires_at=r[2], max_views=r[3], views=r[4], status=r[5])
                for r in rows
                if r[6] is not None and hmac.compare_digest(r[6], owner_hash)
            ]

        return self._transaction(run)

    def burn_owned(self, paste_id: str, owner_hash: bytes) -> PasteInfo | None:
        """Burn a paste early if `owner_hash` matches. Returns its updated
        metadata, or None if there is no such paste or the token is wrong."""
        now = self.clock()

        def run(conn):
            row = conn.execute(
                "SELECT owner_hash, status, expires_at FROM pastes WHERE id = ?", (paste_id,)
            ).fetchone()
            if row is None or row[0] is None or not hmac.compare_digest(row[0], owner_hash):
                return None
            stored_hash, status, expires_at = row
            if status == ACTIVE:
                conn.execute(_TOMBSTONE, (EXPIRED if expires_at <= now else BURNED, paste_id))
            r = conn.execute(
                "SELECT id, created_at, expires_at, max_views, views, status FROM pastes WHERE id = ?",
                (paste_id,),
            ).fetchone()
            return PasteInfo(*r)

        return self._transaction(run)

    # ---- housekeeping ---------------------------------------------------------------

    def purge_expired(self) -> int:
        """Wipe pastes whose time is up, and delete tombstones past retention.
        Returns how many rows changed."""
        now = self.clock()

        def run(conn):
            wiped = self._expire_due(conn, now)
            deleted = conn.execute(
                "DELETE FROM pastes WHERE status != 'active' AND expires_at + ? <= ?",
                (TOMBSTONE_RETENTION_SECONDS, now),
            ).rowcount
            return wiped + deleted

        return self._transaction(run)

    def delete(self, paste_id: str) -> bool:
        """Burn a paste without an owner check. Used for reports: whoever has a
        link may delete what it holds."""
        def run(conn):
            return conn.execute(
                _TOMBSTONE + " AND status = 'active'", (BURNED, paste_id)
            ).rowcount > 0

        return self._transaction(run)

    # ---- test / diagnostic helpers ------------------------------------------------

    def exists(self, paste_id: str) -> bool:
        """Is the paste still stored with its content (status active)?"""
        return self.status(paste_id) == ACTIVE

    def status(self, paste_id: str) -> str | None:
        """The paste's status, or None if no row (not even a tombstone) exists."""
        conn = self._connect()
        try:
            row = conn.execute("SELECT status FROM pastes WHERE id = ?", (paste_id,)).fetchone()
            return row[0] if row else None
        finally:
            conn.close()
