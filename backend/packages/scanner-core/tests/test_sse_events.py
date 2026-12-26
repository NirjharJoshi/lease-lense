from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import BaseModel, ValidationError
from scanner_core.schemas import ScanReport
from scanner_core.sse_events import (
    SSE_EVENT_PAYLOAD_ADAPTER,
    SseAnalyzingClausesEvent,
    SseDoneEvent,
    SseErrorCode,
    SseErrorEvent,
    SseEventPayload,
    SseExtractingEvent,
    SseQueuedEvent,
    SseTriagingPagesEvent,
    SseValidatingEvent,
    SseVerifyingQuotesEvent,
)


def make_done_event() -> SseDoneEvent:
    return SseDoneEvent.model_validate(
        {
            "scan_id": str(uuid4()),
            "scanned_at": datetime(2026, 12, 26, 12, 0, tzinfo=UTC),
            "overall_confidence": "high",
            "page_summary": {
                "total_uploaded": 1,
                "analyzed_lease_pages": 1,
                "digital_text_pages": 1,
                "vision_image_pages": 0,
                "client_redacted_pages": 0,
                "skipped_pages_count": 0,
            },
            "pii_redactions_applied": 0,
        }
    )


def make_events() -> list[SseEventPayload]:
    return [
        SseQueuedEvent(
            stage="queued",
            message="Scanner busy, waiting for next available slot...",
            wait_timeout_seconds=20,
        ),
        SseValidatingEvent(
            stage="validating",
            message="Checking document pages and structure...",
            total_pages=1,
        ),
        SseExtractingEvent(
            stage="extracting",
            message="Reading text, tables, and visual layouts...",
            pages_processed=1,
            text_pages=1,
            vision_pages=0,
        ),
        SseTriagingPagesEvent(
            stage="triaging_pages",
            message="Filtering valid English lease pages...",
            valid_pages=1,
            skipped_pages=0,
        ),
        SseAnalyzingClausesEvent(
            stage="analyzing_clauses",
            message="Scanning clauses for hidden traps and missing safeguards...",
        ),
        SseVerifyingQuotesEvent(
            stage="verifying_quotes",
            message="Cross-checking quoted clauses and scrubbing PII...",
        ),
        make_done_event(),
        SseErrorEvent(
            error_code=SseErrorCode.INTERNAL_ERROR,
            message="An unexpected error occurred.",
            retryable=True,
            skipped_pages=[
                {
                    "page_number": 1,
                    "reason": "unreadable_blurry",
                    "note": "The page could not be read clearly.",
                }
            ],
        ),
    ]


@pytest.mark.parametrize("event", make_events(), ids=lambda event: type(event).__name__)
def test_event_payload_union_round_trips_all_event_types(event: SseEventPayload) -> None:
    serialized = SSE_EVENT_PAYLOAD_ADAPTER.dump_json(event)
    parsed = SSE_EVENT_PAYLOAD_ADAPTER.validate_json(serialized)

    assert type(parsed) is type(event)
    assert parsed == event


def test_event_payload_adapter_exports_deterministic_json_schema() -> None:
    first_schema = SSE_EVENT_PAYLOAD_ADAPTER.json_schema()
    second_schema = SSE_EVENT_PAYLOAD_ADAPTER.json_schema()

    assert first_schema == second_schema
    assert len(first_schema["anyOf"]) == 8


def test_error_code_enum_contains_all_contract_codes() -> None:
    assert {code.value for code in SseErrorCode} == {
        "QUEUE_TIMEOUT",
        "PDF_CORRUPT_OR_ENCRYPTED",
        "NO_VALID_ENGLISH_LEASE_PAGES",
        "ZDR_PROVIDER_UNAVAILABLE",
        "ANALYSIS_SCHEMA_ERROR",
        "INTERNAL_ERROR",
    }


@pytest.mark.parametrize("event", make_events(), ids=lambda event: type(event).__name__)
def test_each_event_rejects_extra_fields(event: BaseModel) -> None:
    payload = event.model_dump(mode="json")
    payload["unexpected"] = "not allowed"

    with pytest.raises(ValidationError):
        type(event).model_validate(payload)


def test_done_event_payload_is_the_canonical_scan_report_shape() -> None:
    event = make_done_event()

    assert isinstance(event, ScanReport)
    assert event.model_dump(mode="json") == ScanReport.model_validate(event).model_dump(
        mode="json"
    )


def test_error_event_allows_omitting_skipped_pages() -> None:
    event = SseErrorEvent(
        error_code=SseErrorCode.QUEUE_TIMEOUT,
        message="The scanner queue is full.",
        retryable=True,
    )

    assert event.skipped_pages is None
