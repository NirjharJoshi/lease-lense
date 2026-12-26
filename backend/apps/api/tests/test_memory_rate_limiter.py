import asyncio
import hashlib

import pytest

from api.adapters.memory_rate_limiter import (
    InMemoryEmergencyRateLimiter,
    InMemoryRateLimiter,
)
from api.ports.rate_limiter import RateLimitResult, RateLimiter
from api.security.ip_hash import extract_and_hash_client_ip, hash_client_ip


class FakeClock:
    def __init__(self, now: float = 0.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def _key(label: str) -> str:
    return hash_client_ip(label, "test-salt")


def _check(limiter: RateLimiter, ip_hash: str) -> RateLimitResult:
    return asyncio.run(limiter.check_and_increment(ip_hash))


def test_hash_client_ip_is_deterministic_and_uses_salt() -> None:
    expected = hashlib.sha256(b"203.0.113.8:salt-a").hexdigest()

    assert hash_client_ip("203.0.113.8", "salt-a") == expected
    assert hash_client_ip("203.0.113.8", "salt-a") == expected
    assert hash_client_ip("203.0.113.8", "salt-b") != expected


def test_extract_and_hash_client_ip_uses_first_trusted_forwarded_address() -> None:
    result = extract_and_hash_client_ip(
        {"X-FORWARDED-FOR": "203.0.113.8, 198.51.100.4"},
        "10.0.0.2",
        "salt-a",
    )

    assert result == hash_client_ip("203.0.113.8", "salt-a")


def test_extract_and_hash_client_ip_falls_back_to_socket_for_invalid_header() -> None:
    result = extract_and_hash_client_ip(
        {"x-forwarded-for": "not-an-ip, 198.51.100.4"},
        "2001:db8::7",
        "salt-a",
    )

    assert result == hash_client_ip("2001:db8::7", "salt-a")


def test_extract_and_hash_client_ip_rejects_missing_or_invalid_addresses() -> None:
    with pytest.raises(ValueError, match="No valid client IP address"):
        extract_and_hash_client_ip({"x-forwarded-for": "not-an-ip"}, None, "salt-a")


def test_daily_limiter_enforces_quota_and_reports_retry_time() -> None:
    limiter: RateLimiter = InMemoryRateLimiter(daily_limit=2, clock=FakeClock())
    ip_hash = _key("daily-client")

    assert isinstance(limiter, RateLimiter)
    assert _check(limiter, ip_hash) == RateLimitResult(True, 1, 0, False)
    assert _check(limiter, ip_hash) == RateLimitResult(True, 0, 0, False)
    assert _check(limiter, ip_hash) == RateLimitResult(False, 0, 86_400, False)


def test_daily_limiter_resets_window_and_rounds_retry_up() -> None:
    clock = FakeClock()
    limiter = InMemoryRateLimiter(daily_limit=1, clock=clock)
    ip_hash = _key("window-client")

    assert _check(limiter, ip_hash).allowed
    clock.now = 86_399.25
    denied = _check(limiter, ip_hash)
    assert denied.allowed is False
    assert denied.retry_after_seconds == 1

    clock.now = 86_400
    reset = _check(limiter, ip_hash)
    assert reset == RateLimitResult(True, 0, 0, False)


def test_daily_limiter_evicts_oldest_bucket_at_capacity() -> None:
    limiter = InMemoryRateLimiter(daily_limit=1, max_entries=2, clock=FakeClock())
    first, second, third = (_key(label) for label in ("first", "second", "third"))

    assert _check(limiter, first).allowed
    assert _check(limiter, second).allowed
    # Reusing the first key does not move its original window ahead of newer buckets.
    assert _check(limiter, first).allowed is False
    assert _check(limiter, third).allowed
    assert len(limiter._buckets) == 2
    assert _check(limiter, first).allowed


def test_emergency_limiter_is_strict_and_always_marks_degraded() -> None:
    clock = FakeClock()
    limiter: RateLimiter = InMemoryEmergencyRateLimiter(clock=clock)
    ip_hash = _key("emergency-client")

    assert isinstance(limiter, RateLimiter)
    assert _check(limiter, ip_hash) == RateLimitResult(True, 0, 0, True)
    assert _check(limiter, ip_hash) == RateLimitResult(False, 0, 3_600, True)

    clock.now = 3_599.5
    assert _check(limiter, ip_hash).retry_after_seconds == 1
    clock.now = 3_600
    assert _check(limiter, ip_hash) == RateLimitResult(True, 0, 0, True)


def test_limiters_reject_raw_ip_addresses_as_keys() -> None:
    limiter = InMemoryRateLimiter(clock=FakeClock())

    with pytest.raises(ValueError, match="lowercase SHA-256 hex digest"):
        _check(limiter, "203.0.113.8")


def test_expired_buckets_are_removed() -> None:
    clock = FakeClock()
    limiter = InMemoryRateLimiter(daily_limit=1, max_entries=2, clock=clock)
    first, second = _key("expiry-first"), _key("expiry-second")

    assert _check(limiter, first).allowed
    clock.now = 1
    assert _check(limiter, second).allowed
    assert len(limiter._buckets) == 2

    clock.now = 86_401
    assert _check(limiter, second).allowed
    assert len(limiter._buckets) == 1
