"""Upstash REST rate limiter with a fail-closed in-memory emergency fallback."""

from __future__ import annotations

import asyncio
import re
from typing import Any, Protocol

from api.adapters.memory_rate_limiter import InMemoryEmergencyRateLimiter
from api.observability.logger import log_event
from api.ports.rate_limiter import RateLimitResult

_SHA256_HEX = re.compile(r"[0-9a-f]{64}\Z")
_DAILY_WINDOW_SECONDS = 24 * 60 * 60
_DEFAULT_REQUEST_TIMEOUT_SECONDS = 5.0

_ATOMIC_INCREMENT_SCRIPT = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return {count, redis.call('TTL', KEYS[1])}
"""


class _RedisEvalClient(Protocol):
    async def eval(
        self,
        script: str,
        keys: list[str] | None = None,
        args: list[str] | None = None,
    ) -> Any: ...

    async def close(self) -> None: ...


class UpstashRateLimiter:
    """Count requests in Upstash using only pre-hashed client-IP keys."""

    def __init__(
        self,
        redis: _RedisEvalClient,
        emergency_limiter: InMemoryEmergencyRateLimiter,
        *,
        daily_limit: int = 10,
        request_timeout_seconds: float = _DEFAULT_REQUEST_TIMEOUT_SECONDS,
    ) -> None:
        if daily_limit < 1:
            raise ValueError("daily_limit must be at least 1")
        if request_timeout_seconds <= 0:
            raise ValueError("request_timeout_seconds must be greater than 0")

        self._redis = redis
        self._emergency_limiter = emergency_limiter
        self._daily_limit = daily_limit
        self._request_timeout_seconds = request_timeout_seconds

    async def check_and_increment(self, ip_hash: str) -> RateLimitResult:
        """Atomically consume one daily request or fall back on store failure."""
        if _SHA256_HEX.fullmatch(ip_hash) is None:
            raise ValueError("ip_hash must be a lowercase SHA-256 hex digest")

        key = f"rl:{ip_hash}"
        try:
            async with asyncio.timeout(self._request_timeout_seconds):
                result = await self._redis.eval(
                    _ATOMIC_INCREMENT_SCRIPT,
                    keys=[key],
                    args=[str(_DAILY_WINDOW_SECONDS)],
                )
            count, ttl = self._parse_result(result)
        except Exception as error:
            # Do not serialize exception text or provider response data: either may
            # contain credentials or other untrusted values.
            log_event(
                "WARNING",
                "rate_limit_fallback",
                rate_limit_backend="memory_fallback",
                error_class=type(error).__name__,
            )
            return await self._emergency_limiter.check_and_increment(ip_hash)

        if count > self._daily_limit:
            return RateLimitResult(
                allowed=False,
                remaining=0,
                retry_after_seconds=ttl,
                degraded_mode=False,
            )

        return RateLimitResult(
            allowed=True,
            remaining=self._daily_limit - count,
            retry_after_seconds=0,
            degraded_mode=False,
        )

    async def close(self) -> None:
        """Close the Upstash client's underlying HTTP resources."""
        await self._redis.close()

    @staticmethod
    def _parse_result(result: Any) -> tuple[int, int]:
        if (
            not isinstance(result, (list, tuple))
            or len(result) != 2
            or not all(isinstance(value, int) and not isinstance(value, bool) for value in result)
        ):
            raise ValueError("Upstash returned an invalid rate-limit counter result")

        count, ttl = result
        if count < 1 or ttl < 0:
            raise ValueError("Upstash returned an invalid rate-limit counter or TTL")
        return count, ttl
