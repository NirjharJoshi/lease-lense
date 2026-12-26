from __future__ import annotations

from io import BytesIO
from typing import Any, cast

import pypdfium2 as pdfium
from PIL import Image
from scanner_core.extraction.image_renderer import (
    normalize_image_for_vision,
    render_pdf_page_to_jpegs,
)


def _read_jpeg_size(jpeg_bytes: bytes) -> tuple[int, int]:
    with Image.open(BytesIO(jpeg_bytes)) as image:
        assert image.format == "JPEG"
        return image.size


def _make_pdf_page(width: float, height: float) -> bytes:
    document = pdfium.PdfDocument.new()
    try:
        page = document.new_page(width, height)
        page.close()
        output = BytesIO()
        document.save(output)
        return output.getvalue()
    finally:
        document.close()


def test_normalize_image_transposes_exif_and_bounds_both_jpegs() -> None:
    source = Image.new("RGB", (2000, 1000), color=(20, 40, 60))
    exif = source.getexif()
    exif[274] = 6  # Rotate 90 degrees clockwise when displayed.
    raw_image = BytesIO()
    try:
        source.save(raw_image, format="JPEG", quality=95, exif=exif)
    finally:
        source.close()
        raw_image.seek(0)

    image_jpeg_bytes, triage_thumb_bytes = normalize_image_for_vision(raw_image.getvalue())

    assert image_jpeg_bytes.startswith(b"\xff\xd8\xff")
    assert triage_thumb_bytes.startswith(b"\xff\xd8\xff")
    assert _read_jpeg_size(image_jpeg_bytes) == (800, 1600)
    assert _read_jpeg_size(triage_thumb_bytes) == (256, 512)
    raw_image.close()


def test_render_pdf_page_returns_150_dpi_jpegs_with_bounded_dimensions() -> None:
    document = pdfium.PdfDocument(_make_pdf_page(1000, 500))
    try:
        image_jpeg_bytes, triage_thumb_bytes = render_pdf_page_to_jpegs(document, 0)
    finally:
        document.close()

    assert image_jpeg_bytes.startswith(b"\xff\xd8\xff")
    assert triage_thumb_bytes.startswith(b"\xff\xd8\xff")
    assert _read_jpeg_size(image_jpeg_bytes) == (1600, 800)
    width, height = _read_jpeg_size(triage_thumb_bytes)
    assert max(width, height) <= 512


def test_render_pdf_page_closes_page_bitmap_and_pil_image() -> None:
    source_image = Image.new("RGB", (800, 400), color=(90, 80, 70))
    image_was_closed = False
    original_close = Image.Image.close

    def track_close(image: Image.Image) -> None:
        nonlocal image_was_closed
        if image is source_image:
            image_was_closed = True
        original_close(image)

    class FakeBitmap:
        closed = False

        def to_pil(self) -> Image.Image:
            return source_image

        def close(self) -> None:
            self.closed = True

    class FakePage:
        closed = False

        def render(self, *, scale: float) -> FakeBitmap:
            assert scale == 150 / 72
            return bitmap

        def close(self) -> None:
            self.closed = True

    class FakePdfDocument:
        def __getitem__(self, page_index: int) -> FakePage:
            assert page_index == 3
            return page

    bitmap = FakeBitmap()
    page = FakePage()

    # Track closure of the PIL object returned by the fake bitmap.
    Image.Image.close = track_close
    try:
        render_pdf_page_to_jpegs(cast(Any, FakePdfDocument()), 3)
    finally:
        Image.Image.close = original_close

    assert page.closed
    assert bitmap.closed
    assert image_was_closed
