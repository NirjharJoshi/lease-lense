"""In-memory upload validation for PDF and image documents."""

from __future__ import annotations

import re
import warnings
from collections.abc import Mapping, Sequence
from io import BytesIO
from threading import RLock
from typing import Literal

import pypdfium2 as pdfium  # type: ignore[import-untyped]
from PIL import Image, UnidentifiedImageError

FileType = Literal["pdf", "jpeg", "png"]
ExpectedFileType = Literal["pdf", "image", "jpeg", "png"]

DEFAULT_MAX_PAGES = 15
DEFAULT_MAX_IMAGE_PIXELS = 40_000_000

_OVERRIDE_KEY_PATTERN = re.compile(r"override_page_([0-9]+)\Z")
_PILLOW_WARNING_LOCK = RLock()


class DocumentValidationError(ValueError):
    """Base class for safe, transport-agnostic document validation failures."""


class InvalidFileTypeError(DocumentValidationError):
    """The upload's declared/expected file type does not match its content."""


class EncryptedPdfError(DocumentValidationError):
    """The PDF requires a password or uses an unsupported security handler."""


class PageLimitExceededError(DocumentValidationError):
    """The upload has no pages or exceeds the configured page limit."""


class InvalidPageOverrideError(DocumentValidationError):
    """A PDF page override key, index, or payload is invalid."""


class CorruptDocumentError(DocumentValidationError):
    """The upload has a supported signature but cannot be parsed safely."""


class PixelBombError(DocumentValidationError):
    """The image dimensions exceed the configured decompression bound."""


def validate_magic_bytes(data: bytes, expected_type: ExpectedFileType) -> FileType:
    """Validate a supported upload signature and return its actual file type."""
    if not isinstance(data, bytes):
        raise InvalidFileTypeError("Upload content must be bytes.")

    if data.startswith(b"%PDF-"):
        actual_type: FileType = "pdf"
    elif data.startswith(b"\xff\xd8\xff"):
        actual_type = "jpeg"
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        actual_type = "png"
    else:
        raise InvalidFileTypeError("Upload content has an unsupported file signature.")

    if expected_type == "image":
        matches_expected = actual_type in ("jpeg", "png")
    else:
        matches_expected = actual_type == expected_type

    if not matches_expected:
        raise InvalidFileTypeError("Upload content does not match the expected file type.")

    return actual_type


def validate_pdf_bytes(pdf_bytes: bytes, *, max_pages: int = DEFAULT_MAX_PAGES) -> int:
    """Validate PDF signature, structure, encryption, and page count in memory."""
    validate_magic_bytes(pdf_bytes, "pdf")
    if max_pages < 1:
        raise ValueError("max_pages must be at least 1.")

    stream = BytesIO(pdf_bytes)
    document = None
    try:
        try:
            document = pdfium.PdfDocument(stream)
            page_count = len(document)
        except pdfium.PdfiumError as exc:
            error_code = getattr(exc, "err_code", None)
            if error_code == pdfium.raw.FPDF_ERR_SUCCESS:
                raise PageLimitExceededError("PDF must contain at least one page.") from None
            if error_code in {
                pdfium.raw.FPDF_ERR_PASSWORD,
                pdfium.raw.FPDF_ERR_SECURITY,
            }:
                raise EncryptedPdfError("PDF is encrypted or password-protected.") from None
            raise CorruptDocumentError("PDF content could not be parsed.") from None
        except (OSError, TypeError, ValueError):
            raise CorruptDocumentError("PDF content could not be parsed.") from None
    finally:
        try:
            if document is not None:
                document.close()
        finally:
            stream.close()

    if not 1 <= page_count <= max_pages:
        raise PageLimitExceededError("PDF page count is outside the permitted range.")
    return page_count


def validate_image_bytes(
    image_bytes: bytes,
    *,
    max_pixels: int = DEFAULT_MAX_IMAGE_PIXELS,
) -> FileType:
    """Validate image signature and dimensions without decoding pixel data."""
    image_type = validate_magic_bytes(image_bytes, "image")
    if max_pixels < 1:
        raise ValueError("max_pixels must be at least 1.")

    try:
        # Pillow implements its decompression-bomb warning filter process-wide. Serialize this
        # small header/verification section so concurrent scan threads do not race on that filter.
        with _PILLOW_WARNING_LOCK, warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(image_bytes)) as image:
                pillow_type = image.format
                if pillow_type != image_type.upper():
                    raise InvalidFileTypeError("Image signature does not match its encoded format.")

                width, height = image.size
                if width < 1 or height < 1:
                    raise CorruptDocumentError("Image dimensions are invalid.")
                if width * height > max_pixels:
                    raise PixelBombError("Image dimensions exceed the permitted pixel count.")

                # verify() checks file integrity without materializing the decoded pixel buffer.
                image.verify()
    except PixelBombError:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise PixelBombError("Image dimensions exceed Pillow's decompression bound.") from None
    except InvalidFileTypeError:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
        raise CorruptDocumentError("Image content could not be parsed.") from None

    return image_type


def validate_page_overrides(page_overrides: Mapping[str, bytes], *, page_count: int) -> None:
    """Validate one-based override keys and their JPEG/PNG payloads."""
    if page_count < 1:
        raise PageLimitExceededError("PDF page count is outside the permitted range.")

    seen_pages: set[int] = set()
    for key, image_bytes in page_overrides.items():
        match = _OVERRIDE_KEY_PATTERN.fullmatch(key) if isinstance(key, str) else None
        if match is None:
            raise InvalidPageOverrideError("Page override key is malformed.")

        page_number_text = match.group(1).lstrip("0")
        if not page_number_text or len(page_number_text) > len(str(page_count)):
            raise InvalidPageOverrideError("Page override index is invalid.")
        page_number = int(page_number_text)
        if page_number > page_count or page_number in seen_pages:
            raise InvalidPageOverrideError("Page override index is invalid.")
        seen_pages.add(page_number)

        try:
            validate_image_bytes(image_bytes)
        except DocumentValidationError:
            raise InvalidPageOverrideError(
                "Page override must contain a valid JPEG or PNG."
            ) from None


def validate_images(
    images: Sequence[bytes],
    *,
    max_pages: int = DEFAULT_MAX_PAGES,
    max_pixels: int = DEFAULT_MAX_IMAGE_PIXELS,
) -> None:
    """Validate an ordered photo upload and enforce its page and pixel limits."""
    if max_pages < 1:
        raise ValueError("max_pages must be at least 1.")
    if not 1 <= len(images) <= max_pages:
        raise PageLimitExceededError("Image page count is outside the permitted range.")

    for image_bytes in images:
        validate_image_bytes(image_bytes, max_pixels=max_pixels)
