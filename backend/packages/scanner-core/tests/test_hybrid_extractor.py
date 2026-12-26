from __future__ import annotations

from io import BytesIO
from typing import Any

import pdfplumber
import pypdfium2 as pdfium
import pytest
from PIL import Image
from scanner_core.extraction import hybrid_extractor
from scanner_core.extraction.hybrid_extractor import HybridPdfImageExtractor
from scanner_core.extraction.validators import (
    InvalidFileTypeError,
    InvalidPageOverrideError,
    PageLimitExceededError,
)


class StubSanitizer:
    def scrub_text(self, text: str) -> tuple[str, int]:
        return text.replace("PRIVATE", "[REDACTED]"), int("PRIVATE" in text)

    def scrub_report(self, report: Any) -> tuple[Any, int]:
        return report, 0


class FakePage:
    def __init__(
        self,
        text: str,
        *,
        annotations: bool = False,
        strikethrough: bool = False,
    ) -> None:
        self.text = text
        self.annots = [{}] if annotations else []
        self.strikethrough = strikethrough
        self.height = 100.0
        self.lines: list[dict[str, float]] = []
        self.rects: list[dict[str, float]] = []
        self.flush_count = 0

    def find_tables(self) -> list[object]:
        return []

    def filter(self, _predicate: object) -> FakePage:
        return self

    def extract_text(self, *, layout: bool = False) -> str:
        assert layout is False
        return self.text

    def extract_words(self) -> list[dict[str, object]]:
        return []

    def flush_cache(self) -> None:
        self.flush_count += 1


class ExplodingPage:
    @property
    def annots(self) -> object:
        raise AssertionError("overridden page was inspected")

    def find_tables(self) -> list[object]:
        raise AssertionError("overridden page was inspected")

    def filter(self, _predicate: object) -> object:
        raise AssertionError("overridden page was inspected")

    def extract_words(self) -> list[dict[str, object]]:
        raise AssertionError("overridden page was inspected")

    def flush_cache(self) -> None:
        raise AssertionError("overridden page was inspected")


class TrackingPages:
    def __init__(self, pages: list[object]) -> None:
        self._pages = pages
        self.accessed_indexes: list[int] = []

    def __len__(self) -> int:
        return len(self._pages)

    def __getitem__(self, index: int) -> object:
        self.accessed_indexes.append(index)
        return self._pages[index]


class FakePdf:
    def __init__(self, pages: list[object]) -> None:
        self.pages = TrackingPages(pages)
        self.closed = False

    def __enter__(self) -> FakePdf:
        return self

    def __exit__(self, *_exc_info: object) -> None:
        self.closed = True


def _make_image(image_format: str, color: tuple[int, int, int]) -> bytes:
    output = BytesIO()
    with Image.new("RGB", (8, 6), color=color) as image:
        image.save(output, format=image_format)
    return output.getvalue()


def _make_blank_pdf() -> bytes:
    document = pdfium.PdfDocument.new()
    try:
        page = document.new_page(100, 100)
        page.close()
        output = BytesIO()
        document.save(output)
        return output.getvalue()
    finally:
        document.close()


def _install_pdf(
    monkeypatch: pytest.MonkeyPatch,
    pages: list[object],
) -> FakePdf:
    fake_pdf = FakePdf(pages)
    monkeypatch.setattr(pdfplumber, "open", lambda _stream: fake_pdf)
    return fake_pdf


def _install_pdfium(
    monkeypatch: pytest.MonkeyPatch,
    *,
    fail_on_render: bool = False,
) -> tuple[list[bytes], list[int], list[bool]]:
    opened_bytes: list[bytes] = []
    rendered_indexes: list[int] = []
    closed: list[bool] = []

    class FakePdfiumDocument:
        def __init__(self, pdf_bytes: bytes) -> None:
            opened_bytes.append(pdf_bytes)
            closed.append(False)
            self.document_index = len(closed) - 1

        def close(self) -> None:
            closed[self.document_index] = True

    def render(document: FakePdfiumDocument, page_index: int) -> tuple[bytes, bytes]:
        assert document.document_index == 0
        rendered_indexes.append(page_index)
        if fail_on_render:
            raise RuntimeError("synthetic render failure")
        return b"full-jpeg", b"thumb-jpeg"

    monkeypatch.setattr(hybrid_extractor.pdfium, "PdfDocument", FakePdfiumDocument)
    monkeypatch.setattr(hybrid_extractor, "render_pdf_page_to_jpegs", render)
    return opened_bytes, rendered_indexes, closed


def _digital_text() -> str:
    # Keep the fixture above the extractor's strict <120-character vision gate.
    return "Lease clause " + ("word " * 28)


def test_extract_pdf_routes_all_quality_triggers_and_scrubs_digital_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = [
        FakePage(_digital_text(), annotations=True),
        FakePage(_digital_text(), strikethrough=True),
        FakePage("short"),
        FakePage("é" * 150),
        FakePage(_digital_text() + " PRIVATE"),
    ]
    fake_pdf = _install_pdf(monkeypatch, pages)
    opened_bytes, rendered_indexes, closed = _install_pdfium(monkeypatch)
    monkeypatch.setattr(
        hybrid_extractor,
        "detect_strikethrough_vectors",
        lambda page: isinstance(page, FakePage) and page.strikethrough,
    )

    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_pdf(b"%PDF-test", {})

    assert [page.page_number for page in extracted] == [1, 2, 3, 4, 5]
    assert [page.mode for page in extracted] == [
        "vision_image",
        "vision_image",
        "vision_image",
        "vision_image",
        "digital_text",
    ]
    assert rendered_indexes == [0, 1, 2, 3]
    assert opened_bytes == [b"%PDF-test"]
    assert closed == [True]
    assert fake_pdf.closed
    assert [page.flush_count for page in pages] == [1, 1, 1, 1, 1]
    assert extracted[0].has_pdf_annotations
    assert extracted[1].has_strikethrough_vectors
    assert extracted[4].text == _digital_text() + " [REDACTED]"
    assert extracted[4].pii_redactions_count == 1
    assert extracted[4].image_jpeg_bytes is None


def test_override_bypasses_pdf_page_inspection_and_pdfium_rendering(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_pdf = _install_pdf(monkeypatch, [ExplodingPage()])
    opened_bytes, rendered_indexes, closed = _install_pdfium(monkeypatch)
    override = _make_image("PNG", (0, 0, 0))

    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_pdf(
        b"%PDF-test",
        {1: override},
    )

    assert fake_pdf.pages.accessed_indexes == []
    assert extracted[0].mode == "vision_image"
    assert extracted[0].is_client_redacted
    assert extracted[0].image_jpeg_bytes is not None
    assert extracted[0].image_jpeg_bytes.startswith(b"\xff\xd8\xff")
    assert extracted[0].triage_thumb_bytes is not None
    assert extracted[0].triage_thumb_bytes.startswith(b"\xff\xd8\xff")
    assert opened_bytes == []
    assert rendered_indexes == []
    assert closed == []


def test_extract_pdf_does_not_open_pdfium_when_every_page_is_digital(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = [FakePage(_digital_text()), FakePage(_digital_text())]
    _install_pdf(monkeypatch, pages)
    opened_bytes, rendered_indexes, closed = _install_pdfium(monkeypatch)

    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_pdf(b"%PDF-test", {})

    assert [page.mode for page in extracted] == ["digital_text", "digital_text"]
    assert opened_bytes == []
    assert rendered_indexes == []
    assert closed == []


def test_extract_pdf_renders_synthetic_pdf_with_real_pdf_libraries() -> None:
    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_pdf(_make_blank_pdf(), {})

    assert len(extracted) == 1
    assert extracted[0].page_number == 1
    assert extracted[0].mode == "vision_image"
    assert extracted[0].image_jpeg_bytes is not None
    assert extracted[0].image_jpeg_bytes.startswith(b"\xff\xd8\xff")
    assert extracted[0].triage_thumb_bytes is not None
    assert extracted[0].triage_thumb_bytes.startswith(b"\xff\xd8\xff")


def test_extract_pdf_closes_pdfium_document_when_rendering_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_pdf = _install_pdf(monkeypatch, [FakePage("short")])
    _opened_bytes, _rendered_indexes, closed = _install_pdfium(
        monkeypatch,
        fail_on_render=True,
    )

    with pytest.raises(RuntimeError, match="synthetic render failure"):
        HybridPdfImageExtractor(StubSanitizer()).extract_pdf(b"%PDF-test", {})

    assert fake_pdf.closed
    assert closed == [True]


def test_extract_pdf_rejects_invalid_overrides_and_page_count(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install_pdf(monkeypatch, [FakePage(_digital_text())])
    extractor = HybridPdfImageExtractor(StubSanitizer())

    with pytest.raises(InvalidPageOverrideError):
        extractor.extract_pdf(b"%PDF-test", {0: _make_image("JPEG", (0, 0, 0))})
    with pytest.raises(ValueError):
        extractor.extract_pdf(b"%PDF-test", {}, max_pages=0)


def test_extract_pdf_rejects_non_pdf_magic_bytes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install_pdf(monkeypatch, [FakePage(_digital_text())])

    with pytest.raises(InvalidFileTypeError):
        HybridPdfImageExtractor(StubSanitizer()).extract_pdf(b"not pdf", {})


def test_extract_images_validates_and_preserves_upload_order() -> None:
    images = [
        _make_image("PNG", (0, 0, 0)),
        _make_image("JPEG", (255, 255, 255)),
    ]

    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_images(images)

    assert [page.page_number for page in extracted] == [1, 2]
    assert all(page.mode == "vision_image" for page in extracted)
    assert all(not page.is_client_redacted for page in extracted)
    assert all(page.text is None for page in extracted)
    assert all(page.image_jpeg_bytes.startswith(b"\xff\xd8\xff") for page in extracted)
    assert all(page.triage_thumb_bytes.startswith(b"\xff\xd8\xff") for page in extracted)


def test_extract_images_rejects_empty_oversized_and_invalid_uploads() -> None:
    extractor = HybridPdfImageExtractor(StubSanitizer())
    valid_image = _make_image("JPEG", (10, 20, 30))

    with pytest.raises(PageLimitExceededError):
        extractor.extract_images([])
    with pytest.raises(PageLimitExceededError):
        extractor.extract_images([valid_image, valid_image], max_pages=1)
    with pytest.raises(InvalidFileTypeError):
        extractor.extract_images([b"not an image"])


def test_extractor_structurally_conforms_to_document_extractor_protocol() -> None:
    extractor = HybridPdfImageExtractor(StubSanitizer())
    assert callable(extractor.extract_pdf)
    assert callable(extractor.extract_images)
