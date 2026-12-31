from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any
from unittest.mock import patch
from uuid import uuid4

import pytest
from api.concurrency import ScanConcurrencyBulkhead
from api.config import ApiSettings
from api.errors import ApiHttpError, HttpErrorCode
from api.observability.logger import ALLOWED_LOG_KEYS
from api.routes import scan as scan_route
from api.routes.scan_admission import ValidatedScanRequest
from fastapi import FastAPI, Request
from scanner_core.schemas import PageSummary, ScanReport
from scanner_core.sse_events import (
    SseAnalyzingClausesEvent,
    SseDoneEvent,
    SseErrorCode,
    SseEventPayload,
    SseExtractingEvent,
    SseTriagingPagesEvent,
    SseVerifyingQuotesEvent,
)
from sse_starlette.sse import EventSourceResponse


class _TestRequest(Request):
    def __init__(
        self,
        scope: dict[str, Any],
        receive: Callable[..., Awaitable[dict[str, Any]]],
        *,
        disconnect_after: int | None = None,
    ) -> None:
        super().__init__(scope, receive)
        self._disconnect_after = disconnect_after
        self.disconnect_checks = 0

    async def is_disconnected(self) -> bool:
        self.disconnect_checks += 1
        return (
            self._disconnect_after is not None and self.disconnect_checks >= self._disconnect_after
        )


def _request(*, queue_timeout_seconds: int = 20, disconnect_after: int | None = None) -> Request:
    app = FastAPI()
    app.state.settings = ApiSettings(queue_timeout_seconds=queue_timeout_seconds)
    scope: dict[str, Any] = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/scan",
        "raw_path": b"/api/scan",
        "query_string": b"",
        "headers": [],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
        "root_path": "",
        "app": app,
    }

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b"", "more_body": False}

    return _TestRequest(scope, receive, disconnect_after=disconnect_after)


def _validated_request() -> ValidatedScanRequest:
    return ValidatedScanRequest(
        upload_mode="images",
        rulebook_id="in_residential_11m_v1",
        file=None,
        files=[b"synthetic private image payload"],
        page_overrides={},
        page_count=1,
    )


def _report() -> ScanReport:
    return ScanReport(
        scan_id=uuid4(),
        scanned_at=datetime.now(UTC),
        overall_confidence="high",
        page_summary=PageSummary(
            total_uploaded=1,
            analyzed_lease_pages=1,
            digital_text_pages=1,
            vision_image_pages=0,
            client_redacted_pages=0,
            skipped_pages_count=0,
        ),
        findings=[],
        pii_redactions_applied=0,
    )


class _SuccessfulPipeline:
    def __init__(self, *, block: bool = False) -> None:
        self.block = block
        self.started = asyncio.Event()
        self.cancelled = asyncio.Event()

    async def scan_images(
        self,
        images: list[bytes],
        *,
        rulebook_id: str,
        progress_callback: Callable[[SseEventPayload], Awaitable[None]] | None = None,
    ) -> ScanReport:
        assert images == [b"synthetic private image payload"]
        assert rulebook_id == "in_residential_11m_v1"
        self.started.set()
        if self.block:
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                self.cancelled.set()
                raise

        report = _report()
        assert progress_callback is not None
        for payload in (
            SseExtractingEvent(
                stage="extracting",
                message="Document pages extracted.",
                pages_processed=1,
                text_pages=1,
                vision_pages=0,
            ),
            SseTriagingPagesEvent(
                stage="triaging_pages",
                message="Page triage completed.",
                valid_pages=1,
                skipped_pages=0,
                page_decisions=[
                    {"page_number": 1, "outcome": "kept", "reason": None},
                ],
            ),
            SseAnalyzingClausesEvent(
                stage="analyzing_clauses",
                message="Analyzing clauses.",
            ),
            SseVerifyingQuotesEvent(
                stage="verifying_quotes",
                message="Verifying quotes.",
            ),
            SseDoneEvent.model_validate(report.model_dump(mode="python")),
        ):
            await progress_callback(payload)
        return report

    async def scan_pdf(
        self,
        pdf_bytes: bytes,
        *,
        page_overrides: dict[int, bytes],
        rulebook_id: str,
        progress_callback: Callable[[SseEventPayload], Awaitable[None]] | None = None,
    ) -> ScanReport:
        raise AssertionError("the image route was expected")


def _install_parser(
    monkeypatch: pytest.MonkeyPatch,
    validated: ValidatedScanRequest,
) -> list[Request]:
    parsed_requests: list[Request] = []

    async def parse(request: Request) -> ValidatedScanRequest:
        parsed_requests.append(request)
        return validated

    monkeypatch.setattr(scan_route, "parse_and_validate_scan_request", parse)
    return parsed_requests


async def _collect(response: EventSourceResponse) -> list[dict[str, str]]:
    frames: list[dict[str, str]] = []
    async for item in response.body_iterator:
        assert isinstance(item, dict)
        frames.append(item)
    return frames


def test_scan_parses_before_opening_sse_and_emits_typed_events_and_keepalive(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        request = _request()
        validated = _validated_request()
        parsed_requests = _install_parser(monkeypatch, validated)
        pipeline = _SuccessfulPipeline()
        bulkhead = ScanConcurrencyBulkhead(ApiSettings(max_concurrent_scans=1))

        response = await scan_route.post_scan(
            request,
            bulkhead,
            pipeline,  # type: ignore[arg-type]
        )

        assert parsed_requests == [request]
        assert isinstance(response, EventSourceResponse)
        assert response.status_code == 200
        assert response.media_type == "text/event-stream"
        assert response.headers["cache-control"] == "no-cache, no-transform"
        assert response.headers["x-accel-buffering"] == "no"
        assert response._ping_interval == 15
        assert response.ping_message_factory is not None
        assert response.ping_message_factory().comment == "keepalive"

        with patch("api.routes.scan.log_event") as log_event:
            frames = await _collect(response)

        assert [frame["event"] for frame in frames] == [
            "validating",
            "extracting",
            "triaging_pages",
            "analyzing_clauses",
            "verifying_quotes",
            "done",
        ]
        assert all(isinstance(json.loads(frame["data"]), dict) for frame in frames)
        assert bulkhead.snapshot()["active_scans"] == 0
        assert validated.file is None
        assert validated.files == []
        assert validated.page_overrides == {}
        assert log_event.call_args is not None
        assert log_event.call_args.args[:2] == ("INFO", "scan_completed")
        assert set(log_event.call_args.kwargs) <= ALLOWED_LOG_KEYS
        assert "synthetic private image payload" not in repr(log_event.call_args)

    asyncio.run(scenario())


def test_admission_error_is_raised_before_an_sse_response_is_created(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        request = _request()
        expected = ApiHttpError(HttpErrorCode.INVALID_REQUEST, "The scan request is invalid.")

        async def reject(_request: Request) -> ValidatedScanRequest:
            raise expected

        monkeypatch.setattr(scan_route, "parse_and_validate_scan_request", reject)
        with pytest.raises(ApiHttpError) as caught:
            await scan_route.post_scan(
                request,
                ScanConcurrencyBulkhead(),
                _SuccessfulPipeline(),  # type: ignore[arg-type]
            )

        assert caught.value is expected

    asyncio.run(scenario())


def test_saturated_bulkhead_emits_queued_then_terminal_timeout() -> None:
    async def scenario() -> None:
        request = _request(queue_timeout_seconds=1)
        validated = _validated_request()
        bulkhead = ScanConcurrencyBulkhead(
            ApiSettings(max_concurrent_scans=1, queue_timeout_seconds=1)
        )
        holder_started = asyncio.Event()
        release_holder = asyncio.Event()

        async def hold_slot() -> None:
            async with bulkhead.acquire():
                holder_started.set()
                await release_holder.wait()

        holder = asyncio.create_task(hold_slot())
        await holder_started.wait()

        async def parse(_request: Request) -> ValidatedScanRequest:
            return validated

        with patch.object(scan_route, "parse_and_validate_scan_request", parse):
            response = await scan_route.post_scan(
                request,
                bulkhead,
                _SuccessfulPipeline(),  # type: ignore[arg-type]
            )
            frames = await _collect(response)

        assert [frame["event"] for frame in frames] == ["queued", "error"]
        queued = json.loads(frames[0]["data"])
        terminal = json.loads(frames[-1]["data"])
        assert queued["wait_timeout_seconds"] == 1
        assert terminal["error_code"] == SseErrorCode.QUEUE_TIMEOUT.value
        assert terminal["retryable"] is True
        assert bulkhead.snapshot()["active_scans"] == 1
        assert validated.files == []

        release_holder.set()
        await holder
        assert bulkhead.snapshot()["active_scans"] == 0

    asyncio.run(scenario())


def test_client_disconnect_cancels_runner_and_cleans_buffers() -> None:
    async def scenario() -> None:
        request = _request(disconnect_after=5)
        validated = _validated_request()
        pipeline = _SuccessfulPipeline(block=True)
        bulkhead = ScanConcurrencyBulkhead(ApiSettings(max_concurrent_scans=1))

        async def parse(_request: Request) -> ValidatedScanRequest:
            return validated

        with patch.object(scan_route, "parse_and_validate_scan_request", parse):
            response = await scan_route.post_scan(
                request,
                bulkhead,
                pipeline,  # type: ignore[arg-type]
            )
            frames = await _collect(response)

        assert [frame["event"] for frame in frames] == ["validating"]
        assert pipeline.started.is_set()
        assert pipeline.cancelled.is_set()
        assert bulkhead.snapshot()["active_scans"] == 0
        assert validated.files == []
        assert validated.file is None

    asyncio.run(scenario())
