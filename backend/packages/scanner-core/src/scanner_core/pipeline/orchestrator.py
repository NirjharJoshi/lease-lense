"""Transport-neutral orchestration for the scanner's complete lease pipeline."""

from __future__ import annotations

import asyncio
import gc
import os
from collections.abc import Awaitable, Callable, Mapping, Sequence
from uuid import UUID, uuid4

from scanner_core.adapters.env_owner_key_resolver import (
    EnvOwnerKeyResolver,
    LlmConfigurationError,
)
from scanner_core.adapters.mock_llm import MockLlmClient
from scanner_core.adapters.noop_store import NoOpReportStore
from scanner_core.adapters.openrouter_llm import OpenRouterLlmClient
from scanner_core.extraction.hybrid_extractor import HybridPdfImageExtractor
from scanner_core.llm import LlmClient
from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer
from scanner_core.ports import (
    DocumentExtractor,
    ExtractedPage,
    NormalizedDocument,
    PiiSanitizer,
    ReportStore,
    RulebookRegistry,
)
from scanner_core.post_processor import post_process_report
from scanner_core.quote_verifier import verify_quotes
from scanner_core.rulebooks import InMemoryRulebookRegistry
from scanner_core.schemas import PageSummary, ScanReport, SkippedPage
from scanner_core.sse_events import (
    SseAnalyzingClausesEvent,
    SseDoneEvent,
    SseErrorEvent,
    SseEventPayload,
    SseExtractingEvent,
    SsePageDecision,
    SseTriagingPagesEvent,
    SseVerifyingQuotesEvent,
)
from scanner_core.stage1_triage import NoValidLeasePagesError, triage_lease_pages

ProgressCallback = Callable[[SseEventPayload], Awaitable[None]]


class ScanPipeline:
    """Run extraction, analysis, verification, and deterministic safeguards."""

    def __init__(
        self,
        *,
        document_extractor: DocumentExtractor,
        pii_sanitizer: PiiSanitizer,
        rulebook_registry: RulebookRegistry,
        llm_client: LlmClient,
        report_store: ReportStore | None = None,
    ) -> None:
        self._document_extractor = document_extractor
        self._pii_sanitizer = pii_sanitizer
        self._rulebook_registry = rulebook_registry
        self._llm_client = llm_client
        self._report_store = report_store if report_store is not None else NoOpReportStore()

    async def scan_pdf(
        self,
        pdf_bytes: bytes,
        *,
        page_overrides: Mapping[int, bytes] | None = None,
        rulebook_id: str = "in_residential_11m_v1",
        scan_id: UUID | None = None,
        progress_callback: ProgressCallback | None = None,
    ) -> ScanReport:
        """Scan one PDF and optional client-redacted page overrides."""
        pages = await _run_in_thread(
            _clear_extracted_pages,
            self._document_extractor.extract_pdf,
            pdf_bytes,
            dict(page_overrides or {}),
        )
        return await self._scan_pages(
            pages,
            rulebook_id=rulebook_id,
            scan_id=scan_id or uuid4(),
            progress_callback=progress_callback,
        )

    async def scan_images(
        self,
        images: Sequence[bytes],
        *,
        rulebook_id: str = "in_residential_11m_v1",
        scan_id: UUID | None = None,
        progress_callback: ProgressCallback | None = None,
    ) -> ScanReport:
        """Scan an ordered set of page images."""
        pages = await _run_in_thread(
            _clear_extracted_pages,
            self._document_extractor.extract_images,
            list(images),
        )
        return await self._scan_pages(
            pages,
            rulebook_id=rulebook_id,
            scan_id=scan_id or uuid4(),
            progress_callback=progress_callback,
        )

    async def _scan_pages(
        self,
        pages: list[ExtractedPage],
        *,
        rulebook_id: str,
        scan_id: UUID,
        progress_callback: ProgressCallback | None,
    ) -> ScanReport:
        try:
            self._sanitize_digital_pages(pages)
            await _emit(
                progress_callback,
                SseExtractingEvent(
                    stage="extracting",
                    message="Document pages extracted.",
                    pages_processed=len(pages),
                    text_pages=sum(page.mode == "digital_text" for page in pages),
                    vision_pages=sum(page.mode == "vision_image" for page in pages),
                ),
            )

            rulebook = self._rulebook_registry.get(rulebook_id)
            try:
                selection = await triage_lease_pages(self._llm_client, pages)
            except NoValidLeasePagesError as error:
                await _emit(
                    progress_callback,
                    SseTriagingPagesEvent(
                        stage="triaging_pages",
                        message="Page triage completed; no valid lease pages remain.",
                        valid_pages=0,
                        skipped_pages=len(error.skipped_pages),
                        page_decisions=_build_page_decisions([], error.skipped_pages),
                    ),
                )
                await _emit(
                    progress_callback,
                    SseErrorEvent(
                        error_code=error.error_code,
                        message="No valid English lease pages remain after triage.",
                        retryable=False,
                        skipped_pages=error.skipped_pages,
                    ),
                )
                raise

            valid_pages = selection.valid_pages
            skipped_pages = selection.skipped_pages
            redactions_applied = sum(page.pii_redactions_count for page in pages)
            await _emit(
                progress_callback,
                SseTriagingPagesEvent(
                    stage="triaging_pages",
                    message="Page triage completed.",
                    valid_pages=len(valid_pages),
                    skipped_pages=len(skipped_pages),
                    page_decisions=_build_page_decisions(valid_pages, skipped_pages),
                ),
            )

            normalized_document = NormalizedDocument(
                scan_id=scan_id,
                rulebook_id=rulebook.rulebook_id,
                pages=valid_pages,
                pii_redactions_applied=redactions_applied,
            )
            await _emit(
                progress_callback,
                SseAnalyzingClausesEvent(
                    stage="analyzing_clauses",
                    message="Analyzing the complete set of valid lease pages.",
                ),
            )
            generated_report = await self._llm_client.analyze_document(
                normalized_document,
                rulebook,
            )

            valid_page_numbers = {page.page_number for page in valid_pages}
            verified_report_data = generated_report.model_dump(mode="python")
            verified_report_data.update(
                {
                    "scan_id": scan_id,
                    "rulebook_id": rulebook.rulebook_id,
                    "rulebook_version": rulebook.rulebook_version,
                    "page_summary": PageSummary(
                        total_uploaded=len(pages),
                        analyzed_lease_pages=len(valid_pages),
                        digital_text_pages=sum(page.mode == "digital_text" for page in valid_pages),
                        vision_image_pages=sum(page.mode == "vision_image" for page in valid_pages),
                        client_redacted_pages=sum(page.is_client_redacted for page in valid_pages),
                        skipped_pages_count=len(skipped_pages),
                    ),
                    "skipped_pages": skipped_pages,
                    "pii_redactions_applied": redactions_applied,
                }
            )
            generated_report = ScanReport.model_validate(verified_report_data)

            await _emit(
                progress_callback,
                SseVerifyingQuotesEvent(
                    stage="verifying_quotes",
                    message="Verifying finding quotes against extracted text.",
                ),
            )
            verified_report_data = generated_report.model_dump(mode="python")
            verified_report_data["findings"] = await _run_in_thread(
                None,
                verify_quotes,
                generated_report.findings,
                valid_pages,
            )
            verified_report = ScanReport.model_validate(verified_report_data)
            report = post_process_report(
                verified_report,
                valid_page_numbers=valid_page_numbers,
                extracted_pages=pages,
                pii_sanitizer=self._pii_sanitizer,
            )
            await self._report_store.save(report)
            await _emit(
                progress_callback,
                SseDoneEvent.model_validate(report.model_dump(mode="python")),
            )
            return report
        finally:
            _clear_extracted_pages(pages)

    def _sanitize_digital_pages(self, pages: Sequence[ExtractedPage]) -> None:
        """Ensure digital text is scrubbed before either LLM stage sees it."""
        for page in pages:
            if page.mode == "digital_text" and page.text is not None:
                page.text, count = self._pii_sanitizer.scrub_text(page.text)
                page.pii_redactions_count += count


def build_scan_pipeline(
    *,
    environment: Mapping[str, str] | None = None,
    document_extractor: DocumentExtractor | None = None,
    pii_sanitizer: PiiSanitizer | None = None,
    rulebook_registry: RulebookRegistry | None = None,
    llm_client: LlmClient | None = None,
    report_store: ReportStore | None = None,
) -> ScanPipeline:
    """Build the MVP pipeline, choosing the LLM adapter from ``LLM_MODE``."""
    environment_values = dict(os.environ if environment is None else environment)
    sanitizer = pii_sanitizer if pii_sanitizer is not None else IndianRegexPiiSanitizer()
    extractor = (
        document_extractor if document_extractor is not None else HybridPdfImageExtractor(sanitizer)
    )

    selected_llm_client = llm_client
    if selected_llm_client is None:
        mode = environment_values.get("LLM_MODE", "openrouter").strip().lower()
        if mode == "mock":
            selected_llm_client = MockLlmClient(
                stage_delay_seconds=float(environment_values.get("MOCK_LLM_DELAY_SECONDS", "0.0"))
            )
        elif mode == "openrouter":
            resolver = EnvOwnerKeyResolver(
                environment_values,
                llm_mode="openrouter",
            )
            selected_llm_client = OpenRouterLlmClient(resolver)
        else:
            raise LlmConfigurationError("LLM_MODE must be 'mock' or 'openrouter'")

    return ScanPipeline(
        document_extractor=extractor,
        pii_sanitizer=sanitizer,
        rulebook_registry=(
            rulebook_registry if rulebook_registry is not None else InMemoryRulebookRegistry()
        ),
        llm_client=selected_llm_client,
        report_store=report_store if report_store is not None else NoOpReportStore(),
    )


def _build_page_decisions(
    valid_pages: Sequence[ExtractedPage],
    skipped_pages: Sequence[SkippedPage],
) -> list[SsePageDecision]:
    """Build ordered page outcomes using only safe status and fixed reason enums."""
    decisions = [
        SsePageDecision(page_number=page.page_number, outcome="kept", reason=None)
        for page in valid_pages
    ]
    decisions.extend(
        SsePageDecision(
            page_number=page.page_number,
            outcome="skipped",
            reason=page.reason,
        )
        for page in skipped_pages
    )
    return sorted(decisions, key=lambda decision: decision.page_number)


async def _run_in_thread[**P, T](
    cleanup_on_cancel: Callable[[T], None] | None,
    function: Callable[P, T],
    /,
    *args: P.args,
    **kwargs: P.kwargs,
) -> T:
    task = asyncio.create_task(asyncio.to_thread(function, *args, **kwargs))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        try:
            result = await task
        except Exception:
            pass
        else:
            if cleanup_on_cancel is not None:
                cleanup_on_cancel(result)
        raise


def _clear_page_buffers(pages: Sequence[ExtractedPage]) -> None:
    for page in pages:
        page.text = None
        page.image_jpeg_bytes = None
        page.triage_thumb_bytes = None


def _clear_extracted_pages(pages: list[ExtractedPage]) -> None:
    _clear_page_buffers(pages)
    pages.clear()
    gc.collect()


async def _emit(
    callback: ProgressCallback | None,
    payload: SseEventPayload,
) -> None:
    if callback is not None:
        await callback(payload)
