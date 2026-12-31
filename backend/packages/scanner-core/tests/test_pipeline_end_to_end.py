from __future__ import annotations

import asyncio
import json
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from typing import cast
from uuid import uuid4

import httpx
import pytest
from openai import AsyncOpenAI
from scanner_core.adapters.env_owner_key_resolver import EnvOwnerKeyResolver
from scanner_core.adapters.mock_llm import MockLlmClient
from scanner_core.adapters.openrouter_llm import OpenRouterLlmClient
from scanner_core.llm import PageTriageDecision, PageTriageStatus, Stage1TriageResult
from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer
from scanner_core.pii.verhoeff import is_valid_verhoeff
from scanner_core.pipeline import ScanPipeline, build_scan_pipeline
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
    SkipReason,
    SourceReference,
)
from scanner_core.sse_events import (
    SseAnalyzingClausesEvent,
    SseDoneEvent,
    SseErrorEvent,
    SseEventPayload,
    SseExtractingEvent,
    SseTriagingPagesEvent,
    SseVerifyingQuotesEvent,
)
from scanner_core.stage1_triage import NoValidLeasePagesError


class SyntheticExtractor:
    def __init__(self, pages: list[ExtractedPage]) -> None:
        self.pages = pages
        self.pdf_inputs: list[tuple[bytes, dict[int, bytes]]] = []
        self.image_inputs: list[list[bytes]] = []

    def extract_pdf(
        self,
        pdf_bytes: bytes,
        page_overrides: dict[int, bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        _ = max_pages
        self.pdf_inputs.append((pdf_bytes, page_overrides))
        return self.pages

    def extract_images(
        self,
        images: list[bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        _ = max_pages
        self.image_inputs.append(images)
        return self.pages


class RecordingReportStore:
    def __init__(self) -> None:
        self.reports: list[ScanReport] = []

    async def save(self, report: ScanReport) -> None:
        self.reports.append(report)


ReportFactory = Callable[[NormalizedDocument, RulebookDefinition], ScanReport]


class ScriptedLlmClient:
    def __init__(
        self,
        *,
        statuses: dict[int, PageTriageStatus] | None = None,
        report_factory: ReportFactory | None = None,
        fail_analysis: bool = False,
        analysis_started: asyncio.Event | None = None,
        hold_analysis: asyncio.Event | None = None,
    ) -> None:
        self.statuses = statuses or {}
        self.report_factory = report_factory or _empty_report
        self.fail_analysis = fail_analysis
        self.analysis_started = analysis_started
        self.hold_analysis = hold_analysis
        self.triage_inputs: list[list[tuple[int, str | None, bytes | None]]] = []
        self.analysis_inputs: list[list[tuple[int, str, str | None, bytes | None]]] = []
        self.analysis_calls = 0

    async def triage_pages(self, pages: Sequence[ExtractedPage]) -> Stage1TriageResult:
        ordered_pages = sorted(pages, key=lambda page: page.page_number)
        self.triage_inputs.append(
            [(page.page_number, page.text, page.triage_thumb_bytes) for page in ordered_pages]
        )
        return Stage1TriageResult(
            decisions=[
                PageTriageDecision(
                    page_number=page.page_number,
                    status=self.statuses.get(page.page_number, "valid_english_lease"),
                    reason_note="Synthetic scripted classification.",
                )
                for page in ordered_pages
            ]
        )

    async def analyze_document(
        self,
        document: NormalizedDocument,
        rulebook: RulebookDefinition,
    ) -> ScanReport:
        self.analysis_calls += 1
        self.analysis_inputs.append(
            [
                (
                    page.page_number,
                    page.mode,
                    page.text,
                    page.image_jpeg_bytes,
                )
                for page in document.pages
            ]
        )
        if self.analysis_started is not None:
            self.analysis_started.set()
        if self.hold_analysis is not None:
            await self.hold_analysis.wait()
        if self.fail_analysis:
            raise RuntimeError("synthetic Stage 2 failure")
        return self.report_factory(document, rulebook)


def _page(
    page_number: int,
    *,
    vision: bool = False,
    text: str = "Synthetic English lease page.",
    has_pdf_annotations: bool = False,
    has_strikethrough_vectors: bool = False,
) -> ExtractedPage:
    return ExtractedPage(
        page_number=page_number,
        mode="vision_image" if vision else "digital_text",
        text=None if vision else text,
        image_jpeg_bytes=b"synthetic-full-image" if vision else None,
        triage_thumb_bytes=b"synthetic-triage-thumbnail" if vision else None,
        is_client_redacted=False,
        has_pdf_annotations=has_pdf_annotations,
        has_strikethrough_vectors=has_strikethrough_vectors,
        pii_redactions_count=0,
    )


def _empty_report(
    document: NormalizedDocument,
    rulebook: RulebookDefinition,
) -> ScanReport:
    page_count = len(document.pages)
    return ScanReport(
        scan_id=document.scan_id,
        scanned_at=datetime.now(UTC),
        rulebook_id=rulebook.rulebook_id,
        rulebook_version=rulebook.rulebook_version,
        overall_confidence="high",
        page_summary=PageSummary(
            total_uploaded=page_count,
            analyzed_lease_pages=page_count,
            digital_text_pages=sum(page.mode == "digital_text" for page in document.pages),
            vision_image_pages=sum(page.mode == "vision_image" for page in document.pages),
            client_redacted_pages=sum(page.is_client_redacted for page in document.pages),
            skipped_pages_count=0,
        ),
        pii_redactions_applied=document.pii_redactions_applied,
    )


def _pipeline(
    extractor: SyntheticExtractor,
    llm_client: ScriptedLlmClient,
    store: RecordingReportStore | None = None,
) -> tuple[ScanPipeline, RecordingReportStore]:
    report_store = store or RecordingReportStore()
    pipeline = ScanPipeline(
        document_extractor=cast(DocumentExtractor, extractor),
        pii_sanitizer=IndianRegexPiiSanitizer(),
        rulebook_registry=cast(RulebookRegistry, InMemoryRulebookRegistry()),
        llm_client=llm_client,
        report_store=cast(ReportStore, report_store),
    )
    return pipeline, report_store


def _assert_buffers_cleared(pages: Sequence[ExtractedPage]) -> None:
    assert all(
        page.text is None and page.image_jpeg_bytes is None and page.triage_thumb_bytes is None
        for page in pages
    )


def _verhoeff_valid_aadhaar() -> str:
    prefix = "23456789012"
    return next(f"{prefix}{digit}" for digit in range(10) if is_valid_verhoeff(f"{prefix}{digit}"))


def _completion_response(content: str, *, status_code: int = 200) -> httpx.Response:
    if status_code >= 400:
        return httpx.Response(
            status_code,
            headers={"content-type": "application/json"},
            json={"error": {"message": "synthetic upstream failure", "type": "test_error"}},
        )
    return httpx.Response(
        status_code,
        headers={"content-type": "application/json"},
        json={
            "id": "chatcmpl-pipeline-test",
            "object": "chat.completion",
            "created": 1,
            "model": "provider/model",
            "choices": [
                {
                    "index": 0,
                    "finish_reason": "stop",
                    "message": {"role": "assistant", "content": content},
                }
            ],
        },
    )


def _openrouter_client(
    responses: list[httpx.Response],
) -> tuple[OpenRouterLlmClient, list[dict[str, object]]]:
    response_iter = iter(responses)
    requests: list[dict[str, object]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return next(response_iter)

    sdk_client = AsyncOpenAI(
        api_key="synthetic-test-key",
        base_url="https://openrouter.ai/api/v1",
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(respond)),
    )
    resolver = EnvOwnerKeyResolver(
        {
            "LLM_MODE": "openrouter",
            "OPENROUTER_API_KEY_LEASE_LENSE": "synthetic-test-key",
            "STAGE1_MODEL_PRIMARY": "test/stage1-primary",
            "STAGE1_MODEL_FALLBACK": "test/stage1-fallback",
            "STAGE2_MODEL_PRIMARY": "test/stage2-primary",
            "STAGE2_MODEL_FALLBACK": "test/stage2-fallback",
        }
    )
    return OpenRouterLlmClient(resolver, client=sdk_client), requests


def _report_json() -> str:
    return json.dumps(
        {
            "scan_id": str(uuid4()),
            "scanned_at": "2026-12-27T00:00:00Z",
            "rulebook_id": "in_residential_11m_v1",
            "rulebook_version": "1.0.0",
            "overall_confidence": "high",
            "page_summary": {
                "total_uploaded": 1,
                "analyzed_lease_pages": 1,
                "digital_text_pages": 1,
                "vision_image_pages": 0,
                "client_redacted_pages": 0,
                "skipped_pages_count": 0,
            },
            "findings": [],
            "negotiation_edits": [],
            "outreach_drafts": None,
            "pii_redactions_applied": 0,
        }
    )


def test_mock_pipeline_runs_mixed_document_and_returns_clean_zero_finding_report() -> None:
    pages = [_page(1, text="Synthetic clean lease text."), _page(2, vision=True)]
    extractor = SyntheticExtractor(pages)
    store = RecordingReportStore()
    pipeline = build_scan_pipeline(
        environment={"LLM_MODE": "mock"},
        document_extractor=cast(DocumentExtractor, extractor),
        report_store=cast(ReportStore, store),
    )
    events: list[SseEventPayload] = []

    async def record(event: SseEventPayload) -> None:
        events.append(event)

    report = asyncio.run(
        pipeline.scan_pdf(
            b"synthetic-pdf",
            page_overrides={2: b"synthetic-redacted-override"},
            progress_callback=record,
        )
    )

    assert isinstance(pipeline._llm_client, MockLlmClient)
    assert extractor.pdf_inputs == [(b"synthetic-pdf", {2: b"synthetic-redacted-override"})]
    assert report.findings == []
    assert report.negotiation_edits == []
    assert report.outreach_drafts is None
    assert report.page_summary.total_uploaded == 2
    assert report.page_summary.digital_text_pages == 1
    assert report.page_summary.vision_image_pages == 1
    assert report.overall_confidence == "high"
    assert store.reports == [report]
    assert [type(event) for event in events] == [
        SseExtractingEvent,
        SseTriagingPagesEvent,
        SseAnalyzingClausesEvent,
        SseVerifyingQuotesEvent,
        SseDoneEvent,
    ]
    _assert_buffers_cleared(pages)


def test_scripted_pipeline_skips_junk_preserves_page_order_and_caps_confidence() -> None:
    pages = [
        _page(1, text="First synthetic lease clause."),
        _page(2, vision=True, has_strikethrough_vectors=True),
        _page(3, text="Unrelated advertisement."),
    ]
    page_refs = pages.copy()
    extractor = SyntheticExtractor(pages)
    llm = ScriptedLlmClient(statuses={3: "irrelevant_junk"})
    pipeline, store = _pipeline(extractor, llm)
    events: list[SseEventPayload] = []

    async def record(event: SseEventPayload) -> None:
        events.append(event)

    report = asyncio.run(
        pipeline.scan_images(
            [b"synthetic-image-1", b"synthetic-image-2", b"synthetic-image-3"],
            progress_callback=record,
        )
    )

    assert extractor.image_inputs == [
        [
            b"synthetic-image-1",
            b"synthetic-image-2",
            b"synthetic-image-3",
        ]
    ]
    assert [page[0] for page in llm.triage_inputs[0]] == [1, 2, 3]
    assert [page[0] for page in llm.analysis_inputs[0]] == [1, 2]
    assert [page[1] for page in llm.analysis_inputs[0]] == ["digital_text", "vision_image"]
    assert report.page_summary.total_uploaded == 3
    assert report.page_summary.analyzed_lease_pages == 2
    assert report.page_summary.skipped_pages_count == 1
    assert report.skipped_pages[0].page_number == 3
    assert report.skipped_pages[0].reason == SkipReason.IRRELEVANT_JUNK
    assert report.handwriting_warnings[0].warning_type == "strikethrough_edit"
    assert report.overall_confidence == "low"
    assert [type(event) for event in events] == [
        SseExtractingEvent,
        SseTriagingPagesEvent,
        SseAnalyzingClausesEvent,
        SseVerifyingQuotesEvent,
        SseDoneEvent,
    ]
    assert store.reports == [report]
    _assert_buffers_cleared(page_refs)


def test_no_valid_english_pages_abort_before_analysis_and_clear_buffers() -> None:
    pages = [_page(1, text="Foreign-language text."), _page(2, vision=True)]
    page_refs = pages.copy()
    llm = ScriptedLlmClient(
        statuses={1: "non_english", 2: "unreadable_blurry"},
    )
    pipeline, store = _pipeline(SyntheticExtractor(pages), llm)
    events: list[SseEventPayload] = []

    async def record(event: SseEventPayload) -> None:
        events.append(event)

    with pytest.raises(NoValidLeasePagesError) as exc_info:
        asyncio.run(
            pipeline.scan_images(
                [b"synthetic-page-1", b"synthetic-page-2"], progress_callback=record
            )
        )

    assert exc_info.value.error_code == "NO_VALID_ENGLISH_LEASE_PAGES"
    assert llm.analysis_calls == 0
    assert store.reports == []
    assert isinstance(events[-2], SseTriagingPagesEvent)
    assert events[-2].valid_pages == 0
    assert isinstance(events[-1], SseErrorEvent)
    assert events[-1].error_code == "NO_VALID_ENGLISH_LEASE_PAGES"
    _assert_buffers_cleared(page_refs)


def test_runtime_generated_pii_is_scrubbed_before_llm_and_from_final_vision_quote() -> None:
    aadhaar = _verhoeff_valid_aadhaar()
    pan = "ABCPD1234E"
    phone = "9876543210"
    upi = "tenant@OKSBI"
    raw_values = (aadhaar, pan, phone, upi)
    pages = [
        _page(1, text=f"Aadhaar {aadhaar}; PAN {pan}; phone {phone}; UPI {upi}."),
        _page(2, vision=True),
    ]
    page_refs = pages.copy()

    def pii_report(
        document: NormalizedDocument,
        rulebook: RulebookDefinition,
    ) -> ScanReport:
        report = _empty_report(document, rulebook)
        report.findings = [
            Finding(
                finding_id="F01",
                finding_type=FindingType.RED_FLAG,
                clause_category="deposit_refund_terms",
                severity=Severity.HIGH,
                title="Personal details in lease clause",
                plain_english_impact="Personal identifiers should not be repeated in this report.",
                source_ref=SourceReference(
                    page_number=2,
                    clause_label="Tenant identity",
                    verbatim_quote=(f"Aadhaar {aadhaar}; PAN {pan}; phone {phone}; UPI {upi}."),
                ),
                quote_status=QuoteStatus.VISUAL_UNVERIFIED,
            )
        ]
        return report

    llm = ScriptedLlmClient(report_factory=pii_report)
    pipeline, _store = _pipeline(SyntheticExtractor(pages), llm)
    report = asyncio.run(pipeline.scan_images([b"digital-page", b"vision-page"]))

    digital_llm_text = llm.triage_inputs[0][0][1]
    assert digital_llm_text is not None
    assert all(value not in digital_llm_text for value in raw_values)
    assert "[REDACTED_AADHAAR]" in digital_llm_text
    assert "[REDACTED_PAN]" in digital_llm_text
    assert "[REDACTED_PHONE]" in digital_llm_text
    assert "[REDACTED_UPI]" in digital_llm_text
    assert llm.analysis_inputs[0][0][2] == digital_llm_text
    assert llm.analysis_inputs[0][1][1] == "vision_image"
    assert report.findings[0].quote_status == QuoteStatus.VISUAL_UNVERIFIED
    final_report_text = json.dumps(report.model_dump(mode="json"))
    assert all(value not in final_report_text for value in raw_values)
    assert report.findings[0].source_ref.verbatim_quote == (
        "Aadhaar [REDACTED_AADHAAR]; PAN [REDACTED_PAN]; "
        "phone [REDACTED_PHONE]; UPI [REDACTED_UPI]."
    )
    assert report.pii_redactions_applied >= 8
    _assert_buffers_cleared(page_refs)


def test_real_stage2_adapter_recovers_with_one_mocked_fallback_inside_pipeline() -> None:
    triage_content = json.dumps(
        {
            "decisions": [
                {
                    "page_number": 1,
                    "status": "valid_english_lease",
                    "reason_note": "Synthetic valid lease page.",
                }
            ]
        }
    )
    llm, requests = _openrouter_client(
        [
            _completion_response(triage_content),
            _completion_response("", status_code=503),
            _completion_response(_report_json()),
        ]
    )
    pages = [_page(1, text="Synthetic fallback lease page.")]
    pipeline = ScanPipeline(
        document_extractor=cast(DocumentExtractor, SyntheticExtractor(pages)),
        pii_sanitizer=IndianRegexPiiSanitizer(),
        rulebook_registry=cast(RulebookRegistry, InMemoryRulebookRegistry()),
        llm_client=llm,
    )

    async def run_and_close() -> ScanReport:
        try:
            return await pipeline.scan_pdf(b"synthetic-pdf")
        finally:
            await llm.aclose()

    report = asyncio.run(run_and_close())

    assert report.findings == []
    assert [request["model"] for request in requests] == [
        "test/stage1-primary",
        "test/stage2-primary",
        "test/stage2-fallback",
    ]
    assert len(requests) == 3
    assert all("provider" not in request for request in requests)
    _assert_buffers_cleared(pages)


def test_stage2_failure_and_cancellation_clear_intermediate_page_buffers() -> None:
    failed_pages = [_page(1, text="Synthetic failing lease page.")]
    failed_refs = failed_pages.copy()
    failing_llm = ScriptedLlmClient(fail_analysis=True)
    failing_pipeline, failed_store = _pipeline(SyntheticExtractor(failed_pages), failing_llm)

    with pytest.raises(RuntimeError, match="synthetic Stage 2 failure"):
        asyncio.run(failing_pipeline.scan_pdf(b"synthetic-pdf"))

    assert failed_store.reports == []
    _assert_buffers_cleared(failed_refs)

    cancelled_pages = [_page(1, vision=True)]
    cancelled_refs = cancelled_pages.copy()
    analysis_started = asyncio.Event()
    hold_analysis = asyncio.Event()
    waiting_llm = ScriptedLlmClient(
        analysis_started=analysis_started,
        hold_analysis=hold_analysis,
    )
    waiting_pipeline, cancelled_store = _pipeline(
        SyntheticExtractor(cancelled_pages),
        waiting_llm,
    )

    async def cancel_during_analysis() -> None:
        scan = asyncio.create_task(waiting_pipeline.scan_images([b"synthetic-vision-page"]))
        await asyncio.wait_for(analysis_started.wait(), timeout=2)
        scan.cancel()
        with pytest.raises(asyncio.CancelledError):
            await scan

    asyncio.run(cancel_during_analysis())

    assert cancelled_store.reports == []
    _assert_buffers_cleared(cancelled_refs)
