from __future__ import annotations

import asyncio
import math
from collections.abc import Sequence
from datetime import UTC, datetime

from scanner_core.llm import PageTriageDecision, Stage1TriageResult
from scanner_core.ports import ExtractedPage, NormalizedDocument
from scanner_core.rulebooks import RulebookDefinition
from scanner_core.schemas import PageSummary, ScanReport


class MockLlmClient:
    """Deterministic, network-free LLM substitute for local development and tests."""

    def __init__(self, stage_delay_seconds: float = 0.0) -> None:
        if not math.isfinite(stage_delay_seconds) or stage_delay_seconds < 0:
            raise ValueError("Stage delay must be a finite non-negative number")
        self._stage_delay_seconds = stage_delay_seconds

    async def triage_pages(self, pages: Sequence[ExtractedPage]) -> Stage1TriageResult:
        await self._apply_stage_delay()
        if not pages:
            raise ValueError("Mock Stage 1 requires at least one page")
        return Stage1TriageResult(
            decisions=[
                PageTriageDecision(
                    page_number=page.page_number,
                    status="valid_english_lease",
                    reason_note="Classified as English lease content.",
                )
                for page in pages
            ]
        )

    async def analyze_document(
        self, document: NormalizedDocument, rulebook: RulebookDefinition
    ) -> ScanReport:
        await self._apply_stage_delay()
        if not document.pages:
            raise ValueError("Mock Stage 2 requires at least one page")
        if document.rulebook_id != rulebook.rulebook_id:
            raise ValueError("Stage 2 rulebook does not match the document")

        digital_text_pages = sum(page.mode == "digital_text" for page in document.pages)
        vision_image_pages = sum(page.mode == "vision_image" for page in document.pages)
        client_redacted_pages = sum(page.is_client_redacted for page in document.pages)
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
                digital_text_pages=digital_text_pages,
                vision_image_pages=vision_image_pages,
                client_redacted_pages=client_redacted_pages,
                skipped_pages_count=0,
            ),
            pii_redactions_applied=document.pii_redactions_applied,
            findings=[],
            negotiation_edits=[],
            outreach_drafts=None,
        )

    async def _apply_stage_delay(self) -> None:
        if self._stage_delay_seconds > 0:
            await asyncio.sleep(self._stage_delay_seconds)
