"""In-memory image normalization and single-page PDF rendering."""

from __future__ import annotations

from io import BytesIO

import pypdfium2 as pdfium  # type: ignore[import-untyped]
from PIL import Image, ImageOps

_FULL_RES_MAX_EDGE = 1600
_TRIAGE_MAX_EDGE = 512
_PDF_RENDER_SCALE = 150 / 72
_RESAMPLE_FILTER = Image.Resampling.LANCZOS


def _save_jpeg(image: Image.Image, *, quality: int) -> bytes:
    output = BytesIO()
    try:
        image.save(output, format="JPEG", quality=quality)
        return output.getvalue()
    finally:
        output.close()


def _encode_image_pair(image: Image.Image) -> tuple[bytes, bytes]:
    """Encode a source image as full-resolution and triage JPEGs."""
    rgb_image: Image.Image | None = None
    triage_image: Image.Image | None = None
    try:
        rgb_image = image.convert("RGB")
        rgb_image.thumbnail(
            (_FULL_RES_MAX_EDGE, _FULL_RES_MAX_EDGE),
            resample=_RESAMPLE_FILTER,
        )
        image_jpeg_bytes = _save_jpeg(rgb_image, quality=85)

        triage_image = rgb_image.copy()
        triage_image.thumbnail(
            (_TRIAGE_MAX_EDGE, _TRIAGE_MAX_EDGE),
            resample=_RESAMPLE_FILTER,
        )
        triage_thumb_bytes = _save_jpeg(triage_image, quality=70)
        return image_jpeg_bytes, triage_thumb_bytes
    finally:
        if triage_image is not None:
            triage_image.close()
        if rgb_image is not None:
            rgb_image.close()


def normalize_image_for_vision(raw_bytes: bytes) -> tuple[bytes, bytes]:
    """Normalize an uploaded image and return full-res and triage JPEG bytes."""
    image_stream = BytesIO(raw_bytes)
    source_image: Image.Image | None = None
    oriented_image: Image.Image | None = None
    try:
        source_image = Image.open(image_stream)
        oriented_image = ImageOps.exif_transpose(source_image)
        return _encode_image_pair(oriented_image)
    finally:
        if oriented_image is not None:
            oriented_image.close()
        if source_image is not None:
            source_image.close()
        image_stream.close()


def render_pdf_page_to_jpegs(
    pdf_doc: pdfium.PdfDocument,
    page_index: int,
) -> tuple[bytes, bytes]:
    """Render one PDF page at 150 DPI and return two bounded JPEG encodings."""
    page = None
    bitmap = None
    pil_image: Image.Image | None = None
    try:
        page = pdf_doc[page_index]
        bitmap = page.render(scale=_PDF_RENDER_SCALE)
        pil_image = bitmap.to_pil()
        return _encode_image_pair(pil_image)
    finally:
        if pil_image is not None:
            pil_image.close()
        if bitmap is not None:
            bitmap.close()
        if page is not None:
            page.close()
