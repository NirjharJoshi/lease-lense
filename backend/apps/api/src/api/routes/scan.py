"""HTTP-first scan admission and stateless SSE streaming."""

from __future__ import annotations

import asyncio
import gc
from collections.abc import AsyncIterator
from contextlib import suppress
from time import perf_counter
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from scanner_core.pipeline import ScanPipeline
from scanner_core.schemas import ScanReport
from sse_starlette.event import ServerSentEvent
from sse_starlette.sse import EventSourceResponse

from api.concurrency import QueueTimeoutError, ScanConcurrencyBulkhead
from api.dependencies import get_scan_concurrency_bulkhead, get_scan_pipeline
from api.observability.logger import log_event
from api.routes.scan_admission import ValidatedScanRequest, parse_and_validate_scan_request
from api.streaming.sse_bridge import (
    OffloadedScanRunner,
    SseFrame,
    encode_sse_payload,
    map_domain_error,
    queued_event_frame,
)

router = APIRouter()
_KEEPALIVE_SECONDS = 15
_LOG_STAGES = frozenset(
    {
        "queued",
        "validating",
        "extracting",
        "triaging_pages",
        "analyzing_clauses",
        "verifying_quotes",
    }
)
_STREAM_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
}


def _keepalive_event() -> ServerSentEvent:
    """Return the fixed SSE comment used to keep mobile/proxy streams alive."""
    return ServerSentEvent(comment="keepalive")


@router.post("/api/scan", response_class=EventSourceResponse)
async def post_scan(
    request: Request,
    bulkhead: Annotated[ScanConcurrencyBulkhead, Depends(get_scan_concurrency_bulkhead)],
    pipeline: Annotated[ScanPipeline, Depends(get_scan_pipeline)],
) -> EventSourceResponse:
    """Run synchronous admission before returning a 200 SSE stream."""
    validated_request = await parse_and_validate_scan_request(request)
    runner = OffloadedScanRunner(pipeline)
    wait_timeout_seconds = request.app.state.settings.queue_timeout_seconds
    return EventSourceResponse(
        _stream_scan(
            request,
            validated_request,
            bulkhead,
            runner,
            wait_timeout_seconds,
        ),
        headers=_STREAM_HEADERS,
        ping=_KEEPALIVE_SECONDS,
        ping_message_factory=_keepalive_event,
    )


async def _stream_scan(
    request: Request,
    validated_request: ValidatedScanRequest,
    bulkhead: ScanConcurrencyBulkhead,
    runner: OffloadedScanRunner,
    wait_timeout_seconds: int,
) -> AsyncIterator[dict[str, str]]:
    """Acquire capacity, stream runner frames, and reclaim all request state."""
    started_at = perf_counter()
    frame_queue: asyncio.Queue[SseFrame] = asyncio.Queue(maxsize=8)
    scan_task: asyncio.Task[ScanReport | None] | None = None
    report: ScanReport | None = None
    current_frame: SseFrame | None = None
    disconnected = False
    current_stage = "validating"

    async def enqueue_frame(frame: SseFrame) -> None:
        # The runner calls this for each stage boundary, including its initial
        # validating event, so disconnects cancel work before another stage starts.
        if await request.is_disconnected():
            raise asyncio.CancelledError
        await frame_queue.put(frame)

    try:
        if await request.is_disconnected():
            disconnected = True
            return

        if bulkhead.is_saturated():
            current_frame = queued_event_frame(wait_timeout_seconds)
            current_stage = current_frame.event
            yield current_frame.as_eventsource_dict()
            current_frame = None

        try:
            async with bulkhead.acquire(timeout_seconds=wait_timeout_seconds):
                if await request.is_disconnected():
                    disconnected = True
                    return

                scan_task = asyncio.create_task(runner.run(validated_request, enqueue_frame))
                while True:
                    if await request.is_disconnected():
                        disconnected = True
                        scan_task.cancel()
                        break
                    if scan_task.done() and frame_queue.empty():
                        break

                    try:
                        current_frame = await asyncio.wait_for(frame_queue.get(), timeout=0.1)
                    except TimeoutError:
                        continue

                    if current_frame.event in _LOG_STAGES:
                        current_stage = current_frame.event
                    yield current_frame.as_eventsource_dict()
                    current_frame = None

                try:
                    report = await asyncio.shield(scan_task)
                except asyncio.CancelledError:
                    current_task = asyncio.current_task()
                    if current_task is not None and current_task.cancelling():
                        raise
                    disconnected = True
                except Exception as error:
                    # Keep unexpected runner failures inside the same sanitized SSE contract.
                    error_event = map_domain_error(error)
                    log_event(
                        "ERROR" if error_event.error_code.value == "INTERNAL_ERROR" else "WARNING",
                        "scan_stream_failed",
                        error_code=error_event.error_code.value,
                        error_class=type(error).__name__,
                        stage=current_stage,
                    )
                    current_frame = encode_sse_payload(error_event)
                    yield current_frame.as_eventsource_dict()
                    current_frame = None
        except QueueTimeoutError as error:
            current_frame = encode_sse_payload(map_domain_error(error))
            yield current_frame.as_eventsource_dict()
            current_frame = None
    except asyncio.CancelledError:
        disconnected = True
        raise
    except Exception as error:
        error_event = map_domain_error(error)
        log_event(
            "ERROR" if error_event.error_code.value == "INTERNAL_ERROR" else "WARNING",
            "scan_stream_failed",
            error_code=error_event.error_code.value,
            error_class=type(error).__name__,
            stage=current_stage,
        )
        try:
            current_frame = encode_sse_payload(error_event)
            yield current_frame.as_eventsource_dict()
        except asyncio.CancelledError:
            disconnected = True
            raise
        except Exception:
            # The structured failure is already logged; the client may be gone.
            pass
        finally:
            current_frame = None
    finally:
        if scan_task is not None:
            if not scan_task.done():
                scan_task.cancel()
            await asyncio.gather(scan_task, return_exceptions=True)

        while not frame_queue.empty():
            with suppress(asyncio.QueueEmpty):
                frame_queue.get_nowait()

        current_frame = None
        event = (
            "scan_disconnected"
            if disconnected
            else "scan_completed"
            if report is not None
            else "scan_failed"
        )
        fields: dict[str, str | int] = {
            "duration_ms": int((perf_counter() - started_at) * 1_000),
            "input_mode": validated_request.upload_mode,
            "page_count": validated_request.page_count,
        }
        if report is not None:
            fields.update(
                {
                    "scan_id": str(report.scan_id),
                    "skipped_pages": report.page_summary.skipped_pages_count,
                    "findings_count": len(report.findings),
                }
            )

        validated_request.clear_buffers()
        report = None
        scan_task = None
        del runner  # Release the pipeline reference held for this request.
        log_level = "INFO" if event == "scan_completed" else "WARNING"
        gc.collect()
        log_event(log_level, event, **fields)
