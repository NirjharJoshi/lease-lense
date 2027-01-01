"""End-to-end API tests over an in-process ASGI transport."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from io import BytesIO
from typing import Any

import httpx
import pypdfium2 as pdfium
import pytest
from api.adapters.memory_rate_limiter import InMemoryEmergencyRateLimiter
from api.adapters.upstash_rate_limiter import UpstashRateLimiter
from api.concurrency import ScanConcurrencyBulkhead
from api.config import ApiSettings
from api.errors import ApiHttpError, HttpErrorCode
from api.main import create_app
from api.observability.logger import ALLOWED_LOG_KEYS
from fastapi import FastAPI
from PIL import Image
from scanner_core.pipeline import ScanPipeline
from scanner_core.schemas import ScanReport
from scanner_core.sse_events import SseEventPayload

_CANARY = "SYNTHETIC_TENANT_CANARY_7d0b"


class _TestTurnstileVerifier:
    def __init__(self) -> None:
        self.reject = False

    async def verify(self, token: str | None) -> None:
        if self.reject or token != "synthetic-token":
            raise ApiHttpError(HttpErrorCode.TURNSTILE_FAILED, "Bot verification failed.")


class _FailingRedis:
    async def eval(
        self,
        _script: str,
        *,
        keys: list[str] | None = None,
        args: list[str] | None = None,
    ) -> Any:
        _ = keys, args
        raise OSError("synthetic offline Redis")

    async def close(self) -> None:
        return None


@asynccontextmanager
async def _running_client(
    settings: ApiSettings | None = None,
) -> AsyncIterator[tuple[httpx.AsyncClient, FastAPI]]:
    app = create_app(
        settings
        or ApiSettings(
            _env_file=None,
            llm_mode="mock",
            rate_limit_backend="memory",
            max_concurrent_scans=2,
            queue_timeout_seconds=20,
        )
    )
    async with app.router.lifespan_context(app):
        app.state.turnstile_verifier = _TestTurnstileVerifier()
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
        ) as client:
            yield client, app


def _make_pdf(page_count: int = 1) -> bytes:
    document = pdfium.PdfDocument.new()
    try:
        for _ in range(page_count):
            page = document.new_page(100, 100)
            page.close()
        output = BytesIO()
        document.save(output)
        return output.getvalue()
    finally:
        document.close()


def _make_image(image_format: str = "JPEG") -> bytes:
    output = BytesIO()
    with Image.new("RGB", (32, 32), color=(32, 64, 96)) as image:
        image.save(output, format=image_format)
    return output.getvalue()


def _file_part(
    field: str,
    filename: str,
    content: bytes,
    content_type: str,
) -> tuple[str, tuple[str, bytes, str]]:
    return field, (filename, content, content_type)


def _form_parts(
    mode: str,
    uploads: list[tuple[str, tuple[str, bytes, str]]],
    *,
    token: str = "synthetic-token",
) -> list[tuple[str, Any]]:
    return [
        ("upload_mode", (None, mode)),
        ("turnstile_token", (None, token)),
        *uploads,
    ]


async def _post_photo(
    client: httpx.AsyncClient,
    *,
    count: int = 1,
    image: bytes | None = None,
    token: str = "synthetic-token",
) -> httpx.Response:
    photo = image if image is not None else _make_image()
    uploads = [
        _file_part("files", f"synthetic-page-{index + 1}.jpg", photo, "image/jpeg")
        for index in range(count)
    ]
    return await client.post("/api/scan", files=_form_parts("images", uploads, token=token))


def _events(response: httpx.Response) -> list[tuple[str, dict[str, Any]]]:
    parsed: list[tuple[str, dict[str, Any]]] = []
    event_name: str | None = None
    data_lines: list[str] = []

    def finish_event() -> None:
        nonlocal event_name, data_lines
        if event_name is not None:
            parsed.append((event_name, json.loads("\n".join(data_lines))))
        event_name = None
        data_lines = []

    for line in response.text.splitlines():
        if not line:
            finish_event()
        elif line.startswith("event: "):
            event_name = line.removeprefix("event: ")
        elif line.startswith("data: "):
            data_lines.append(line.removeprefix("data: "))
    finish_event()
    return parsed


def _assert_sse_headers(response: httpx.Response) -> None:
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-cache, no-transform"
    assert response.headers["x-accel-buffering"] == "no"


def _assert_pre_stream_error(
    response: httpx.Response,
    *,
    status_code: int,
    error_code: str,
) -> None:
    assert response.status_code == status_code
    assert response.json()["error_code"] == error_code
    assert not response.headers.get("content-type", "").startswith("text/event-stream")


def _assert_completed_report(response: httpx.Response) -> list[tuple[str, dict[str, Any]]]:
    _assert_sse_headers(response)
    events = _events(response)
    assert [name for name, _payload in events] == [
        "validating",
        "extracting",
        "triaging_pages",
        "analyzing_clauses",
        "verifying_quotes",
        "done",
    ]
    report = ScanReport.model_validate(events[-1][1])
    assert report.schema_version == "1.0.0"
    return events


def test_pdf_override_and_photo_uploads_stream_valid_reports() -> None:
    async def scenario() -> None:
        async with _running_client() as (client, _app):
            pdf_response = await client.post(
                "/api/scan",
                files=_form_parts(
                    "pdf",
                    [
                        _file_part("file", "synthetic-lease.pdf", _make_pdf(), "application/pdf"),
                        _file_part(
                            "override_page_1",
                            "synthetic-redacted.jpg",
                            _make_image(),
                            "image/jpeg",
                        ),
                    ],
                ),
            )
            photo_response = await _post_photo(client)

        _assert_completed_report(pdf_response)
        _assert_completed_report(photo_response)

    asyncio.run(scenario())


def test_pre_stream_errors_and_upstash_outage_fallback() -> None:
    async def scenario() -> None:
        settings = ApiSettings(
            _env_file=None,
            llm_mode="mock",
            rate_limit_backend="memory",
            rate_limit_daily_max=1,
        )
        async with _running_client(settings) as (client, app):
            invalid_mode = await client.post(
                "/api/scan",
                files=_form_parts(
                    "not-a-mode",
                    [_file_part("files", "page.jpg", _make_image(), "image/jpeg")],
                ),
            )
            _assert_pre_stream_error(
                invalid_mode,
                status_code=400,
                error_code="INVALID_REQUEST",
            )

            verifier = app.state.turnstile_verifier
            verifier.reject = True
            turnstile_failed = await _post_photo(client)
            _assert_pre_stream_error(
                turnstile_failed,
                status_code=403,
                error_code="TURNSTILE_FAILED",
            )
            verifier.reject = False

            unsupported = await client.post(
                "/api/scan",
                files=_form_parts(
                    "images",
                    [_file_part("files", "spoofed.jpg", b"not an image", "image/jpeg")],
                ),
            )
            _assert_pre_stream_error(
                unsupported,
                status_code=415,
                error_code="UNSUPPORTED_MEDIA_TYPE",
            )

            too_many_pages = await _post_photo(client, count=16)
            _assert_pre_stream_error(
                too_many_pages,
                status_code=422,
                error_code="PAGE_LIMIT_EXCEEDED",
            )

            first_scan = await _post_photo(client)
            _assert_completed_report(first_scan)
            rate_limited = await _post_photo(client)
            _assert_pre_stream_error(
                rate_limited,
                status_code=429,
                error_code="RATE_LIMIT_EXCEEDED",
            )
            assert rate_limited.headers["retry-after"] == "86400"
            assert rate_limited.json()["retry_after_seconds"] == 86_400

            app.state.rate_limiter = UpstashRateLimiter(
                _FailingRedis(),
                InMemoryEmergencyRateLimiter(hourly_limit=1),
                daily_limit=10,
            )
            fallback_allowed = await _post_photo(client)
            _assert_completed_report(fallback_allowed)
            fallback_denied = await _post_photo(client)
            _assert_pre_stream_error(
                fallback_denied,
                status_code=429,
                error_code="RATE_LIMIT_EXCEEDED",
            )
            assert fallback_denied.headers["retry-after"] == "3600"

    asyncio.run(scenario())


def test_oversized_request_is_rejected_before_opening_sse() -> None:
    async def scenario() -> None:
        settings = ApiSettings(
            _env_file=None,
            llm_mode="mock",
            rate_limit_backend="memory",
            max_upload_bytes=128,
        )
        async with _running_client(settings) as (client, _app):
            response = await _post_photo(client)

        _assert_pre_stream_error(
            response,
            status_code=413,
            error_code="PAYLOAD_TOO_LARGE",
        )

    asyncio.run(scenario())


class _GatedPipeline:
    """Hold selected mock scans so API queue and cancellation behavior is deterministic."""

    def __init__(self, delegate: ScanPipeline, *, block_first: int) -> None:
        self._delegate = delegate
        self._block_first = block_first
        self._started_count = 0
        self._condition = asyncio.Condition()
        self.release = asyncio.Event()
        self.cancelled = asyncio.Event()

    async def wait_for_started(self, count: int) -> None:
        async with asyncio.timeout(5):
            async with self._condition:
                await self._condition.wait_for(lambda: self._started_count >= count)

    async def _gate(self) -> None:
        async with self._condition:
            self._started_count += 1
            ordinal = self._started_count
            self._condition.notify_all()

        if ordinal <= self._block_first:
            try:
                await self.release.wait()
            except asyncio.CancelledError:
                self.cancelled.set()
                raise

    async def scan_images(
        self,
        images: list[bytes],
        *,
        rulebook_id: str,
        progress_callback: Callable[[SseEventPayload], Awaitable[None]] | None = None,
    ) -> ScanReport:
        await self._gate()
        return await self._delegate.scan_images(
            images,
            rulebook_id=rulebook_id,
            progress_callback=progress_callback,
        )

    async def scan_pdf(
        self,
        pdf_bytes: bytes,
        *,
        page_overrides: dict[int, bytes],
        rulebook_id: str,
        progress_callback: Callable[[SseEventPayload], Awaitable[None]] | None = None,
    ) -> ScanReport:
        await self._gate()
        return await self._delegate.scan_pdf(
            pdf_bytes,
            page_overrides=page_overrides,
            rulebook_id=rulebook_id,
            progress_callback=progress_callback,
        )


class _ObservedBulkhead(ScanConcurrencyBulkhead):
    """Expose deterministic observation of callers entering the real bulkhead."""

    def __init__(self, settings: ApiSettings) -> None:
        super().__init__(settings)
        self._attempt_count = 0
        self._attempt_condition = asyncio.Condition()

    async def wait_for_attempts(self, count: int) -> None:
        async with asyncio.timeout(5):
            async with self._attempt_condition:
                await self._attempt_condition.wait_for(lambda: self._attempt_count >= count)

    @asynccontextmanager
    async def acquire(self, timeout_seconds: float | None = None) -> AsyncIterator[None]:
        async with self._attempt_condition:
            self._attempt_count += 1
            self._attempt_condition.notify_all()

        async with super().acquire(timeout_seconds=timeout_seconds):
            yield


class _SensitiveFailurePipeline:
    async def scan_images(
        self,
        _images: list[bytes],
        *,
        rulebook_id: str,
        progress_callback: Callable[[SseEventPayload], Awaitable[None]] | None = None,
    ) -> ScanReport:
        _ = rulebook_id, progress_callback
        raise RuntimeError(f"{_CANARY}: synthetic lease clause")

    async def scan_pdf(
        self,
        _pdf_bytes: bytes,
        *,
        page_overrides: dict[int, bytes],
        rulebook_id: str,
        progress_callback: Callable[[SseEventPayload], Awaitable[None]] | None = None,
    ) -> ScanReport:
        _ = page_overrides, rulebook_id, progress_callback
        raise RuntimeError(f"{_CANARY}: synthetic lease clause")


def test_bulkhead_queue_timeout_and_health_snapshot(
    capsys: pytest.CaptureFixture[str],
) -> None:
    async def scenario() -> None:
        settings = ApiSettings(
            _env_file=None,
            llm_mode="mock",
            rate_limit_backend="memory",
            max_concurrent_scans=2,
            queue_timeout_seconds=3,
        )
        async with _running_client(settings) as (client, app):
            pipeline = _GatedPipeline(app.state.scan_pipeline, block_first=2)
            app.state.scan_pipeline = pipeline
            bulkhead = _ObservedBulkhead(settings)
            app.state.scan_concurrency_bulkhead = bulkhead

            active_one = asyncio.create_task(_post_photo(client))
            active_two = asyncio.create_task(_post_photo(client))
            await pipeline.wait_for_started(2)

            health = await client.get("/api/health")
            assert health.status_code == 200
            assert health.json()["concurrency"]["active_scans"] == 2

            queued = asyncio.create_task(_post_photo(client))
            await bulkhead.wait_for_attempts(3)
            # Give the third request enough time to finish after the fourth times out.
            app.state.settings.queue_timeout_seconds = 1
            timed_out = asyncio.create_task(_post_photo(client))
            timeout_response = await asyncio.wait_for(timed_out, timeout=4)
            timeout_events = _events(timeout_response)
            assert [name for name, _payload in timeout_events] == ["queued", "error"]
            assert timeout_events[-1][1]["error_code"] == "QUEUE_TIMEOUT"
            assert timeout_events[-1][1]["retryable"] is True
            assert pipeline._started_count == 2

            pipeline.release.set()
            responses = await asyncio.wait_for(
                asyncio.gather(active_one, active_two, queued),
                timeout=5,
            )
            for response in responses[:2]:
                _assert_completed_report(response)
            queued_events = _events(responses[2])
            assert [name for name, _payload in queued_events] == [
                "queued",
                "validating",
                "extracting",
                "triaging_pages",
                "analyzing_clauses",
                "verifying_quotes",
                "done",
            ]
            assert ScanReport.model_validate(queued_events[-1][1]).schema_version == "1.0.0"

            final_health = await client.get("/api/health")
            assert final_health.json()["concurrency"]["active_scans"] == 0

    asyncio.run(scenario())

    records = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert any(
        record.get("event") == "scan_queue_timeout"
        and record.get("error_code") == "QUEUE_TIMEOUT"
        and record.get("error_class") == "QueueTimeoutError"
        and record.get("stage") == "queued"
        for record in records
    )


def test_disconnect_cancels_pipeline_releases_slot_and_keeps_quota_consumed() -> None:
    async def scenario() -> None:
        settings = ApiSettings(
            _env_file=None,
            llm_mode="mock",
            rate_limit_backend="memory",
            rate_limit_daily_max=1,
            max_concurrent_scans=1,
        )
        async with _running_client(settings) as (client, app):
            pipeline = _GatedPipeline(app.state.scan_pipeline, block_first=1)
            app.state.scan_pipeline = pipeline

            in_flight = asyncio.create_task(_post_photo(client))
            await pipeline.wait_for_started(1)
            in_flight.cancel()
            with pytest.raises(asyncio.CancelledError):
                await in_flight
            await asyncio.wait_for(pipeline.cancelled.wait(), timeout=2)

            health = await client.get("/api/health")
            assert health.status_code == 200
            assert health.json()["concurrency"]["active_scans"] == 0

            retry = await _post_photo(client)
            _assert_pre_stream_error(
                retry,
                status_code=429,
                error_code="RATE_LIMIT_EXCEEDED",
            )
            assert retry.headers["retry-after"] == "86400"

    asyncio.run(scenario())


def test_unexpected_stream_setup_error_is_sanitized_and_logged(
    capsys: pytest.CaptureFixture[str],
) -> None:
    class BrokenBulkhead:
        def is_saturated(self) -> bool:
            raise RuntimeError(f"{_CANARY}: synthetic server failure")

    async def scenario() -> httpx.Response:
        async with _running_client() as (client, app):
            app.state.scan_concurrency_bulkhead = BrokenBulkhead()
            return await _post_photo(client)

    response = asyncio.run(scenario())
    events = _events(response)
    assert [name for name, _payload in events] == ["error"]
    assert events[0][1]["error_code"] == "INTERNAL_ERROR"
    assert _CANARY not in response.text

    captured = capsys.readouterr()
    assert _CANARY not in captured.out
    assert _CANARY not in captured.err
    assert "Traceback" not in captured.out
    records = [json.loads(line) for line in captured.out.splitlines()]
    assert any(
        record.get("event") == "scan_stream_failed"
        and record.get("error_code") == "INTERNAL_ERROR"
        and record.get("error_class") == "RuntimeError"
        and record.get("stage") == "validating"
        for record in records
    )


def test_sse_and_json_logs_hide_pipeline_exception_details(
    capsys: pytest.CaptureFixture[str],
) -> None:
    async def scenario() -> httpx.Response:
        async with _running_client() as (client, app):
            app.state.scan_pipeline = _SensitiveFailurePipeline()
            return await _post_photo(client)

    response = asyncio.run(scenario())
    _assert_sse_headers(response)
    events = _events(response)
    assert [name for name, _payload in events] == ["validating", "error"]
    assert events[-1][1]["error_code"] == "INTERNAL_ERROR"
    assert _CANARY not in response.text
    assert "RuntimeError" not in response.text

    captured = capsys.readouterr()
    assert _CANARY not in captured.out
    assert _CANARY not in captured.err
    assert "RuntimeError" not in captured.err
    assert "Traceback" not in captured.out
    records = [json.loads(line) for line in captured.out.splitlines()]
    assert all(set(record) <= ALLOWED_LOG_KEYS for record in records)
    assert any(
        record.get("event") == "scan_pipeline_failed"
        and record.get("error_code") == "INTERNAL_ERROR"
        and record.get("error_class") == "RuntimeError"
        and record.get("stage") == "validating"
        for record in records
    )
