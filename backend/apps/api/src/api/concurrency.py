"""Process-local semaphore bulkhead for concurrent scans."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from time import perf_counter

from api.config import ApiSettings
from api.observability.logger import log_event


class QueueTimeoutError(TimeoutError):
    """Raised when a scan cannot acquire capacity before the bounded wait ends."""


class ScanConcurrencyBulkhead:
    """Bound active scans and expose a small, transport-neutral admission API."""

    def __init__(self, settings: ApiSettings | None = None) -> None:
        runtime_settings = settings or ApiSettings()
        self._max_concurrent_scans = runtime_settings.max_concurrent_scans
        self._queue_timeout_seconds = runtime_settings.queue_timeout_seconds
        self._semaphore = asyncio.Semaphore(self._max_concurrent_scans)
        self._active_scans = 0

    def snapshot(self) -> dict[str, int]:
        """Return the configured capacity and current active scan count."""
        return {
            "max_concurrent_scans": self._max_concurrent_scans,
            "active_scans": self._active_scans,
        }

    def is_saturated(self) -> bool:
        """Return whether all scan slots are currently occupied."""
        return self._active_scans >= self._max_concurrent_scans

    @asynccontextmanager
    async def acquire(self, timeout_seconds: float | None = None) -> AsyncIterator[None]:
        """Acquire a scan slot, waiting no longer than the configured queue timeout."""
        wait_timeout = self._queue_timeout_seconds if timeout_seconds is None else timeout_seconds
        was_saturated = self.is_saturated()
        started_at = perf_counter()

        try:
            await asyncio.wait_for(self._semaphore.acquire(), timeout=wait_timeout)
        except TimeoutError as exc:
            duration_ms = int((perf_counter() - started_at) * 1_000)
            log_event(
                "WARNING",
                "scan_queue_timeout",
                duration_ms=duration_ms,
                stage="queued",
                error_code="QUEUE_TIMEOUT",
                error_class=QueueTimeoutError.__name__,
            )
            raise QueueTimeoutError(
                "No scan slot became available before the queue timeout."
            ) from exc

        # There are no await points between semaphore acquisition and this count
        # update, so event-loop tasks observe the slot and count consistently.
        self._active_scans += 1
        try:
            duration_ms = int((perf_counter() - started_at) * 1_000)
            event = (
                "scan_queue_saturated" if was_saturated or duration_ms > 0 else "scan_slot_acquired"
            )
            log_event("INFO", event, duration_ms=duration_ms)
            yield
        finally:
            self._active_scans -= 1
            self._semaphore.release()
