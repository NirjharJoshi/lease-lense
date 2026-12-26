"""Composition factory for API-edge rate-limit adapters."""

from api.adapters.memory_rate_limiter import InMemoryEmergencyRateLimiter, InMemoryRateLimiter
from api.adapters.upstash_rate_limiter import UpstashRateLimiter
from api.config import ApiSettings
from api.ports.rate_limiter import RateLimiter
from upstash_redis.asyncio import Redis as AsyncRedis


def build_rate_limiter(settings: ApiSettings) -> RateLimiter:
    """Build the configured limiter without exposing storage details to callers."""
    if settings.rate_limit_backend == "memory":
        return InMemoryRateLimiter(daily_limit=settings.rate_limit_daily_max)

    if settings.rate_limit_backend == "upstash":
        emergency_limiter = InMemoryEmergencyRateLimiter(
            hourly_limit=settings.emergency_rate_limit_hourly_max
        )
        redis = AsyncRedis(
            settings.upstash_redis_rest_url,
            settings.upstash_redis_rest_token,
            rest_retries=0,
            allow_telemetry=False,
        )
        return UpstashRateLimiter(
            redis,
            emergency_limiter,
            daily_limit=settings.rate_limit_daily_max,
        )

    raise ValueError("RATE_LIMIT_BACKEND must be 'memory' or 'upstash'")
