from __future__ import annotations

from collections.abc import Callable, Mapping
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
        self.lines: list[dict[str, float]] = (
            [{"x0": 10.0, "x1": 40.0, "y0": 50.0, "y1": 50.0, "width": 30.0}]
            if strikethrough
            else []
        )
        self.rects: list[dict[str, float]] = []
        self._words: list[dict[str, object]] = (
            [{"text": "Rent", "x0": 10.0, "x1": 40.0, "top": 40.0, "bottom": 60.0}]
            if strikethrough
            else []
        )
        self.flush_count = 0

    def find_tables(self) -> list[object]:
        return []

    def filter(self, _predicate: object) -> FakePage:
        return self

    def extract_text(self, *, layout: bool = False) -> str:
        assert layout is False
        return self.text

    def extract_words(self) -> list[dict[str, object]]:
        return self._words

    def flush_cache(self) -> None:
        self.flush_count += 1


class FakeTable:
    def __init__(
        self,
        bbox: tuple[float, float, float, float],
        rows: list[list[str | None]],
    ) -> None:
        self.bbox = bbox
        self._rows = rows

    def extract(self) -> list[list[str | None]]:
        return self._rows


class FakeFilteredPage:
    def __init__(self, objects: list[dict[str, object]]) -> None:
        self.objects = objects

    def extract_text(self, *, layout: bool = False) -> str | None:
        assert layout is False
        text = [obj["text"] for obj in self.objects if isinstance(obj.get("text"), str)]
        return " ".join(str(item) for item in text) or None


class FakeTablePage(FakePage):
    def __init__(
        self,
        tables: list[FakeTable],
        objects: list[dict[str, object]],
    ) -> None:
        super().__init__("")
        self.tables = tables
        self.objects = objects
        self.prose_objects: list[dict[str, object]] = []

    def find_tables(self) -> list[FakeTable]:
        return self.tables

    def filter(
        self,
        predicate: Callable[[Mapping[str, object]], bool],
    ) -> FakeFilteredPage:
        self.prose_objects = [obj for obj in self.objects if predicate(obj)]
        return FakeFilteredPage(self.prose_objects)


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


def _make_image(
    image_format: str,
    color: tuple[int, int, int],
    size: tuple[int, int] = (8, 6),
) -> bytes:
    output = BytesIO()
    with Image.new("RGB", size, color=color) as image:
        image.save(output, format=image_format)
    return output.getvalue()


def _make_blank_pdf(page_count: int = 1) -> bytes:
    document = pdfium.PdfDocument.new()
    try:
        for _ in range(page_count):
            page = document.new_page(100, 100)
            page.close()
        output = BytesIO()
        document.save(output)
        return output.getvalue()
    finally:
        document.close()


def _positioned_object(
    text: str,
    bbox: tuple[float, float, float, float],
) -> dict[str, object]:
    x0, top, x1, bottom = bbox
    return {"text": text, "x0": x0, "top": top, "x1": x1, "bottom": bottom}


def _read_jpeg_size_and_center_color(
    image_bytes: bytes,
) -> tuple[tuple[int, int], tuple[int, int, int]]:
    with Image.open(BytesIO(image_bytes)) as image:
        assert image.format == "JPEG"
        rgb_image = image.convert("RGB")
        try:
            pixel = rgb_image.getpixel((rgb_image.width // 2, rgb_image.height // 2))
            return image.size, (int(pixel[0]), int(pixel[1]), int(pixel[2]))
        finally:
            rgb_image.close()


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


def test_extract_pdf_routes_mixed_synthetic_pages_and_dedupes_tables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    table_bbox = (100.0, 100.0, 300.0, 180.0)
    table_page = FakeTablePage(
        tables=[FakeTable(table_bbox, [["Clause", "Value"], ["PRIVATE_RENT", "₹12,000"]])],
        objects=[
            _positioned_object(_digital_text(), (10.0, 10.0, 90.0, 20.0)),
            _positioned_object("PRIVATE_RENT", (120.0, 120.0, 180.0, 130.0)),
        ],
    )
    pages = [
        table_page,
        FakePage(_digital_text(), annotations=True),
        FakePage(_digital_text(), strikethrough=True),
        FakePage("short"),
        FakePage("é" * 150),
    ]
    fake_pdf = _install_pdf(monkeypatch, pages)
    pdf_bytes = _make_blank_pdf(page_count=len(pages))
    opened_bytes, rendered_indexes, closed = _install_pdfium(monkeypatch)

    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_pdf(pdf_bytes, {})

    assert [page.page_number for page in extracted] == [1, 2, 3, 4, 5]
    assert [page.mode for page in extracted] == [
        "digital_text",
        "vision_image",
        "vision_image",
        "vision_image",
        "vision_image",
    ]
    assert rendered_indexes == [1, 2, 3, 4]
    assert opened_bytes == [pdf_bytes]
    assert closed == [True]
    assert fake_pdf.closed
    assert [page.flush_count for page in pages] == [1, 1, 1, 1, 1]

    digital_page = extracted[0]
    assert digital_page.text is not None
    assert _digital_text() in digital_page.text
    assert "| Clause | Value |" in digital_page.text
    assert digital_page.text.count("[REDACTED]_RENT") == 1
    assert "PRIVATE_RENT" not in digital_page.text
    assert digital_page.pii_redactions_count == 1
    assert digital_page.image_jpeg_bytes is None

    assert extracted[1].has_pdf_annotations
    assert extracted[2].has_strikethrough_vectors
    assert extracted[3].text is None
    assert extracted[4].text is None


def test_override_bypasses_inspection_and_preserves_digital_siblings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = [FakePage(_digital_text()), ExplodingPage(), FakePage(_digital_text())]
    pdf_bytes = _make_blank_pdf(page_count=3)
    fake_pdf = _install_pdf(monkeypatch, pages)
    opened_bytes, rendered_indexes, closed = _install_pdfium(monkeypatch)
    override = _make_image("PNG", (0, 0, 0))

    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_pdf(
        pdf_bytes,
        {2: override},
    )

    assert fake_pdf.pages.accessed_indexes == [0, 2]
    assert [page.mode for page in extracted] == [
        "digital_text",
        "vision_image",
        "digital_text",
    ]
    assert extracted[1].is_client_redacted
    assert extracted[1].image_jpeg_bytes is not None
    assert extracted[1].image_jpeg_bytes.startswith(b"\xff\xd8\xff")
    assert extracted[1].triage_thumb_bytes is not None
    assert extracted[1].triage_thumb_bytes.startswith(b"\xff\xd8\xff")
    assert [pages[0].flush_count, pages[2].flush_count] == [1, 1]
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


def test_extract_images_preserves_mixed_format_order_and_bounds_outputs() -> None:
    images = [
        _make_image("PNG", (250, 20, 20), size=(1800, 1200)),
        _make_image("JPEG", (20, 20, 250), size=(900, 1800)),
    ]

    extracted = HybridPdfImageExtractor(StubSanitizer()).extract_images(images)

    assert [page.page_number for page in extracted] == [1, 2]
    assert all(page.mode == "vision_image" for page in extracted)
    assert all(not page.is_client_redacted for page in extracted)
    assert all(page.text is None for page in extracted)

    full_res_colors: list[tuple[int, int, int]] = []
    for page in extracted:
        full_res_bytes = page.image_jpeg_bytes
        triage_bytes = page.triage_thumb_bytes
        assert full_res_bytes is not None and full_res_bytes.startswith(b"\xff\xd8\xff")
        assert triage_bytes is not None and triage_bytes.startswith(b"\xff\xd8\xff")

        full_size, center_color = _read_jpeg_size_and_center_color(full_res_bytes)
        triage_size, _ = _read_jpeg_size_and_center_color(triage_bytes)
        assert max(full_size) <= 1600
        assert max(triage_size) <= 512
        full_res_colors.append(center_color)

    assert full_res_colors[0][0] > full_res_colors[0][2]
    assert full_res_colors[1][2] > full_res_colors[1][0]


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
