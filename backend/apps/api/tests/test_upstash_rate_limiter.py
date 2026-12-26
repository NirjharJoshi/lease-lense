import asyncio
import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from upstash_redis.errors import UpstashError

from api.adapters.memory_rate_limiter import InMemoryEmergencyRateLimiter, InMemoryRateLimiter
from api.adapters.rate_limiter_factory import build_rate_limiter
from api.adapters.upstash_rate_limiter import UpstashRateLimiter
from api.config import ApiSettings
from api.ports.rate_limiter import RateLimitResult, RateLimiter
from api.security.ip_hash import hash_client_ip


class FakeUpstashRedis:
    def __init__(self, failure: Exception | None = None) -> None:
        self.failure = failure
        self.counts: dict[str, int] = {}
        self.calls: list[tuple[str, list[str] | None, list[str] | None]] = []
        self.closed = False

    async def eval(
        self,
        script: str,
        keys: list[str] | None = None,
        args: list[str] | None = None,
    ) -> Any:
        if self.failure is not None:
            raise self.failure
        assert keys is not None
        assert args is not None
        self.calls.append((script, keys, args))
        key = keys[0]
        self.counts[key] = self.counts.get(key, 0) + 1
        return [self.counts[key], int(args[0])]

    async def close(self) -> None:
        self.closed = True


def _key(label: str = "tenant") -> str:
    return hash_client_ip(label, "test-salt")


def _check(limiter: RateLimiter, ip_hash: str) -> RateLimitResult:
    return asyncio.run(limiter.check_and_increment(ip_hash))


def _http_503() -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "https://upstash.example.test")
    response = httpx.Response(503, request=request)
    return httpx.HTTPStatusError("Upstream returned 503", request=request, response=response)


@pytest.mark.parametrize(
    "failure_factory",
    [
        pytest.param(lambda: TimeoutError("request timed out"), id="timeout"),
        pytest.param(_http_503, id="http-503"),
        pytest.param(lambda: UpstashError("quota exceeded"), id="quota-error"),
    ],
)
def test_store_failure_uses_strict_emergency_limiter_and_logs_safely(
    failure_factory: Callable[[], Exception], capsys: pytest.CaptureFixture[str]
) -> None:
    redis = FakeUpstashRedis(failure=failure_factory())
    emergency = InMemoryEmergencyRateLimiter(hourly_limit=1)
    limiter = UpstashRateLimiter(redis, emergency, daily_limit=10)
    ip_hash = _key("outage-client")

    assert _check(limiter, ip_hash) == RateLimitResult(True, 0, 0, True)
    assert _check(limiter, ip_hash) == RateLimitResult(False, 0, 3_600, True)

    records = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert len(records) == 2
    for record in records:
        assert record["level"] == "WARNING"
        assert record["event"] == "rate_limit_fallback"
        assert record["rate_limit_backend"] == "memory_fallback"
        assert "error_class" in record
        assert "request timed out" not in json.dumps(record)
        assert "quota exceeded" not in json.dumps(record)


def test_upstash_limiter_atomically_increments_and_enforces_daily_limit() -> None:
    redis = FakeUpstashRedis()
    limiter = UpstashRateLimiter(redis, InMemoryEmergencyRateLimiter(), daily_limit=2)
    ip_hash = _key("daily-client")

    assert _check(limiter, ip_hash) == RateLimitResult(True, 1, 0, False)
    assert _check(limiter, ip_hash) == RateLimitResult(True, 0, 0, False)
    assert _check(limiter, ip_hash) == RateLimitResult(False, 0, 86_400, False)

    assert len(redis.calls) == 3
    for script, keys, args in redis.calls:
        assert "redis.call('INCR', KEYS[1])" in script
        assert "redis.call('EXPIRE', KEYS[1], ARGV[1])" in script
        assert keys == [f"rl:{ip_hash}"]
        assert args == ["86400"]


def test_upstash_limiter_rejects_raw_ip_before_calling_store() -> None:
    redis = FakeUpstashRedis()
    limiter = UpstashRateLimiter(redis, InMemoryEmergencyRateLimiter())

    with pytest.raises(ValueError, match="lowercase SHA-256 hex digest"):
        _check(limiter, "203.0.113.8")

    assert redis.calls == []


def test_upstash_limiter_closes_its_redis_client() -> None:
    redis = FakeUpstashRedis()
    limiter = UpstashRateLimiter(redis, InMemoryEmergencyRateLimiter())

    asyncio.run(limiter.close())

    assert redis.closed is True


def test_factory_selects_configured_memory_limiter() -> None:
    settings = ApiSettings(rate_limit_backend="memory", rate_limit_daily_max=3)

    limiter = build_rate_limiter(settings)

    assert isinstance(limiter, InMemoryRateLimiter)
    assert _check(limiter, _key("memory-client")) == RateLimitResult(True, 2, 0, False)


def test_factory_selects_upstash_with_emergency_limiter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    constructed: list[tuple[str, str, dict[str, object]]] = []
    redis = FakeUpstashRedis()

    def make_redis(url: str, token: str, **kwargs: object) -> FakeUpstashRedis:
        constructed.append((url, token, kwargs))
        return redis

    monkeypatch.setattr("api.adapters.rate_limiter_factory.AsyncRedis", make_redis)
    settings = ApiSettings(
        rate_limit_backend="upstash",
        upstash_redis_rest_url="https://upstash.example.test",
        upstash_redis_rest_token="test-token",
        rate_limit_daily_max=4,
        emergency_rate_limit_hourly_max=1,
    )

    limiter = build_rate_limiter(settings)

    assert isinstance(limiter, UpstashRateLimiter)
    assert isinstance(limiter._emergency_limiter, InMemoryEmergencyRateLimiter)
    assert constructed == [
        (
            "https://upstash.example.test",
            "test-token",
            {"rest_retries": 0, "allow_telemetry": False},
        )
    ]
    assert _check(limiter, _key("upstash-client")) == RateLimitResult(True, 3, 0, False)


def test_factory_rejects_unknown_backend() -> None:
    settings = ApiSettings(rate_limit_backend="unknown")

    with pytest.raises(ValueError, match="RATE_LIMIT_BACKEND"):
        build_rate_limiter(settings)
