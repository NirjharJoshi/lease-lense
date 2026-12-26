from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from uuid import uuid4

from scanner_core.adapters.noop_store import NoOpReportStore
from scanner_core.ports import (
    DocumentExtractor,
    ExtractedPage,
    LlmKeyResolver,
    LlmProviderConfig,
    NormalizedDocument,
    PiiSanitizer,
    ReportStore,
    RulebookRegistry,
    RulebookSpec,
)
from scanner_core.schemas import ScanReport


class StructuralExtractor:
    def extract_pdf(
        self,
        pdf_bytes: bytes,
        page_overrides: dict[int, bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        return []

    def extract_images(
        self,
        images: list[bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        return []


class StructuralSanitizer:
    def scrub_text(self, text: str) -> tuple[str, int]:
        return text, 0

    def scrub_report(self, report: ScanReport) -> tuple[ScanReport, int]:
        return report, 0


class StructuralRulebookRegistry:
    def get(self, rulebook_id: str) -> RulebookSpec:
        return RulebookSpec(rulebook_id=rulebook_id, rulebook_version="1.0.0")


class StructuralLlmKeyResolver:
    def resolve(self) -> LlmProviderConfig:
        return LlmProviderConfig(
            api_key="test-key",
            stage1_model="stage-1",
            stage1_fallback_model="stage-1-fallback",
            stage2_model="stage-2",
            stage2_fallback_model="stage-2-fallback",
        )


def make_report() -> ScanReport:
    return ScanReport(
        scan_id=uuid4(),
        scanned_at=datetime(2026, 12, 26, 12, 0, tzinfo=UTC),
        overall_confidence="high",
        page_summary={
            "total_uploaded": 1,
            "analyzed_lease_pages": 1,
            "digital_text_pages": 1,
            "vision_image_pages": 0,
            "client_redacted_pages": 0,
            "skipped_pages_count": 0,
        },
        pii_redactions_applied=0,
    )


def test_port_implementations_are_structurally_typed() -> None:
    extractor: DocumentExtractor = StructuralExtractor()
    sanitizer: PiiSanitizer = StructuralSanitizer()
    registry: RulebookRegistry = StructuralRulebookRegistry()
    resolver: LlmKeyResolver = StructuralLlmKeyResolver()
    store: ReportStore = NoOpReportStore()

    assert extractor.extract_pdf(b"", {}) == []
    assert sanitizer.scrub_text("sample") == ("sample", 0)
    assert registry.get("in_residential_11m_v1").rulebook_version == "1.0.0"
    assert resolver.resolve().stage2_model == "stage-2"
    assert isinstance(store, NoOpReportStore)


def test_page_and_document_contracts_are_slotted_dataclasses() -> None:
    page = ExtractedPage(
        page_number=1,
        mode="digital_text",
        text="Lease terms",
        image_jpeg_bytes=None,
        triage_thumb_bytes=None,
        is_client_redacted=False,
        has_pdf_annotations=False,
        has_strikethrough_vectors=False,
        pii_redactions_count=0,
    )
    document = NormalizedDocument(
        scan_id=uuid4(),
        rulebook_id="in_residential_11m_v1",
        pages=[page],
        pii_redactions_applied=0,
    )

    assert not hasattr(page, "__dict__")
    assert not hasattr(document, "__dict__")
    assert document.pages == [page]


def test_noop_report_store_discards_reports_without_retaining_state() -> None:
    report = make_report()
    store: ReportStore = NoOpReportStore()
    report_before = report.model_dump(mode="json")

    result = asyncio.run(store.save(report))

    assert result is None
    assert report.model_dump(mode="json") == report_before
    assert not hasattr(store, "__dict__")
