from __future__ import annotations

import struct
import zlib
from io import BytesIO

import pypdfium2 as pdfium
import pytest
from PIL import Image
from scanner_core.extraction import validators
from scanner_core.extraction.validators import (
    CorruptDocumentError,
    EncryptedPdfError,
    InvalidFileTypeError,
    InvalidPageOverrideError,
    PageLimitExceededError,
    PixelBombError,
    validate_image_bytes,
    validate_images,
    validate_magic_bytes,
    validate_page_overrides,
    validate_pdf_bytes,
)


def _make_pdf(page_count: int) -> bytes:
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


def _make_image(image_format: str, size: tuple[int, int] = (2, 2)) -> bytes:
    output = BytesIO()
    with Image.new("RGB", size, color=(10, 20, 30)) as image:
        image.save(output, format=image_format)
    return output.getvalue()


def _make_large_png_header(width: int, height: int) -> bytes:
    def chunk(chunk_type: bytes, payload: bytes) -> bytes:
        checksum = zlib.crc32(chunk_type + payload)
        return (
            struct.pack(">I", len(payload))
            + chunk_type
            + payload
            + struct.pack(">I", checksum)
        )

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", b"")
        + chunk(b"IEND", b"")
    )


def test_validate_magic_bytes_accepts_supported_signatures_and_rejects_mismatch() -> None:
    assert validate_magic_bytes(b"%PDF-1.7", "pdf") == "pdf"
    assert validate_magic_bytes(b"\xff\xd8\xffrest", "image") == "jpeg"
    assert validate_magic_bytes(b"\x89PNG\r\n\x1a\nrest", "image") == "png"

    with pytest.raises(InvalidFileTypeError):
        validate_magic_bytes(b"%PDF-1.7", "image")
    with pytest.raises(InvalidFileTypeError):
        validate_magic_bytes(b"GIF89a", "image")


def test_validate_pdf_bytes_checks_structure_and_page_limits() -> None:
    pdf_bytes = _make_pdf(2)

    assert validate_pdf_bytes(pdf_bytes, max_pages=2) == 2
    assert validate_pdf_bytes(_make_pdf(1)) == 1

    with pytest.raises(PageLimitExceededError):
        validate_pdf_bytes(_make_pdf(16))
    with pytest.raises(PageLimitExceededError):
        validate_pdf_bytes(pdf_bytes, max_pages=1)
    with pytest.raises(PageLimitExceededError):
        validate_pdf_bytes(_make_pdf(0))
    with pytest.raises(CorruptDocumentError):
        validate_pdf_bytes(b"%PDF-not-a-valid-document")
    with pytest.raises(InvalidFileTypeError):
        validate_pdf_bytes(b"not a PDF")


def test_validate_pdf_bytes_maps_password_error_to_encrypted_domain_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def raise_password_error(_source: BytesIO) -> None:
        raise pdfium.PdfiumError(
            "password required",
            err_code=pdfium.raw.FPDF_ERR_PASSWORD,
        )

    monkeypatch.setattr(validators.pdfium, "PdfDocument", raise_password_error)

    with pytest.raises(EncryptedPdfError):
        validate_pdf_bytes(b"%PDF-synthetic")


def test_validate_image_bytes_accepts_jpeg_and_png_and_rejects_corruption() -> None:
    assert validate_image_bytes(_make_image("JPEG")) == "jpeg"
    assert validate_image_bytes(_make_image("PNG")) == "png"

    with pytest.raises(CorruptDocumentError):
        validate_image_bytes(b"\xff\xd8\xffnot-a-complete-jpeg")
    with pytest.raises(InvalidFileTypeError):
        validate_image_bytes(b"%PDF-1.7")


def test_validate_image_bytes_rejects_pixel_bombs_before_decode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with pytest.raises(PixelBombError):
        validate_image_bytes(_make_image("PNG", size=(100, 100)), max_pixels=1_000)

    # Force Pillow's built-in warning threshold low to exercise the warning-to-domain-error path
    # without constructing or decoding a large pixel buffer.
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 1_000_000)
    oversized_png = _make_large_png_header(1_500, 1_000)
    with pytest.raises(PixelBombError):
        validate_image_bytes(oversized_png)


def test_validate_page_overrides_checks_syntax_bounds_and_image_content() -> None:
    png = _make_image("PNG")
    jpeg = _make_image("JPEG")
    validate_page_overrides(
        {"override_page_1": jpeg, "override_page_2": png},
        page_count=2,
    )

    for overrides in (
        {"override_page_zero": png},
        {"override_page_0": png},
        {"override_page_3": png},
        {"override_page_" + "9" * 5_000: png},
        {"override_page_1": b"not an image"},
    ):
        with pytest.raises(InvalidPageOverrideError):
            validate_page_overrides(overrides, page_count=2)


def test_validate_images_enforces_nonempty_page_limit_and_payload_validity() -> None:
    jpeg = _make_image("JPEG")
    assert validate_images([jpeg]) is None

    with pytest.raises(PageLimitExceededError):
        validate_images([], max_pages=15)
    with pytest.raises(PageLimitExceededError):
        validate_images([jpeg, jpeg], max_pages=1)
    with pytest.raises(PageLimitExceededError):
        validate_images([jpeg] * 16)
    with pytest.raises(InvalidFileTypeError):
        validate_images([b"%PDF-1.7"])
