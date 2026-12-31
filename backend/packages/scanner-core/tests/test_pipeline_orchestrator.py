from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import cast
from uuid import uuid4

import pytest
from scanner_core.adapters.env_owner_key_resolver import LlmConfigurationError
from scanner_core.adapters.mock_llm import MockLlmClient
from scanner_core.adapters.openrouter_llm import OpenRouterLlmClient
from scanner_core.llm import PageTriageDecision, PageTriageStatus, Stage1TriageResult
from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer
from scanner_core.pipeline import ScanPipeline, build_scan_pipeline
from scanner_core.ports import (
    DocumentExtractor,
    ExtractedPage,
    NormalizedDocument,
    ReportStore,
    RulebookRegistry,
)
from scanner_core.rulebooks import InMemoryRulebookRegistry, RulebookDefinition
from scanner_core.schemas import PageSummary, ScanReport, SkippedPage, SkipReason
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


class FakeExtractor:
    def __init__(self, pages: list[ExtractedPage]) -> None:
        self.pages = pages
        self.pdf_call: tuple[bytes, dict[int, bytes]] | None = None
        self.images_call: list[bytes] | None = None

    def extract_pdf(
        self,
        pdf_bytes: bytes,
        page_overrides: dict[int, bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        _ = max_pages
        self.pdf_call = (pdf_bytes, page_overrides)
        return self.pages

    def extract_images(
        self,
        images: list[bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        _ = max_pages
        self.images_call = images
        return self.pages


class FakeLlmClient:
    def __init__(
        self,
        statuses: dict[int, str] | None = None,
        *,
        fail_analysis: bool = False,
    ) -> None:
        self.statuses = statuses or {}
        self.fail_analysis = fail_analysis
        self.triage_texts: list[str | None] = []
        self.analyzed_document: NormalizedDocument | None = None
        self.analyzed_rulebook: RulebookDefinition | None = None

    async def triage_pages(
        self,
        pages: Sequence[ExtractedPage],
    ) -> Stage1TriageResult:
        self.triage_texts = [page.text for page in pages]
        return Stage1TriageResult(
            decisions=[
                PageTriageDecision(
                    page_number=page.page_number,
                    status=cast(
                        PageTriageStatus,
                        self.statuses.get(page.page_number, "valid_english_lease"),
                    ),
                    reason_note="Synthetic test classification.",
                )
                for page in pages
            ]
        )

    async def analyze_document(
        self,
        document: NormalizedDocument,
        rulebook: RulebookDefinition,
    ) -> ScanReport:
        if self.fail_analysis:
            raise RuntimeError("synthetic analysis failure")
        self.analyzed_document = document
        self.analyzed_rulebook = rulebook
        page_count = len(document.pages)
        return ScanReport(
            scan_id=document.scan_id,
            scanned_at=datetime.now(UTC),
            rulebook_id=document.rulebook_id,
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


class RecordingReportStore:
    def __init__(self) -> None:
        self.reports: list[ScanReport] = []

    async def save(self, report: ScanReport) -> None:
        self.reports.append(report)


def _page(
    page_number: int,
    *,
    vision: bool = False,
    text: str = "Synthetic lease page.",
) -> ExtractedPage:
    return ExtractedPage(
        page_number=page_number,
        mode="vision_image" if vision else "digital_text",
        text=None if vision else text,
        image_jpeg_bytes=b"full-resolution-image" if vision else None,
        triage_thumb_bytes=b"triage-thumbnail" if vision else None,
        is_client_redacted=False,
        has_pdf_annotations=False,
        has_strikethrough_vectors=False,
        pii_redactions_count=0,
    )


def _pipeline(
    pages: list[ExtractedPage],
    *,
    statuses: dict[int, str] | None = None,
    fail_analysis: bool = False,
    store: RecordingReportStore | None = None,
) -> tuple[ScanPipeline, FakeExtractor, FakeLlmClient, RecordingReportStore]:
    extractor = FakeExtractor(pages)
    llm_client = FakeLlmClient(statuses, fail_analysis=fail_analysis)
    report_store = store if store is not None else RecordingReportStore()
    pipeline = ScanPipeline(
        document_extractor=cast(DocumentExtractor, extractor),
        pii_sanitizer=IndianRegexPiiSanitizer(),
        rulebook_registry=cast(RulebookRegistry, InMemoryRulebookRegistry()),
        llm_client=llm_client,
        report_store=cast(ReportStore, report_store),
    )
    return pipeline, extractor, llm_client, report_store


def test_pipeline_orders_stages_scrubs_and_cleans_all_page_buffers() -> None:
    pages = [
        _page(1, text="Email tenant@example.com for the rent agreement."),
        _page(2, vision=True),
    ]
    page_refs = pages.copy()
    pipeline, extractor, llm_client, store = _pipeline(
        pages,
        statuses={2: "irrelevant_junk"},
    )
    events: list[SseEventPayload] = []

    async def record_event(event: SseEventPayload) -> None:
        events.append(event)

    scan_id = uuid4()
    report = asyncio.run(
        pipeline.scan_pdf(
            b"synthetic-pdf",
            page_overrides={2: b"redacted-page"},
            scan_id=scan_id,
            progress_callback=record_event,
        )
    )

    assert extractor.pdf_call == (b"synthetic-pdf", {2: b"redacted-page"})
    assert llm_client.triage_texts[0] == "Email [REDACTED_EMAIL] for the rent agreement."
    assert llm_client.analyzed_document is not None
    assert [page.page_number for page in llm_client.analyzed_document.pages] == [1]
    assert llm_client.analyzed_document.pii_redactions_applied == 1
    assert report.scan_id == scan_id
    assert report.page_summary.total_uploaded == 2
    assert report.page_summary.analyzed_lease_pages == 1
    assert report.page_summary.skipped_pages_count == 1
    assert report.skipped_pages == [
        SkippedPage(
            page_number=2,
            reason=SkipReason.IRRELEVANT_JUNK,
            note="Synthetic test classification.",
        )
    ]
    assert report.pii_redactions_applied == 1
    assert store.reports == [report]
    assert [type(event) for event in events] == [
        SseExtractingEvent,
        SseTriagingPagesEvent,
        SseAnalyzingClausesEvent,
        SseVerifyingQuotesEvent,
        SseDoneEvent,
    ]
    assert isinstance(events[-1], SseDoneEvent)
    triage_event = events[1]
    assert isinstance(triage_event, SseTriagingPagesEvent)
    assert [decision.model_dump(mode="json") for decision in triage_event.page_decisions] == [
        {"page_number": 1, "outcome": "kept", "reason": None},
        {"page_number": 2, "outcome": "skipped", "reason": "irrelevant_junk"},
    ]
    assert all(
        page.text is None and page.image_jpeg_bytes is None and page.triage_thumb_bytes is None
        for page in page_refs
    )


def test_pipeline_scans_ordered_images_and_emits_typed_progress() -> None:
    pages = [_page(1, vision=True)]
    page_ref = pages[0]
    pipeline, extractor, llm_client, _store = _pipeline(pages)
    events: list[SseEventPayload] = []

    async def record_event(event: SseEventPayload) -> None:
        events.append(event)

    report = asyncio.run(
        pipeline.scan_images(
            [b"synthetic-image"],
            progress_callback=record_event,
        )
    )

    assert extractor.images_call == [b"synthetic-image"]
    assert llm_client.analyzed_document is not None
    assert llm_client.analyzed_document.pages[0].mode == "vision_image"
    assert report.page_summary.vision_image_pages == 1
    assert isinstance(events[0], SseExtractingEvent)
    assert events[0].vision_pages == 1
    assert page_ref.image_jpeg_bytes is None
    assert page_ref.triage_thumb_bytes is None


def test_pipeline_reports_zero_valid_pages_and_cleans_buffers() -> None:
    pages = [_page(1, vision=True)]
    page_ref = pages[0]
    pipeline, _extractor, llm_client, store = _pipeline(
        pages,
        statuses={1: "non_english"},
    )
    events: list[SseEventPayload] = []

    async def record_event(event: SseEventPayload) -> None:
        events.append(event)

    with pytest.raises(NoValidLeasePagesError):
        asyncio.run(pipeline.scan_images([b"synthetic-image"], progress_callback=record_event))

    assert llm_client.analyzed_document is None
    assert store.reports == []
    assert isinstance(events[-2], SseTriagingPagesEvent)
    assert events[-2].valid_pages == 0
    assert [decision.model_dump(mode="json") for decision in events[-2].page_decisions] == [
        {"page_number": 1, "outcome": "skipped", "reason": "non_english"}
    ]
    assert isinstance(events[-1], SseErrorEvent)
    assert events[-1].skipped_pages is not None
    assert page_ref.image_jpeg_bytes is None
    assert page_ref.triage_thumb_bytes is None


def test_pipeline_cleans_page_buffers_when_analysis_fails() -> None:
    pages = [_page(1, text="Synthetic failure-case lease page.")]
    page_ref = pages[0]
    pipeline, _extractor, _llm_client, store = _pipeline(
        pages,
        fail_analysis=True,
    )

    with pytest.raises(RuntimeError, match="synthetic analysis failure"):
        asyncio.run(pipeline.scan_images([b"synthetic-image"]))

    assert store.reports == []
    assert page_ref.text is None


def test_pipeline_cleans_page_buffers_when_cancelled() -> None:
    pages = [_page(1, vision=True)]
    page_ref = pages[0]
    pipeline, _extractor, _llm_client, _store = _pipeline(pages)
    entered_callback = asyncio.Event()
    wait_for_cancel = asyncio.Event()

    async def run_and_cancel() -> None:
        async def pause_after_extraction(event: SseEventPayload) -> None:
            if isinstance(event, SseExtractingEvent):
                entered_callback.set()
                await wait_for_cancel.wait()

        scan = asyncio.create_task(
            pipeline.scan_images(
                [b"synthetic-image"],
                progress_callback=pause_after_extraction,
            )
        )
        await entered_callback.wait()
        scan.cancel()
        with pytest.raises(asyncio.CancelledError):
            await scan

    asyncio.run(run_and_cancel())

    assert page_ref.image_jpeg_bytes is None
    assert page_ref.triage_thumb_bytes is None


def test_build_factory_selects_mock_and_openrouter_modes() -> None:
    mock_pipeline = build_scan_pipeline(environment={"LLM_MODE": "mock"})
    assert isinstance(mock_pipeline._llm_client, MockLlmClient)
    assert mock_pipeline._llm_client._stage_delay_seconds == 0.0

    delayed_pipeline = build_scan_pipeline(
        environment={"LLM_MODE": "mock", "MOCK_LLM_DELAY_SECONDS": "5"}
    )
    assert isinstance(delayed_pipeline._llm_client, MockLlmClient)
    assert delayed_pipeline._llm_client._stage_delay_seconds == 5.0

    live_pipeline = build_scan_pipeline(
        environment={
            "LLM_MODE": "openrouter",
            "OPENROUTER_API_KEY_LEASE_LENSE": "synthetic-test-key",
            "STAGE1_MODEL_PRIMARY": "test/stage1-primary",
            "STAGE1_MODEL_FALLBACK": "test/stage1-fallback",
            "STAGE2_MODEL_PRIMARY": "test/stage2-primary",
            "STAGE2_MODEL_FALLBACK": "test/stage2-fallback",
            "MOCK_LLM_DELAY_SECONDS": "not-a-number",
        }
    )
    live_client = live_pipeline._llm_client
    assert isinstance(live_client, OpenRouterLlmClient)
    asyncio.run(live_client.aclose())


def test_build_factory_rejects_invalid_llm_mode() -> None:
    with pytest.raises(LlmConfigurationError, match="LLM_MODE"):
        build_scan_pipeline(environment={"LLM_MODE": "unsupported"})
