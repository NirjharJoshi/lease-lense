from __future__ import annotations

import asyncio
import json
import threading
import time
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import cast
from uuid import uuid4

import pytest
from api.concurrency import QueueTimeoutError
from api.routes.scan_admission import ValidatedScanRequest
from api.streaming.sse_bridge import (
    OffloadedScanRunner,
    SseFrame,
    encode_sse_payload,
    map_domain_error,
    queued_event_frame,
)
from pydantic import ValidationError
from scanner_core.adapters.noop_store import NoOpReportStore
from scanner_core.adapters.openrouter_llm import LlmSchemaValidationError, LlmUpstreamError
from scanner_core.extraction.validators import CorruptDocumentError, EncryptedPdfError
from scanner_core.llm import LlmClient, PageTriageDecision, Stage1TriageResult
from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer
from scanner_core.pipeline import ScanPipeline
from scanner_core.ports import (
    DocumentExtractor,
    ExtractedPage,
    NormalizedDocument,
    ReportStore,
    RulebookRegistry,
)
from scanner_core.rulebooks import InMemoryRulebookRegistry, RulebookDefinition
from scanner_core.schemas import (
    Finding,
    FindingType,
    PageSummary,
    QuoteStatus,
    ScanReport,
    Severity,
    SkippedPage,
    SkipReason,
    SourceReference,
)
from scanner_core.sse_events import (
    SseAnalyzingClausesEvent,
    SseDoneEvent,
    SseErrorCode,
    SseExtractingEvent,
    SseTriagingPagesEvent,
    SseValidatingEvent,
    SseVerifyingQuotesEvent,
)
from scanner_core.stage1_triage import NoValidLeasePagesError

_QUOTE = "Tenant must provide three months advance notice."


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
        findings=[
            Finding(
                finding_id="F01",
                finding_type=FindingType.RED_FLAG,
                clause_category="notice_period_asymmetry",
                severity=Severity.HIGH,
                title="Asymmetric notice period",
                plain_english_impact="The tenant may have less flexibility to end the lease.",
                source_ref=SourceReference(page_number=1, verbatim_quote=_QUOTE),
                quote_status=QuoteStatus.UNVERIFIED,
            )
        ],
        pii_redactions_applied=0,
    )


def test_encode_sse_payload_validates_and_serializes_all_progress_and_terminal_events() -> None:
    report = _report()
    payloads = [
        SseValidatingEvent(
            stage="validating",
            message="Checking document pages and structure...",
            total_pages=1,
        ),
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
        SseAnalyzingClausesEvent(stage="analyzing_clauses", message="Analyzing clauses."),
        SseVerifyingQuotesEvent(stage="verifying_quotes", message="Verifying quotes."),
        SseDoneEvent.model_validate(report.model_dump(mode="python")),
    ]

    frames = [encode_sse_payload(payload) for payload in payloads]

    assert [frame.event for frame in frames] == [
        "validating",
        "extracting",
        "triaging_pages",
        "analyzing_clauses",
        "verifying_quotes",
        "done",
    ]
    assert all(isinstance(json.loads(frame.data), dict) for frame in frames)
    assert json.loads(frames[-1].data)["schema_version"] == "1.0.0"


def test_encode_sse_payload_rejects_extra_fields() -> None:
    payload = {
        "stage": "validating",
        "message": "Checking pages.",
        "total_pages": 1,
        "untrusted": "private lease text",
    }

    with pytest.raises(ValidationError):
        encode_sse_payload(payload)


def test_queued_event_uses_the_canonical_payload_shape() -> None:
    frame = queued_event_frame(20)

    assert frame.event == "queued"
    assert json.loads(frame.data) == {
        "stage": "queued",
        "message": "Scanner busy, waiting for the next available slot...",
        "wait_timeout_seconds": 20,
    }
    assert frame.as_eventsource_dict() == {"event": "queued", "data": frame.data}


@pytest.mark.parametrize(
    ("error", "error_code", "retryable"),
    [
        (QueueTimeoutError("private queue details"), SseErrorCode.QUEUE_TIMEOUT, True),
        (
            CorruptDocumentError("private lease text"),
            SseErrorCode.PDF_CORRUPT_OR_ENCRYPTED,
            False,
        ),
        (
            EncryptedPdfError("private lease text"),
            SseErrorCode.PDF_CORRUPT_OR_ENCRYPTED,
            False,
        ),
        (
            LlmUpstreamError("private lease text"),
            SseErrorCode.LLM_PROVIDER_UNAVAILABLE,
            True,
        ),
        (
            LlmSchemaValidationError("private lease text"),
            SseErrorCode.ANALYSIS_SCHEMA_ERROR,
            True,
        ),
        (RuntimeError("private lease text"), SseErrorCode.INTERNAL_ERROR, True),
    ],
)
def test_map_domain_error_uses_stable_codes_without_exception_details(
    error: Exception,
    error_code: SseErrorCode,
    retryable: bool,
) -> None:
    frame = encode_sse_payload(map_domain_error(error))

    assert frame.event == "error"
    assert json.loads(frame.data)["error_code"] == error_code.value
    assert json.loads(frame.data)["retryable"] is retryable
    assert "private lease text" not in frame.data
    assert "private queue details" not in frame.data


def test_no_valid_pages_preserves_safe_page_reasons_but_not_untrusted_notes() -> None:
    private_note = "private lease clause: tenant@example.test"
    error = NoValidLeasePagesError(
        [SkippedPage(page_number=2, reason=SkipReason.NON_ENGLISH, note=private_note)]
    )

    frame = encode_sse_payload(map_domain_error(error))
    payload = json.loads(frame.data)

    assert payload["error_code"] == SseErrorCode.NO_VALID_ENGLISH_LEASE_PAGES.value
    assert payload["retryable"] is False
    assert payload["skipped_pages"] == [
        {
            "page_number": 2,
            "reason": "non_english",
            "note": "Page was classified as non-English.",
        }
    ]
    assert private_note not in frame.data
    assert "tenant@example.test" not in frame.data


def _page() -> ExtractedPage:
    return ExtractedPage(
        page_number=1,
        mode="digital_text",
        text=_QUOTE,
        image_jpeg_bytes=None,
        triage_thumb_bytes=None,
        is_client_redacted=False,
        has_pdf_annotations=False,
        has_strikethrough_vectors=False,
        pii_redactions_count=0,
    )


class _ThreadRecordingExtractor:
    def __init__(self) -> None:
        self.thread_ids: list[int] = []

    def extract_pdf(
        self,
        pdf_bytes: bytes,
        page_overrides: dict[int, bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        raise AssertionError("PDF extraction was not expected in this test")

    def extract_images(
        self,
        images: list[bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        assert images == [b"synthetic-image"]
        self.thread_ids.append(threading.get_ident())
        time.sleep(0.02)
        return [_page()]


class _SuccessfulLlmClient:
    async def triage_pages(self, pages: Sequence[ExtractedPage]) -> Stage1TriageResult:
        return Stage1TriageResult(
            decisions=[
                PageTriageDecision(
                    page_number=page.page_number,
                    status="valid_english_lease",
                    reason_note="Synthetic test page.",
                )
                for page in pages
            ]
        )

    async def analyze_document(
        self,
        document: NormalizedDocument,
        rulebook: RulebookDefinition,
    ) -> ScanReport:
        report = _report()
        return report.model_copy(
            update={
                "scan_id": document.scan_id,
                "rulebook_id": document.rulebook_id,
                "rulebook_version": rulebook.rulebook_version,
                "pii_redactions_applied": document.pii_redactions_applied,
            }
        )


def test_runner_offloads_extraction_and_quote_verification_and_emits_pipeline_events(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import scanner_core.pipeline.orchestrator as orchestrator

    main_thread_id = threading.get_ident()
    extractor = _ThreadRecordingExtractor()
    quote_thread_ids: list[int] = []
    original_verify_quotes = orchestrator.verify_quotes

    def track_verify_quotes(
        findings: Sequence[Finding], pages: Sequence[ExtractedPage]
    ) -> list[Finding]:
        quote_thread_ids.append(threading.get_ident())
        time.sleep(0.02)
        return original_verify_quotes(findings, pages)

    monkeypatch.setattr(orchestrator, "verify_quotes", track_verify_quotes)
    pipeline = ScanPipeline(
        document_extractor=cast(DocumentExtractor, extractor),
        pii_sanitizer=IndianRegexPiiSanitizer(),
        rulebook_registry=cast(RulebookRegistry, InMemoryRulebookRegistry()),
        llm_client=cast(LlmClient, _SuccessfulLlmClient()),
        report_store=cast(ReportStore, NoOpReportStore()),
    )
    runner = OffloadedScanRunner(pipeline)
    request = ValidatedScanRequest(
        upload_mode="images",
        rulebook_id="in_residential_11m_v1",
        file=None,
        files=[b"synthetic-image"],
        page_overrides={},
        page_count=1,
    )
    frames: list[SseFrame] = []
    loop_responsive = asyncio.Event()

    async def event_sink(frame: SseFrame) -> None:
        frames.append(frame)

    async def check_loop_responsiveness() -> None:
        await asyncio.sleep(0.005)
        loop_responsive.set()

    async def exercise_runner() -> ScanReport | None:
        task = asyncio.create_task(runner.run(request, event_sink))
        ping = asyncio.create_task(check_loop_responsiveness())
        report, _ = await asyncio.wait_for(asyncio.gather(task, ping), timeout=2)
        assert loop_responsive.is_set()
        return report

    report = asyncio.run(exercise_runner())

    assert report is not None
    assert report.findings[0].quote_status == QuoteStatus.VERIFIED
    assert extractor.thread_ids and extractor.thread_ids[0] != main_thread_id
    assert quote_thread_ids and quote_thread_ids[0] != main_thread_id
    assert [frame.event for frame in frames] == [
        "validating",
        "extracting",
        "triaging_pages",
        "analyzing_clauses",
        "verifying_quotes",
        "done",
    ]
    assert all(isinstance(json.loads(frame.data), dict) for frame in frames)


class _FailingPipeline:
    async def scan_images(
        self,
        images: list[bytes],
        *,
        rulebook_id: str,
        progress_callback: Callable[[object], object] | None = None,
    ) -> ScanReport:
        _ = images, rulebook_id, progress_callback
        raise LlmUpstreamError("private lease text and internal response")


def test_runner_emits_sanitized_terminal_error_for_pipeline_failure() -> None:
    runner = OffloadedScanRunner(cast(ScanPipeline, _FailingPipeline()))
    request = ValidatedScanRequest(
        upload_mode="images",
        rulebook_id="in_residential_11m_v1",
        file=None,
        files=[b"synthetic-image"],
        page_overrides={},
        page_count=1,
    )
    frames: list[SseFrame] = []

    async def event_sink(frame: SseFrame) -> None:
        frames.append(frame)

    result = asyncio.run(runner.run(request, event_sink))

    assert result is None
    assert [frame.event for frame in frames] == ["validating", "error"]
    terminal = json.loads(frames[-1].data)
    assert terminal["error_code"] == SseErrorCode.LLM_PROVIDER_UNAVAILABLE.value
    assert "private lease text" not in frames[-1].data
    assert "internal response" not in frames[-1].data
