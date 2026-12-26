"""Hybrid digital-text and vision-image document extraction."""

from __future__ import annotations

import gc
from io import BytesIO
from typing import Any, cast

import pdfplumber
import pypdfium2 as pdfium  # type: ignore[import-untyped]

from scanner_core.extraction.image_renderer import (
    normalize_image_for_vision,
    render_pdf_page_to_jpegs,
)
from scanner_core.extraction.pdf_text_tables import (
    compute_text_quality,
    extract_deduped_page_text,
)
from scanner_core.extraction.strikethrough import (
    detect_pdf_annotations,
    detect_strikethrough_vectors,
)
from scanner_core.extraction.validators import (
    InvalidPageOverrideError,
    PageLimitExceededError,
    validate_image_bytes,
    validate_images,
    validate_magic_bytes,
)
from scanner_core.ports import DocumentExtractor, ExtractedPage, PiiSanitizer


class HybridPdfImageExtractor(DocumentExtractor):
    """Extract sanitized text or bounded vision images, one page at a time."""

    def __init__(self, pii_sanitizer: PiiSanitizer) -> None:
        self._pii_sanitizer = pii_sanitizer

    def extract_pdf(
        self,
        pdf_bytes: bytes,
        page_overrides: dict[int, bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        """Extract an in-memory PDF, honoring client-redacted page overrides."""
        if max_pages < 1:
            raise ValueError("max_pages must be at least 1.")
        validate_magic_bytes(pdf_bytes, "pdf")

        pdf_stream = BytesIO(pdf_bytes)
        render_jobs: list[tuple[int, bool, bool]] = []
        extracted_pages: list[ExtractedPage | None] = []
        pdfium_document: pdfium.PdfDocument | None = None
        try:
            with pdfplumber.open(pdf_stream) as pdf:
                page_count = len(pdf.pages)
                if not 1 <= page_count <= max_pages:
                    raise PageLimitExceededError("PDF page count is outside the permitted range.")

                self._validate_overrides(page_overrides, page_count)
                extracted_pages = [None] * page_count

                for page_number in range(1, page_count + 1):
                    override_bytes = page_overrides.get(page_number)
                    if override_bytes is not None:
                        image_jpeg_bytes, triage_thumb_bytes = normalize_image_for_vision(
                            override_bytes
                        )
                        extracted_pages[page_number - 1] = ExtractedPage(
                            page_number=page_number,
                            mode="vision_image",
                            text=None,
                            image_jpeg_bytes=image_jpeg_bytes,
                            triage_thumb_bytes=triage_thumb_bytes,
                            is_client_redacted=True,
                            has_pdf_annotations=False,
                            has_strikethrough_vectors=False,
                            pii_redactions_count=0,
                        )
                        continue

                    page = pdf.pages[page_number - 1]
                    page_for_helpers = cast(Any, page)
                    text = ""
                    try:
                        has_pdf_annotations = detect_pdf_annotations(page_for_helpers)
                        has_strikethrough_vectors = detect_strikethrough_vectors(page_for_helpers)
                        text = extract_deduped_page_text(page_for_helpers)
                        non_ws_len, printable_ratio = compute_text_quality(text)

                        needs_vision = (
                            has_pdf_annotations
                            or has_strikethrough_vectors
                            or non_ws_len < 120
                            or printable_ratio < 0.75
                        )
                        if needs_vision:
                            render_jobs.append(
                                (page_number - 1, has_pdf_annotations, has_strikethrough_vectors)
                            )
                        else:
                            scrubbed_text, redaction_count = self._pii_sanitizer.scrub_text(text)
                            extracted_pages[page_number - 1] = ExtractedPage(
                                page_number=page_number,
                                mode="digital_text",
                                text=scrubbed_text,
                                image_jpeg_bytes=None,
                                triage_thumb_bytes=None,
                                is_client_redacted=False,
                                has_pdf_annotations=has_pdf_annotations,
                                has_strikethrough_vectors=has_strikethrough_vectors,
                                pii_redactions_count=redaction_count,
                            )
                    finally:
                        page.flush_cache()
                        text = ""

            if render_jobs:
                pdfium_document = pdfium.PdfDocument(pdf_bytes)
                for page_index, has_pdf_annotations, has_strikethrough_vectors in render_jobs:
                    image_jpeg_bytes, triage_thumb_bytes = render_pdf_page_to_jpegs(
                        pdfium_document,
                        page_index,
                    )
                    extracted_pages[page_index] = ExtractedPage(
                        page_number=page_index + 1,
                        mode="vision_image",
                        text=None,
                        image_jpeg_bytes=image_jpeg_bytes,
                        triage_thumb_bytes=triage_thumb_bytes,
                        is_client_redacted=False,
                        has_pdf_annotations=has_pdf_annotations,
                        has_strikethrough_vectors=has_strikethrough_vectors,
                        pii_redactions_count=0,
                    )

            # Every entry is assigned either an override, digital result, or render job.
            return [page for page in extracted_pages if page is not None]
        finally:
            try:
                if pdfium_document is not None:
                    pdfium_document.close()
            finally:
                pdf_stream.close()
                gc.collect()

    def extract_images(
        self,
        images: list[bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]:
        """Validate and normalize an ordered set of uploaded page images."""
        validate_images(images, max_pages=max_pages)
        extracted_pages: list[ExtractedPage] = []
        for page_number, image_bytes in enumerate(images, start=1):
            image_jpeg_bytes, triage_thumb_bytes = normalize_image_for_vision(image_bytes)
            extracted_pages.append(
                ExtractedPage(
                    page_number=page_number,
                    mode="vision_image",
                    text=None,
                    image_jpeg_bytes=image_jpeg_bytes,
                    triage_thumb_bytes=triage_thumb_bytes,
                    is_client_redacted=False,
                    has_pdf_annotations=False,
                    has_strikethrough_vectors=False,
                    pii_redactions_count=0,
                )
            )
        return extracted_pages

    @staticmethod
    def _validate_overrides(page_overrides: dict[int, bytes], page_count: int) -> None:
        """Validate one-based page indexes and override image payloads."""
        for page_number, image_bytes in page_overrides.items():
            if (
                isinstance(page_number, bool)
                or not isinstance(page_number, int)
                or not 1 <= page_number <= page_count
            ):
                raise InvalidPageOverrideError("Page override index is outside the PDF page range.")
            validate_image_bytes(image_bytes)
