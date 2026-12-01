"""IP-based rate limiting.

`RateLimiter` is a small interface so the in-process implementation can be
swapped for a shared one (e.g. Redis sorted sets) when running more than one
server process. The in-process limiter is per-process: with N workers, each
client effectively gets N times the limit.
"""

from __future__ import annotations

import ipaddress
import math
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable, Protocol

from starlette.types import Scope


@dataclass(frozen=True)
class RateLimitResult:
    allowed: bool
    # Seconds until the next request would be allowed (0 when allowed).
    retry_after: float = 0.0

    @property
    def retry_after_header(self) -> str:
        """Retry-After value: whole seconds, rounded up, at least 1."""
        return str(max(1, math.ceil(self.retry_after)))


class RateLimiter(Protocol):
    """Async so a network-backed limiter (Redis) does not block the event loop.
    It is called from ASGI middleware before the request body is read."""

    async def hit(self, key: str, limit: int, window_seconds: float) -> RateLimitResult:
        """Record one request for `key` if it is within `limit` requests per
        sliding `window_seconds`. Rejected requests are not recorded."""
        ...

    async def sweep(self) -> None:
        """Drop state that no longer affects any decision (optional housekeeping)."""
        ...


class InMemorySlidingWindowLimiter:
    """Sliding-window-log limiter: keeps the timestamps of accepted requests in
    the last window for each key. Exact (no fixed-window burst at the boundary),
    and memory per key is bounded by `limit` timestamps."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._hits: dict[str, deque[float]] = {}
        self._windows: dict[str, float] = {}
        self._lock = threading.Lock()

    async def hit(self, key: str, limit: int, window_seconds: float) -> RateLimitResult:
        if limit <= 0 or window_seconds <= 0:
            raise ValueError("limit and window_seconds must be positive")
        now = self._clock()
        with self._lock:
            hits = self._hits.setdefault(key, deque())
            self._windows[key] = window_seconds
            cutoff = now - window_seconds
            while hits and hits[0] <= cutoff:
                hits.popleft()
            if len(hits) < limit:
                hits.append(now)
                return RateLimitResult(allowed=True)
            # Full: the oldest hit in the window must expire before another fits.
            return RateLimitResult(allowed=False, retry_after=hits[0] + window_seconds - now)

    async def sweep(self) -> None:
        now = self._clock()
        with self._lock:
            stale = [k for k, h in self._hits.items() if not h or h[-1] <= now - self._windows[k]]
            for k in stale:
                del self._hits[k]
                del self._windows[k]


# ---------------------------------------------------------------------------
# Client identification
# ---------------------------------------------------------------------------

def client_ip(scope: Scope, trusted_proxy_count: int = 0) -> str:
    """Return the client address to rate-limit on.

    SPOOFING RISK: X-Forwarded-For is just a request header, and any client can
    send one with whatever addresses it likes. If we trusted it unconditionally,
    an attacker could put a new fake IP in every request and never be limited
    (or frame someone else's IP). So by default (trusted_proxy_count=0) we
    ignore it completely and use the TCP socket address.

    When the app runs behind N reverse proxies we control, each proxy appends
    the address it received the connection from. The rightmost N entries were
    therefore written by our own proxies and can be trusted; anything to the
    left of those came from the client and may be forged. The real client is
    the entry our outermost proxy wrote: the N-th from the right. Set
    TRUSTED_PROXY_COUNT to exactly the number of proxies in front of the app:
    too high and clients can spoof their IP again; too low and every request
    appears to come from a proxy.

    If the header is missing, has fewer than N entries, or the chosen entry
    is not a valid IP, we fall back to the socket address.
    """
    peer = scope.get("client")
    socket_addr = peer[0] if peer else "unknown"

    if trusted_proxy_count > 0:
        values = [v.decode("latin-1") for k, v in scope.get("headers", []) if k.lower() == b"x-forwarded-for"]
        hops = [h.strip() for h in ",".join(values).split(",") if h.strip()]
        if len(hops) >= trusted_proxy_count:
            candidate = hops[-trusted_proxy_count]
            try:
                return _normalize(str(ipaddress.ip_address(candidate)))
            except ValueError:
                pass
    return _normalize(socket_addr)


def _normalize(addr: str) -> str:
    """Rate-limit IPv6 clients per /64: one subscriber usually owns a whole /64,
    so per-address limits would be trivial to bypass by rotating addresses."""
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return addr  # not an IP (e.g. a unix socket or test client); use as-is
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped:
            return str(ip.ipv4_mapped)
        return str(ipaddress.IPv6Network(f"{ip}/64", strict=False))
    return str(ip)
