import asyncio
from unittest.mock import patch

import pytest
from api.concurrency import QueueTimeoutError, ScanConcurrencyBulkhead
from api.config import ApiSettings


def test_bulkhead_uses_api_settings_and_tracks_active_scans() -> None:
    async def scenario() -> None:
        settings = ApiSettings(max_concurrent_scans=2, queue_timeout_seconds=20)
        bulkhead = ScanConcurrencyBulkhead(settings)

        assert bulkhead.snapshot() == {
            "max_concurrent_scans": 2,
            "active_scans": 0,
        }
        assert not bulkhead.is_saturated()

        async with bulkhead.acquire():
            assert bulkhead.snapshot()["active_scans"] == 1
            assert not bulkhead.is_saturated()

        assert bulkhead.snapshot()["active_scans"] == 0

    asyncio.run(scenario())


def test_bulkhead_admits_waiter_when_a_slot_opens() -> None:
    async def scenario() -> None:
        bulkhead = ScanConcurrencyBulkhead(
            ApiSettings(max_concurrent_scans=1, queue_timeout_seconds=1)
        )
        holder_started = asyncio.Event()
        release_holder = asyncio.Event()
        waiter_admitted = asyncio.Event()

        async def hold_slot() -> None:
            async with bulkhead.acquire():
                holder_started.set()
                await release_holder.wait()

        async def wait_for_slot() -> None:
            async with bulkhead.acquire():
                assert bulkhead.snapshot()["active_scans"] == 1
                waiter_admitted.set()

        with patch("api.concurrency.log_event") as log_event:
            holder = asyncio.create_task(hold_slot())
            await holder_started.wait()
            assert bulkhead.is_saturated()

            waiter = asyncio.create_task(wait_for_slot())
            # Let the waiter reach the bounded semaphore wait before releasing the holder.
            await asyncio.sleep(0)
            release_holder.set()
            await asyncio.gather(holder, waiter)

            assert waiter_admitted.is_set()
            assert bulkhead.snapshot()["active_scans"] == 0
            assert any(
                call.args[:2] == ("INFO", "scan_queue_saturated")
                for call in log_event.call_args_list
            )
            assert all(set(call.kwargs) <= {"duration_ms"} for call in log_event.call_args_list)

    asyncio.run(scenario())


def test_bulkhead_raises_queue_timeout_without_consuming_a_slot() -> None:
    async def scenario() -> None:
        bulkhead = ScanConcurrencyBulkhead(
            ApiSettings(max_concurrent_scans=1, queue_timeout_seconds=20)
        )
        holder_started = asyncio.Event()
        release_holder = asyncio.Event()

        async def hold_slot() -> None:
            async with bulkhead.acquire():
                holder_started.set()
                await release_holder.wait()

        with patch("api.concurrency.log_event") as log_event:
            holder = asyncio.create_task(hold_slot())
            await holder_started.wait()

            with pytest.raises(QueueTimeoutError):
                async with bulkhead.acquire(timeout_seconds=0.01):
                    pytest.fail("a saturated bulkhead must not admit a scan")

            assert bulkhead.snapshot()["active_scans"] == 1
            timeout_calls = [
                call
                for call in log_event.call_args_list
                if call.args[:2] == ("WARNING", "scan_queue_timeout")
            ]
            assert len(timeout_calls) == 1
            timeout_fields = timeout_calls[0].kwargs
            assert set(timeout_fields) == {
                "duration_ms",
                "stage",
                "error_code",
                "error_class",
            }
            assert isinstance(timeout_fields["duration_ms"], int)
            assert timeout_fields["duration_ms"] >= 0
            assert timeout_fields["stage"] == "queued"
            assert timeout_fields["error_code"] == "QUEUE_TIMEOUT"
            assert timeout_fields["error_class"] == "QueueTimeoutError"

            release_holder.set()
            await holder

        assert bulkhead.snapshot()["active_scans"] == 0

    asyncio.run(scenario())


def test_bulkhead_releases_slot_after_body_exception() -> None:
    async def scenario() -> None:
        bulkhead = ScanConcurrencyBulkhead(
            ApiSettings(max_concurrent_scans=1, queue_timeout_seconds=1)
        )

        with pytest.raises(RuntimeError, match="scan failed"):
            async with bulkhead.acquire():
                assert bulkhead.snapshot()["active_scans"] == 1
                raise RuntimeError("scan failed")

        assert bulkhead.snapshot()["active_scans"] == 0
        async with bulkhead.acquire():
            assert bulkhead.snapshot()["active_scans"] == 1

    asyncio.run(scenario())


def test_bulkhead_releases_slot_after_task_cancellation() -> None:
    async def scenario() -> None:
        bulkhead = ScanConcurrencyBulkhead(
            ApiSettings(max_concurrent_scans=1, queue_timeout_seconds=1)
        )
        scan_started = asyncio.Event()

        async def hold_slot() -> None:
            async with bulkhead.acquire():
                scan_started.set()
                await asyncio.Event().wait()

        task = asyncio.create_task(hold_slot())
        await scan_started.wait()
        assert bulkhead.snapshot()["active_scans"] == 1

        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

        assert bulkhead.snapshot()["active_scans"] == 0
        assert not bulkhead.is_saturated()
        async with bulkhead.acquire():
            assert bulkhead.snapshot()["active_scans"] == 1

    asyncio.run(scenario())
