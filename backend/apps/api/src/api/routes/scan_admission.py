"""RAM-only multipart parsing and synchronous scan admission checks."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, Literal

from fastapi import Request
from python_multipart import MultipartParser
from python_multipart.exceptions import FormParserError, MultipartParseError
from python_multipart.multipart import parse_options_header
from scanner_core.extraction.validators import (
    CorruptDocumentError,
    DocumentValidationError,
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
from scanner_core.rulebooks import UnknownRulebookError

from api.errors import ApiHttpError, HttpErrorCode
from api.security.ip_hash import extract_and_hash_client_ip

_DEFAULT_RULEBOOK_ID = "in_residential_11m_v1"
_MAX_PAGES = 15
_MAX_MULTIPART_PARTS = 32
_ALLOWED_TEXT_FIELDS = frozenset({"turnstile_token", "upload_mode", "rulebook_id"})
_ALLOWED_UPLOAD_FIELDS = frozenset({"file", "files"})
_ALLOWED_IMAGE_EXTENSIONS = frozenset({"jpg", "jpeg", "png"})
_INVALID_REQUEST_MESSAGE = "The scan request is invalid."
_UNSUPPORTED_MEDIA_MESSAGE = "The uploaded file type is not supported."
_PAGE_LIMIT_MESSAGE = "The uploaded document exceeds the page or image limits."


@dataclass(slots=True)
class _MultipartPart:
    """One multipart part retained only in process memory."""

    name: str
    is_file: bool
    filename_extension: str | None
    data: bytearray = field(default_factory=bytearray)


@dataclass(slots=True)
class ValidatedScanRequest:
    """Validated scan inputs whose upload references can be explicitly released."""

    upload_mode: Literal["pdf", "images"]
    rulebook_id: str
    file: bytes | None
    files: list[bytes]
    page_overrides: dict[str, bytes]
    page_count: int

    def clear_buffers(self) -> None:
        """Release retained references to every uploaded binary part."""
        self.file = None
        self.files.clear()
        self.page_overrides.clear()


class _MalformedMultipart(ValueError):
    """Internal signal for multipart syntax or header failures."""


async def parse_and_validate_scan_request(request: Request) -> ValidatedScanRequest:
    """Parse and validate a scan request before any SSE response is opened.

    Multipart callbacks append directly to in-memory bytearrays. This deliberately
    avoids Starlette's UploadFile/temporary-file spooling behavior.
    """
    settings = request.app.state.settings
    parts = await _parse_multipart_parts(request, settings.max_upload_bytes)
    values: (
        tuple[
            Literal["pdf", "images"],
            str,
            str,
            bytes | None,
            list[bytes],
            dict[str, bytes],
        ]
        | None
    ) = None
    file_bytes: bytes | None = None
    image_bytes: list[bytes] = []
    override_bytes: dict[str, bytes] = {}
    token: str | None = None
    try:
        values = _collect_fields(parts)
        upload_mode, rulebook_id, token, file_bytes, image_bytes, override_bytes = values

        try:
            request.app.state.rulebook_registry.get(rulebook_id)
        except UnknownRulebookError:
            raise _invalid_request() from None

        await request.app.state.turnstile_verifier.verify(token)

        page_count = await _validate_uploads(
            upload_mode=upload_mode,
            file_bytes=file_bytes,
            image_bytes=image_bytes,
            override_bytes=override_bytes,
        )

        client_host = request.client.host if request.client is not None else None
        try:
            ip_hash = extract_and_hash_client_ip(
                request.headers,
                client_host,
                settings.ip_hash_salt,
            )
        except ValueError:
            raise _invalid_request() from None

        rate_result = await request.app.state.rate_limiter.check_and_increment(ip_hash)
        if not rate_result.allowed:
            raise ApiHttpError(
                HttpErrorCode.RATE_LIMIT_EXCEEDED,
                "Daily scan limit reached. Please try again later.",
                retry_after_seconds=rate_result.retry_after_seconds,
            )

        return ValidatedScanRequest(
            upload_mode=upload_mode,
            rulebook_id=rulebook_id,
            file=file_bytes,
            files=list(image_bytes),
            page_overrides=dict(override_bytes),
            page_count=page_count,
        )
    finally:
        for part in parts:
            part.data.clear()
        parts.clear()
        values = None
        file_bytes = None
        token = None
        image_bytes.clear()
        override_bytes.clear()


async def _parse_multipart_parts(
    request: Request,
    max_body_bytes: int,
) -> list[_MultipartPart]:
    raw_content_type = request.headers.get("content-type")
    media_type, content_type_options = parse_options_header(raw_content_type)
    if media_type.lower() != b"multipart/form-data":
        raise ApiHttpError(
            HttpErrorCode.UNSUPPORTED_MEDIA_TYPE,
            "A multipart form upload is required.",
        )
    boundary = content_type_options.get(b"boundary")
    if not boundary:
        raise _invalid_request()

    parts: list[_MultipartPart] = []
    current_part: _MultipartPart | None = None
    headers: dict[bytes, bytes] = {}
    header_name = bytearray()
    header_value = bytearray()
    part_count = 0
    total_bytes = 0
    parser_finished = False

    def on_part_begin() -> None:
        nonlocal current_part, headers
        current_part = None
        headers = {}

    def on_header_begin() -> None:
        header_name.clear()
        header_value.clear()

    def on_header_field(data: bytes, start: int, end: int) -> None:
        header_name.extend(data[start:end])

    def on_header_value(data: bytes, start: int, end: int) -> None:
        header_value.extend(data[start:end])

    def on_header_end() -> None:
        key = bytes(header_name).strip().lower()
        if not key or key in headers:
            raise _MalformedMultipart
        headers[key] = bytes(header_value).strip()

    def on_headers_finished() -> None:
        nonlocal current_part, part_count
        disposition, options = parse_options_header(headers.get(b"content-disposition"))
        raw_name = options.get(b"name")
        if disposition.lower() != b"form-data" or raw_name is None:
            raise _MalformedMultipart
        try:
            name = raw_name.decode("utf-8")
            raw_filename = options.get(b"filename")
            filename = raw_filename.decode("utf-8") if raw_filename is not None else None
        except UnicodeDecodeError:
            raise _MalformedMultipart from None
        if not name or "\x00" in name or (filename is not None and "\x00" in filename):
            raise _MalformedMultipart

        part_count += 1
        if part_count > _MAX_MULTIPART_PARTS:
            raise _MalformedMultipart

        extension: str | None = None
        if filename is not None:
            basename = filename.replace("\\", "/").rsplit("/", maxsplit=1)[-1]
            if "." in basename:
                extension = basename.rsplit(".", maxsplit=1)[-1].lower()
        current_part = _MultipartPart(
            name=name,
            is_file=filename is not None,
            filename_extension=extension,
        )

    def on_part_data(data: bytes, start: int, end: int) -> None:
        if current_part is None:
            raise _MalformedMultipart
        current_part.data.extend(data[start:end])

    def on_part_end() -> None:
        nonlocal current_part
        if current_part is None:
            raise _MalformedMultipart
        parts.append(current_part)
        current_part = None

    def on_end() -> None:
        nonlocal parser_finished
        parser_finished = True

    callbacks: Any = {
        "on_part_begin": on_part_begin,
        "on_header_begin": on_header_begin,
        "on_header_field": on_header_field,
        "on_header_value": on_header_value,
        "on_header_end": on_header_end,
        "on_headers_finished": on_headers_finished,
        "on_part_data": on_part_data,
        "on_part_end": on_part_end,
        "on_end": on_end,
    }

    try:
        parser = MultipartParser(boundary, callbacks, max_header_count=16)
        async for chunk in request.stream():
            total_bytes += len(chunk)
            if total_bytes > max_body_bytes:
                raise ApiHttpError(
                    HttpErrorCode.PAYLOAD_TOO_LARGE,
                    "Request body exceeds the maximum allowed size.",
                )
            parser.write(chunk)
        parser.finalize()
        if not parser_finished:
            raise _MalformedMultipart
        return parts
    except ApiHttpError:
        _clear_parts(parts, current_part)
        raise
    except (FormParserError, MultipartParseError, ValueError, UnicodeError):
        _clear_parts(parts, current_part)
        raise _invalid_request() from None
    except Exception:
        _clear_parts(parts, current_part)
        raise


def _collect_fields(
    parts: list[_MultipartPart],
) -> tuple[
    Literal["pdf", "images"],
    str,
    str,
    bytes | None,
    list[bytes],
    dict[str, bytes],
]:
    text_fields: dict[str, str] = {}
    file_fields: dict[str, list[tuple[str | None, bytearray]]] = {}
    for part in parts:
        is_upload = part.name in _ALLOWED_UPLOAD_FIELDS or part.name.startswith("override_page")
        if part.is_file != is_upload:
            raise _invalid_request()
        if is_upload:
            if part.name not in _ALLOWED_UPLOAD_FIELDS and not part.name.startswith(
                "override_page_"
            ):
                raise _invalid_request()
            file_fields.setdefault(part.name, []).append((part.filename_extension, part.data))
            continue

        if part.name not in _ALLOWED_TEXT_FIELDS:
            raise _invalid_request()
        if part.name in text_fields:
            raise _invalid_request()
        try:
            text_fields[part.name] = bytes(part.data).decode("utf-8")
        except UnicodeDecodeError:
            raise _invalid_request() from None

    token = text_fields.get("turnstile_token")
    mode_value = text_fields.get("upload_mode")
    rulebook_id = text_fields.get("rulebook_id", _DEFAULT_RULEBOOK_ID)
    if token is None or not token.strip() or not rulebook_id.strip():
        raise _invalid_request()
    if mode_value == "pdf":
        upload_mode: Literal["pdf", "images"] = "pdf"
    elif mode_value == "images":
        upload_mode = "images"
    else:
        raise _invalid_request()

    override_fields = {
        name: items for name, items in file_fields.items() if name.startswith("override_page_")
    }
    seen_override_pages: set[str] = set()
    for name in override_fields:
        suffix = name.removeprefix("override_page_")
        if not suffix.isascii() or not suffix.isdecimal():
            raise _invalid_request()
        if len(override_fields[name]) != 1:
            raise _invalid_request()
        normalized_page = suffix.lstrip("0") or "0"
        if normalized_page in seen_override_pages:
            raise _invalid_request()
        seen_override_pages.add(normalized_page)

    uploaded_files = file_fields.get("file", [])
    uploaded_images = file_fields.get("files", [])
    if len(uploaded_files) > 1:
        raise _invalid_request()

    raw_file_bytes: bytearray | None = None
    if upload_mode == "pdf":
        if len(uploaded_files) != 1 or uploaded_images:
            raise _invalid_request()
        file_extension, raw_file_bytes = uploaded_files[0]
        if file_extension != "pdf":
            raise _unsupported_media_type()
    else:
        if uploaded_files or override_fields or not uploaded_images:
            raise _invalid_request()
        if len(uploaded_images) > _MAX_PAGES:
            raise ApiHttpError(HttpErrorCode.PAGE_LIMIT_EXCEEDED, _PAGE_LIMIT_MESSAGE)
        for extension, data in uploaded_images:
            _validate_declared_image_type(extension, data)

    for items in override_fields.values():
        extension, data = items[0]
        _validate_declared_image_type(extension, data)

    file_bytes = bytes(raw_file_bytes) if raw_file_bytes is not None else None
    images = [bytes(data) for _extension, data in uploaded_images]
    override_bytes = {name: bytes(items[0][1]) for name, items in override_fields.items()}
    return upload_mode, rulebook_id, token, file_bytes, images, override_bytes


def _validate_declared_image_type(extension: str | None, data: bytearray) -> None:
    """Require the filename extension and binary signature to describe one type."""
    if extension not in _ALLOWED_IMAGE_EXTENSIONS:
        raise _unsupported_media_type()
    try:
        actual_type = validate_magic_bytes(bytes(data), "image")
    except InvalidFileTypeError:
        raise _unsupported_media_type() from None
    if (actual_type == "jpeg" and extension not in {"jpg", "jpeg"}) or (
        actual_type == "png" and extension != "png"
    ):
        raise _unsupported_media_type()


async def _validate_uploads(
    *,
    upload_mode: Literal["pdf", "images"],
    file_bytes: bytes | None,
    image_bytes: list[bytes],
    override_bytes: dict[str, bytes],
) -> int:
    try:
        if upload_mode == "pdf":
            if file_bytes is None:
                raise _invalid_request()
            validate_magic_bytes(file_bytes, "pdf")
            page_count = await asyncio.to_thread(
                validate_pdf_bytes,
                file_bytes,
                max_pages=_MAX_PAGES,
            )
            for name, data in override_bytes.items():
                normalized_page = name.removeprefix("override_page_").lstrip("0") or "0"
                if len(normalized_page) > len(str(page_count)):
                    raise ApiHttpError(
                        HttpErrorCode.PAGE_LIMIT_EXCEEDED,
                        _PAGE_LIMIT_MESSAGE,
                    )
                page_number = int(normalized_page)
                if not 1 <= page_number <= page_count:
                    raise ApiHttpError(
                        HttpErrorCode.PAGE_LIMIT_EXCEEDED,
                        _PAGE_LIMIT_MESSAGE,
                    )
                try:
                    validate_image_bytes(data)
                except InvalidFileTypeError:
                    raise _unsupported_media_type() from None
                except PixelBombError:
                    raise ApiHttpError(
                        HttpErrorCode.PAGE_LIMIT_EXCEEDED,
                        _PAGE_LIMIT_MESSAGE,
                    ) from None
                except CorruptDocumentError:
                    raise _unsupported_media_type() from None
            try:
                validate_page_overrides(override_bytes, page_count=page_count)
            except InvalidPageOverrideError:
                raise _unsupported_media_type() from None
            return page_count

        if not image_bytes:
            raise _invalid_request()
        validate_images(image_bytes, max_pages=_MAX_PAGES)
        return len(image_bytes)
    except ApiHttpError:
        raise
    except InvalidFileTypeError:
        raise _unsupported_media_type() from None
    except EncryptedPdfError:
        raise ApiHttpError(
            HttpErrorCode.PDF_PASSWORD_PROTECTED,
            "Password-protected PDFs are not supported.",
        ) from None
    except PageLimitExceededError:
        raise ApiHttpError(HttpErrorCode.PAGE_LIMIT_EXCEEDED, _PAGE_LIMIT_MESSAGE) from None
    except PixelBombError:
        raise ApiHttpError(HttpErrorCode.PAGE_LIMIT_EXCEEDED, _PAGE_LIMIT_MESSAGE) from None
    except (CorruptDocumentError, DocumentValidationError):
        raise _invalid_request() from None


def _clear_parts(parts: list[_MultipartPart], current_part: _MultipartPart | None) -> None:
    for part in parts:
        part.data.clear()
    parts.clear()
    if current_part is not None:
        current_part.data.clear()


def _invalid_request() -> ApiHttpError:
    return ApiHttpError(HttpErrorCode.INVALID_REQUEST, _INVALID_REQUEST_MESSAGE)


def _unsupported_media_type() -> ApiHttpError:
    return ApiHttpError(HttpErrorCode.UNSUPPORTED_MEDIA_TYPE, _UNSUPPORTED_MEDIA_MESSAGE)
