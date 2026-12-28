"""Byte budgets for data the server sends out (egress) and takes in (uploads).

Why: request-count rate limits alone don't bound bandwidth. One client can
create a 7 MB paste with 100 views and read it 30 times a minute: ~300 MB a
minute, ~18 GB an hour per IP, and without a ceiling across many IPs. On hosts
that bill for outbound traffic that is a direct cost to the operator.

Two sliding-window budgets are checked BEFORE a view is used up:
- per client IP (fair share; a single client cannot drain the site), and
- for the whole server (a hard ceiling on egress, whatever the number of IPs).

A read that would go over either budget is refused (429 / 503 with
Retry-After) and the paste keeps its view.

Uploads can have an hourly allowance per client IP too, so that one visitor
can't fill the storage for everyone (off unless it is configured).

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


# Entries closer together than this part of the window are merged (a minute for
# a day), so many small reads can't fill the memory.
MERGE_FRACTION = 1 / 1440


class _Window:
    """Bytes counted in the last `window` seconds, as (time, bytes) entries."""

    __slots__ = ("entries", "total")

    def __init__(self) -> None:
        self.entries: deque[tuple[float, int]] = deque()
        self.total = 0

    def trim(self, cutoff: float) -> None:
        while self.entries and self.entries[0][0] <= cutoff:
            self.total -= self.entries.popleft()[1]

    def add(self, now: float, nbytes: int, window: float) -> None:
        """Merged bytes leave the window together with the first of them, so at
        most MERGE_FRACTION of the window too early."""
        if self.entries and now - self.entries[-1][0] < window * MERGE_FRACTION:
            first, merged = self.entries[-1]
            self.entries[-1] = (first, merged + nbytes)
        else:
            self.entries.append((now, nbytes))
        self.total += nbytes

    def wait(self, need: int, limit: int, now: float, window: float) -> float:
        """Seconds until `need` more bytes fit, 0 when they fit now. Something
        larger than the whole limit fits when nothing else is in the window, so
        no paste is ever unreadable."""
        self.trim(now - window)
        if not self.total or self.total + need <= limit:
            return 0.0
        excess = self.total + need - limit
        freed = 0
        for t, n in self.entries:
            freed += n
            if freed >= excess:
                return t + window - now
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
        """Would sending `nbytes` to `client` fit both budgets? Records nothing."""
        now = self._clock()
        win = self._clients.get(client)
        wait = win.wait(nbytes, self.per_client_bytes, now, self.per_client_window) if win else 0
        if wait:
            return BudgetDecision(False, "client", wait)
        wait = self.server_wait(nbytes)
        if wait:
            return BudgetDecision(False, "server", wait)
        return BudgetDecision(True)

    def server_wait(self, nbytes: int) -> float:
        """Seconds until the server-wide budget has room for `nbytes`, 0 if it has."""
        return self._server.wait(nbytes, self.server_bytes, self._clock(), self.server_window)

    def record(self, client: str, nbytes: int) -> None:
        now = self._clock()
        self._clients.setdefault(client, _Window()).add(now, nbytes, self.per_client_window)
        self._server.add(now, nbytes, self.server_window)

    def sweep(self) -> None:
        with self.lock:
            _forget_idle(self._clients, self._clock() - self.per_client_window)


class UploadBudget:
    """Bytes one client may upload per window."""

    def __init__(self, *, per_client_bytes: int, window: float, clock: Callable[[], float] = time.monotonic) -> None:
        if per_client_bytes <= 0 or window <= 0:
            raise ValueError("budgets and windows must be positive")
        self.per_client_bytes = per_client_bytes
        self.window = window
        self._clock = clock
        self._clients: dict[str, _Window] = {}
        # Held across check + store + record so concurrent uploads can't overshoot.
        self.lock = threading.Lock()

    def check(self, client: str, nbytes: int) -> BudgetDecision:
        """Would `nbytes` more from `client` fit? Records nothing."""
        win = self._clients.get(client)
        wait = win.wait(nbytes, self.per_client_bytes, self._clock(), self.window) if win else 0
        return BudgetDecision(False, "client", wait) if wait else BudgetDecision(True)

    def record(self, client: str, nbytes: int) -> None:
        self._clients.setdefault(client, _Window()).add(self._clock(), nbytes, self.window)

    def sweep(self) -> None:
        with self.lock:
            _forget_idle(self._clients, self._clock() - self.window)


def _forget_idle(clients: dict[str, _Window], cutoff: float) -> None:
    """Drop clients with nothing left in their window."""
    for key, win in list(clients.items()):
        win.trim(cutoff)
        if not win.entries:
            del clients[key]
