"""Bridge transport-neutral pipeline events to safe SSE frames."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal, cast

from api.concurrency import QueueTimeoutError
from api.observability.logger import log_event
from api.routes.scan_admission import ValidatedScanRequest
from pydantic import BaseModel
from scanner_core.adapters.openrouter_llm import LlmSchemaValidationError, LlmUpstreamError
from scanner_core.extraction.validators import CorruptDocumentError, EncryptedPdfError
from scanner_core.pipeline import ScanPipeline
from scanner_core.schemas import ScanReport, SkippedPage, SkipReason
from scanner_core.sse_events import (
    SSE_EVENT_PAYLOAD_ADAPTER,
    SseDoneEvent,
    SseErrorCode,
    SseErrorEvent,
    SseEventPayload,
    SseQueuedEvent,
    SseValidatingEvent,
)
from scanner_core.stage1_triage import NoValidLeasePagesError

SseEventName = Literal[
    "queued",
    "validating",
    "extracting",
    "triaging_pages",
    "analyzing_clauses",
    "verifying_quotes",
    "done",
    "error",
]
_SAFE_SKIP_NOTES = {
    SkipReason.NON_ENGLISH: "Page was classified as non-English.",
    SkipReason.IRRELEVANT_JUNK: "Page was not classified as a lease page.",
    SkipReason.UNREADABLE_BLURRY: "Page text was not readable enough to review.",
}


@dataclass(frozen=True, slots=True)
class SseFrame:
    """One validated event name and its compact JSON data payload."""

    event: SseEventName
    data: str

    def as_eventsource_dict(self) -> dict[str, str]:
        """Return the shape accepted by an SSE response adapter."""
        return {"event": self.event, "data": self.data}


SseEventSink = Callable[[SseFrame], Awaitable[None]]


def encode_sse_payload(payload: object) -> SseFrame:
    """Validate a typed payload and encode it using the canonical event schema."""
    source = payload.model_dump(mode="python") if isinstance(payload, BaseModel) else payload
    validated = SSE_EVENT_PAYLOAD_ADAPTER.validate_python(source)
    if isinstance(validated, SseErrorEvent) and validated.skipped_pages is not None:
        validated = validated.model_copy(
            update={"skipped_pages": _safe_skipped_pages(validated.skipped_pages)}
        )
    if isinstance(validated, SseDoneEvent):
        event: SseEventName = "done"
    elif isinstance(validated, SseErrorEvent):
        event = "error"
    else:
        event = cast(SseEventName, validated.stage)
    return SseFrame(
        event=event,
        data=SSE_EVENT_PAYLOAD_ADAPTER.dump_json(validated).decode("utf-8"),
    )


def _safe_skipped_pages(pages: list[SkippedPage]) -> list[SkippedPage]:
    return [
        SkippedPage(
            page_number=page.page_number,
            reason=page.reason,
            note=_SAFE_SKIP_NOTES[page.reason],
        )
        for page in pages
    ]


def map_domain_error(error: Exception) -> SseErrorEvent:
    """Map known failures to fixed client-safe SSE messages without exception text."""
    if isinstance(error, QueueTimeoutError):
        return SseErrorEvent(
            error_code=SseErrorCode.QUEUE_TIMEOUT,
            message="The scanner is busy. Please try again shortly.",
            retryable=True,
        )
    if isinstance(error, (CorruptDocumentError, EncryptedPdfError)):
        return SseErrorEvent(
            error_code=SseErrorCode.PDF_CORRUPT_OR_ENCRYPTED,
            message="The PDF could not be read. Upload a valid, unencrypted PDF and try again.",
            retryable=False,
        )
    if isinstance(error, NoValidLeasePagesError):
        return SseErrorEvent(
            error_code=SseErrorCode.NO_VALID_ENGLISH_LEASE_PAGES,
            message="No valid English lease pages remain after page review.",
            retryable=False,
            skipped_pages=_safe_skipped_pages(error.skipped_pages),
        )
    if isinstance(error, LlmUpstreamError):
        return SseErrorEvent(
            error_code=SseErrorCode.LLM_PROVIDER_UNAVAILABLE,
            message="The analysis service is temporarily unavailable. Please try again.",
            retryable=True,
        )
    if isinstance(error, LlmSchemaValidationError):
        return SseErrorEvent(
            error_code=SseErrorCode.ANALYSIS_SCHEMA_ERROR,
            message="The analysis could not be validated. Please retry the scan.",
            retryable=True,
        )
    return SseErrorEvent(
        error_code=SseErrorCode.INTERNAL_ERROR,
        message="An unexpected error occurred while processing the scan.",
        retryable=True,
    )


class _SseSinkFailure(Exception):
    def __init__(self, original: Exception) -> None:
        self.original = original


class OffloadedScanRunner:
    """Run the async scan pipeline and forward typed events as validated SSE frames.

    ScanPipeline owns the thread boundary for synchronous extraction and rapidfuzz
    verification; this adapter keeps those calls off the API event loop by invoking
    its async scan methods rather than running the pipeline synchronously.
    """

    def __init__(self, pipeline: ScanPipeline) -> None:
        self._pipeline = pipeline

    async def run(
        self,
        request: ValidatedScanRequest,
        event_sink: SseEventSink,
    ) -> ScanReport | None:
        """Emit validating and pipeline events; serialize failures as safe terminals."""
        await event_sink(
            encode_sse_payload(
                SseValidatingEvent(
                    stage="validating",
                    message="Checking document pages and structure...",
                    total_pages=request.page_count,
                )
            )
        )
        terminal_error_emitted = False
        current_stage = "validating"

        async def forward_pipeline_event(payload: SseEventPayload) -> None:
            nonlocal terminal_error_emitted, current_stage
            if isinstance(payload, SseErrorEvent):
                terminal_error_emitted = True
                log_event(
                    "ERROR" if payload.error_code == SseErrorCode.INTERNAL_ERROR else "WARNING",
                    "scan_pipeline_failed",
                    error_code=payload.error_code.value,
                    stage=current_stage,
                )
            else:
                stage = getattr(payload, "stage", None)
                if isinstance(stage, str):
                    current_stage = stage

            frame = encode_sse_payload(payload)
            try:
                await event_sink(frame)
            except Exception as error:
                raise _SseSinkFailure(error) from None

        try:
            if request.upload_mode == "pdf":
                if request.file is None:
                    raise ValueError("Validated PDF bytes are missing.")
                page_overrides = {
                    int(key.removeprefix("override_page_")): value
                    for key, value in request.page_overrides.items()
                }
                report = await self._pipeline.scan_pdf(
                    request.file,
                    page_overrides=page_overrides,
                    rulebook_id=request.rulebook_id,
                    progress_callback=forward_pipeline_event,
                )
            else:
                report = await self._pipeline.scan_images(
                    request.files,
                    rulebook_id=request.rulebook_id,
                    progress_callback=forward_pipeline_event,
                )
        except _SseSinkFailure as error:
            raise error.original from None
        except Exception as error:
            if not terminal_error_emitted:
                error_event = map_domain_error(error)
                log_event(
                    "ERROR" if error_event.error_code == SseErrorCode.INTERNAL_ERROR else "WARNING",
                    "scan_pipeline_failed",
                    error_code=error_event.error_code.value,
                    error_class=type(error).__name__,
                    stage=current_stage,
                )
                await event_sink(encode_sse_payload(error_event))
            return None
        return report


def queued_event_frame(wait_timeout_seconds: int) -> SseFrame:
    """Create a queued frame using the canonical queued-event validation model."""
    payload = SseQueuedEvent(
        stage="queued",
        message="Scanner busy, waiting for the next available slot...",
        wait_timeout_seconds=wait_timeout_seconds,
    )
    return encode_sse_payload(payload)
