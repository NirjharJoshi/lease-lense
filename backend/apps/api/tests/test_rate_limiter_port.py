import asyncio
from dataclasses import FrozenInstanceError

import pytest

from api.ports.rate_limiter import RateLimitResult, RateLimiter


class DummyRateLimiter:
    async def check_and_increment(self, ip_hash: str) -> RateLimitResult:
        assert ip_hash == "hashed-ip"
        return RateLimitResult(
            allowed=True,
            remaining=4,
            retry_after_seconds=0,
            degraded_mode=False,
        )


def test_dummy_adapter_conforms_to_rate_limiter_protocol() -> None:
    rate_limiter: RateLimiter = DummyRateLimiter()

    assert isinstance(rate_limiter, RateLimiter)
    result = asyncio.run(rate_limiter.check_and_increment("hashed-ip"))

    assert result == RateLimitResult(
        allowed=True,
        remaining=4,
        retry_after_seconds=0,
        degraded_mode=False,
    )


def test_rate_limit_result_is_immutable() -> None:
    result = RateLimitResult(
        allowed=True,
        remaining=4,
        retry_after_seconds=0,
        degraded_mode=False,
    )

    with pytest.raises(FrozenInstanceError):
        result.allowed = False
