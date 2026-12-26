from dataclasses import dataclass
from typing import Protocol, runtime_checkable


@dataclass(frozen=True, slots=True)
class RateLimitResult:
    allowed: bool
    remaining: int
    retry_after_seconds: int
    degraded_mode: bool


@runtime_checkable
class RateLimiter(Protocol):
    async def check_and_increment(self, ip_hash: str) -> RateLimitResult: ...
