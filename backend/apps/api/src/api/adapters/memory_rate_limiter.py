"""Bounded, zero-persistence in-memory rate limiters for the API edge."""

import re
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from math import ceil

from api.ports.rate_limiter import RateLimitResult

_SHA256_HEX = re.compile(r"[0-9a-f]{64}\Z")
_DEFAULT_MAX_ENTRIES = 10_000


@dataclass(slots=True)
class _Bucket:
    started_at: float
    count: int = 0


class _WindowRateLimiter:
    """Shared fixed-window counter; keys must already be salted SHA-256 hashes."""

    def __init__(
        self,
        *,
        limit: int,
        window_seconds: int,
        degraded_mode: bool,
        max_entries: int,
        clock: Callable[[], float] | None,
    ) -> None:
        if limit < 1:
            raise ValueError("limit must be at least 1")
        if max_entries < 1:
            raise ValueError("max_entries must be at least 1")

        self._limit = limit
        self._window_seconds = window_seconds
        self._degraded_mode = degraded_mode
        self._max_entries = max_entries
        self._clock = clock or time.monotonic
        # Entries remain ordered by window start, making expiry pruning bounded by
        # the number of expired entries instead of scanning the whole bucket table.
        self._buckets: OrderedDict[str, _Bucket] = OrderedDict()

    async def check_and_increment(self, ip_hash: str) -> RateLimitResult:
        """Atomically consume one request for a pre-hashed address."""
        if _SHA256_HEX.fullmatch(ip_hash) is None:
            raise ValueError("ip_hash must be a lowercase SHA-256 hex digest")

        now = self._clock()
        self._remove_expired(now)
        bucket = self._buckets.get(ip_hash)
        if bucket is None:
            if len(self._buckets) >= self._max_entries:
                self._buckets.popitem(last=False)
            bucket = _Bucket(started_at=now)
            self._buckets[ip_hash] = bucket

        elapsed = max(0.0, now - bucket.started_at)
        retry_after = max(0, ceil(self._window_seconds - elapsed))
        if bucket.count >= self._limit:
            return RateLimitResult(
                allowed=False,
                remaining=0,
                retry_after_seconds=retry_after,
                degraded_mode=self._degraded_mode,
            )

        bucket.count += 1
        return RateLimitResult(
            allowed=True,
            remaining=self._limit - bucket.count,
            retry_after_seconds=0,
            degraded_mode=self._degraded_mode,
        )

    def _remove_expired(self, now: float) -> None:
        while self._buckets:
            oldest_hash = next(iter(self._buckets))
            oldest_bucket = self._buckets[oldest_hash]
            if now - oldest_bucket.started_at < self._window_seconds:
                return
            self._buckets.popitem(last=False)


class InMemoryRateLimiter(_WindowRateLimiter):
    """Daily in-memory limiter used when rate limiting is configured locally."""

    def __init__(
        self,
        daily_limit: int = 10,
        *,
        max_entries: int = _DEFAULT_MAX_ENTRIES,
        clock: Callable[[], float] | None = None,
    ) -> None:
        super().__init__(
            limit=daily_limit,
            window_seconds=24 * 60 * 60,
            degraded_mode=False,
            max_entries=max_entries,
            clock=clock,
        )


class InMemoryEmergencyRateLimiter(_WindowRateLimiter):
    """Stricter hourly in-memory fallback used during external-store outages."""

    def __init__(
        self,
        hourly_limit: int = 1,
        *,
        max_entries: int = _DEFAULT_MAX_ENTRIES,
        clock: Callable[[], float] | None = None,
    ) -> None:
        super().__init__(
            limit=hourly_limit,
            window_seconds=60 * 60,
            degraded_mode=True,
            max_entries=max_entries,
            clock=clock,
        )
