"""Byte budgets for data the server sends out (egress).

Why: request-count rate limits alone don't bound bandwidth. One client can
create a 7 MB paste with 100 views and read it 30 times a minute: ~300 MB a
minute, ~18 GB an hour per IP, and without a ceiling across many IPs. On hosts
that bill for outbound traffic that is a direct cost to the operator.

Two sliding-window budgets are checked BEFORE a view is used up:
- per client IP (fair share; a single client cannot drain the site), and
- for the whole server (a hard ceiling on egress, whatever the number of IPs).

A read that would go over either budget is refused (429 / 503 with
Retry-After) and the paste keeps its view.

In-process, like the rate limiter: with several worker processes each has its
own budget, so set the limits per process (the Docker image runs one worker).
"""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True)
class BudgetDecision:
    allowed: bool
    # Which budget refused: "client" or "server" (None when allowed).
    refused_by: str | None = None
    retry_after: float = 0.0

    @property
    def retry_after_header(self) -> str:
        return str(max(1, math.ceil(self.retry_after)))


class _Window:
    """Bytes sent in the last `window` seconds, as (time, bytes) entries."""

    __slots__ = ("entries", "total")

    def __init__(self) -> None:
        self.entries: deque[tuple[float, int]] = deque()
        self.total = 0

    def trim(self, cutoff: float) -> None:
        while self.entries and self.entries[0][0] <= cutoff:
            self.total -= self.entries.popleft()[1]

    def retry_after(self, need: int, limit: int, now: float, window: float) -> float:
        """Seconds until enough old entries expire for `need` more bytes to fit."""
        excess = self.total + need - limit
        freed = 0
        for t, n in self.entries:
            freed += n
            if freed >= excess:
                return max(0.0, t + window - now)
        return window


class EgressBudget:
    def __init__(
        self,
        *,
        per_client_bytes: int,
        per_client_window: float,
        server_bytes: int,
        server_window: float,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if min(per_client_bytes, server_bytes) <= 0 or min(per_client_window, server_window) <= 0:
            raise ValueError("budgets and windows must be positive")
        self.per_client_bytes = per_client_bytes
        self.per_client_window = per_client_window
        self.server_bytes = server_bytes
        self.server_window = server_window
        self._clock = clock
        self._clients: dict[str, _Window] = {}
        self._server = _Window()
        # Held across check + consume + record so concurrent reads can't overshoot.
        self.lock = threading.Lock()

    def check(self, client: str, nbytes: int) -> BudgetDecision:
        """Would sending `nbytes` to `client` fit both budgets? Records nothing.
        A single paste larger than a whole budget is still allowed when that
        budget is otherwise empty, so no paste is ever unreadable."""
        now = self._clock()
        self._server.trim(now - self.server_window)
        win = self._clients.get(client)
        if win is not None:
            win.trim(now - self.per_client_window)
        used = win.total if win else 0
        if used and used + nbytes > self.per_client_bytes:
            return BudgetDecision(False, "client", win.retry_after(nbytes, self.per_client_bytes, now, self.per_client_window))
        if self._server.total and self._server.total + nbytes > self.server_bytes:
            return BudgetDecision(False, "server", self._server.retry_after(nbytes, self.server_bytes, now, self.server_window))
        return BudgetDecision(True)

    def record(self, client: str, nbytes: int) -> None:
        now = self._clock()
        win = self._clients.setdefault(client, _Window())
        win.entries.append((now, nbytes))
        win.total += nbytes
        self._server.entries.append((now, nbytes))
        self._server.total += nbytes

    def sweep(self) -> None:
        """Drop clients with nothing left in their window."""
        now = self._clock()
        with self.lock:
            for key in [k for k, w in self._clients.items() if (w.trim(now - self.per_client_window), w.total)[1] == 0]:
                del self._clients[key]
