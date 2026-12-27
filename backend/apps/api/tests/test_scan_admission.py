"""Admission tests for the RAM-only multipart scan boundary."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from io import BytesIO
from typing import Any

import pypdfium2 as pdfium
import pytest
from api.adapters.memory_rate_limiter import InMemoryRateLimiter
from api.config import ApiSettings
from api.errors import ApiHttpError, HttpErrorCode
from api.main import create_app
from api.routes import scan_admission
from api.routes.scan_admission import ValidatedScanRequest, parse_and_validate_scan_request
from fastapi import Request
from fastapi.testclient import TestClient
from PIL import Image
from scanner_core.extraction.validators import EncryptedPdfError
from starlette import formparsers


class _AcceptVerifier:
    def __init__(self) -> None:
        self.tokens: list[str] = []
        self.reject = False

    async def verify(self, token: str | None) -> None:
        self.tokens.append(token or "")
        if self.reject:
            raise ApiHttpError(HttpErrorCode.TURNSTILE_FAILED, "Bot verification failed.")


@pytest.fixture
def api_client() -> Iterator[tuple[TestClient, Any]]:
    app = create_app(ApiSettings(_env_file=None))

    @app.post("/test-admission")
    async def test_admission(request: Request) -> dict[str, object]:
        validated = await parse_and_validate_scan_request(request)
        try:
            return {
                "upload_mode": validated.upload_mode,
                "rulebook_id": validated.rulebook_id,
                "page_count": validated.page_count,
                "file_size": len(validated.file) if validated.file is not None else None,
                "image_sizes": [len(image) for image in validated.files],
                "override_keys": sorted(validated.page_overrides),
            }
        finally:
            validated.clear_buffers()

    with TestClient(app) as client:
        app.state.turnstile_verifier = _AcceptVerifier()
        app.state.rate_limiter = InMemoryRateLimiter(daily_limit=10)
        yield client, app


def _make_pdf(page_count: int = 1) -> bytes:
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


def _make_image(image_format: str = "JPEG", size: tuple[int, int] = (4, 4)) -> bytes:
    output = BytesIO()
    with Image.new("RGB", size, color=(30, 60, 90)) as image:
        image.save(output, format=image_format)
    return output.getvalue()


def _file(field: str, filename: str, content: bytes) -> tuple[str, tuple[str, bytes, str]]:
    content_type = "application/pdf" if filename.endswith(".pdf") else "image/jpeg"
    return field, (filename, content, content_type)


def _post(
    client: TestClient,
    *,
    mode: str = "images",
    data: dict[str, str] | None = None,
    upload_parts: list[tuple[str, tuple[str, bytes, str]]] | None = None,
) -> Any:
    form = {"turnstile_token": "synthetic-token", "upload_mode": mode}
    if data:
        form.update(data)
    multipart_fields = [(name, (None, value)) for name, value in form.items()]
    multipart_fields.extend(upload_parts or [])
    return client.post(
        "/test-admission",
        files=multipart_fields,
        headers={"X-Forwarded-For": "203.0.113.7"},
    )


def test_accepts_photo_upload_and_uses_default_rulebook(api_client: tuple[TestClient, Any]) -> None:
    client, app = api_client
    jpeg = _make_image()

    response = _post(
        client,
        upload_parts=[_file("files", "page.jpg", jpeg)],
    )

    assert response.status_code == 200
    assert response.json() == {
        "upload_mode": "images",
        "rulebook_id": "in_residential_11m_v1",
        "page_count": 1,
        "file_size": None,
        "image_sizes": [len(jpeg)],
        "override_keys": [],
    }
    assert app.state.turnstile_verifier.tokens == ["synthetic-token"]


def test_accepts_pdf_and_valid_page_override(api_client: tuple[TestClient, Any]) -> None:
    client, _app = api_client
    pdf_bytes = _make_pdf()
    override = _make_image("PNG")

    response = _post(
        client,
        mode="pdf",
        upload_parts=[
            _file("file", "lease.pdf", pdf_bytes),
            _file("override_page_1", "redacted.png", override),
        ],
    )

    assert response.status_code == 200
    assert response.json() == {
        "upload_mode": "pdf",
        "rulebook_id": "in_residential_11m_v1",
        "page_count": 1,
        "file_size": len(pdf_bytes),
        "image_sizes": [],
        "override_keys": ["override_page_1"],
    }


@pytest.mark.parametrize(
    ("mode", "data", "upload_parts"),
    [
        ("invalid", {}, [_file("files", "page.jpg", _make_image())]),
        ("images", {"turnstile_token": ""}, [_file("files", "page.jpg", _make_image())]),
        ("pdf", {}, []),
        ("images", {}, []),
        (
            "pdf",
            {},
            [
                _file("file", "lease.pdf", _make_pdf()),
                _file("files", "page.jpg", _make_image()),
            ],
        ),
        (
            "images",
            {},
            [
                _file("file", "lease.pdf", _make_pdf()),
                _file("files", "page.jpg", _make_image()),
            ],
        ),
        (
            "images",
            {},
            [
                _file("files", "page.jpg", _make_image()),
                _file("override_page_1", "override.jpg", _make_image()),
            ],
        ),
        (
            "pdf",
            {},
            [
                _file("file", "lease.pdf", _make_pdf()),
                _file("override_page_bad", "override.jpg", _make_image()),
            ],
        ),
    ],
)
def test_rejects_missing_invalid_or_mixed_multipart_fields(
    api_client: tuple[TestClient, Any],
    mode: str,
    data: dict[str, str],
    upload_parts: list[tuple[str, tuple[str, bytes, str]]],
) -> None:
    client, _app = api_client

    response = _post(client, mode=mode, data=data, upload_parts=upload_parts)

    assert response.status_code == 400
    assert response.json()["error_code"] == "INVALID_REQUEST"


def test_rejects_unknown_rulebook_as_invalid_request(api_client: tuple[TestClient, Any]) -> None:
    client, _app = api_client
    response = _post(
        client,
        data={"rulebook_id": "unknown-rulebook"},
        upload_parts=[_file("files", "page.jpg", _make_image())],
    )

    assert response.status_code == 400
    assert response.json()["error_code"] == "INVALID_REQUEST"


def test_rejects_spoofed_or_unsupported_extensions_and_signatures(
    api_client: tuple[TestClient, Any],
) -> None:
    client, _app = api_client
    cases = [
        ("images", [_file("files", "page.png", _make_image("JPEG"))]),
        ("images", [_file("files", "page.pdf", _make_image("JPEG"))]),
        ("images", [_file("files", "page.jpg", b"not an image")]),
        ("pdf", [_file("file", "lease.docx", _make_pdf())]),
        ("pdf", [_file("file", "lease.pdf", _make_image("JPEG"))]),
    ]

    for mode, upload_parts in cases:
        response = _post(client, mode=mode, upload_parts=upload_parts)
        assert response.status_code == 415
        assert response.json()["error_code"] == "UNSUPPORTED_MEDIA_TYPE"


def test_turnstile_failure_is_a_pre_stream_403(api_client: tuple[TestClient, Any]) -> None:
    client, app = api_client
    app.state.turnstile_verifier.reject = True

    response = _post(
        client,
        upload_parts=[_file("files", "page.jpg", _make_image())],
    )

    assert response.status_code == 403
    assert response.json()["error_code"] == "TURNSTILE_FAILED"


def test_rejects_photo_count_over_limit(api_client: tuple[TestClient, Any]) -> None:
    client, _app = api_client
    photo = _make_image()
    uploads = [_file("files", f"page-{index}.jpg", photo) for index in range(16)]

    response = _post(client, upload_parts=uploads)

    assert response.status_code == 422
    assert response.json()["error_code"] == "PAGE_LIMIT_EXCEEDED"


def test_rejects_pdf_page_count_over_limit(api_client: tuple[TestClient, Any]) -> None:
    client, _app = api_client

    response = _post(
        client,
        mode="pdf",
        upload_parts=[_file("file", "lease.pdf", _make_pdf(16))],
    )

    assert response.status_code == 422
    assert response.json()["error_code"] == "PAGE_LIMIT_EXCEEDED"


def test_rejects_encrypted_pdf(
    api_client: tuple[TestClient, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app = api_client

    def encrypted_pdf(_data: bytes, *, max_pages: int = 15) -> int:
        raise EncryptedPdfError("synthetic password-protected PDF")

    monkeypatch.setattr(scan_admission, "validate_pdf_bytes", encrypted_pdf)
    response = _post(
        client,
        mode="pdf",
        upload_parts=[_file("file", "lease.pdf", _make_pdf())],
    )

    assert response.status_code == 422
    assert response.json()["error_code"] == "PDF_PASSWORD_PROTECTED"
    assert "synthetic password" not in response.text


def test_pdf_validation_is_offloaded_to_a_worker_thread(
    api_client: tuple[TestClient, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _app = api_client
    original_to_thread = asyncio.to_thread
    invoked: list[object] = []

    async def recording_to_thread(function: Any, *args: Any, **kwargs: Any) -> Any:
        invoked.append(function)
        return await original_to_thread(function, *args, **kwargs)

    monkeypatch.setattr(scan_admission.asyncio, "to_thread", recording_to_thread)
    response = _post(
        client,
        mode="pdf",
        upload_parts=[_file("file", "lease.pdf", _make_pdf())],
    )

    assert response.status_code == 200
    assert invoked == [scan_admission.validate_pdf_bytes]


def test_rejects_override_outside_pdf_page_range(api_client: tuple[TestClient, Any]) -> None:
    client, _app = api_client

    response = _post(
        client,
        mode="pdf",
        upload_parts=[
            _file("file", "lease.pdf", _make_pdf()),
            _file("override_page_2", "override.jpg", _make_image()),
        ],
    )

    assert response.status_code == 422
    assert response.json()["error_code"] == "PAGE_LIMIT_EXCEEDED"


def test_rate_limit_denial_returns_retry_after_header(api_client: tuple[TestClient, Any]) -> None:
    client, app = api_client
    app.state.rate_limiter = InMemoryRateLimiter(daily_limit=1)
    upload_parts = [_file("files", "page.jpg", _make_image())]

    first = _post(client, upload_parts=upload_parts)
    second = _post(client, upload_parts=upload_parts)

    assert first.status_code == 200
    assert second.status_code == 429
    assert second.json()["error_code"] == "RATE_LIMIT_EXCEEDED"
    assert second.json()["retry_after_seconds"] == 86_400
    assert second.headers["Retry-After"] == "86400"


def test_pre_stream_error_does_not_consume_rate_limit_quota(
    api_client: tuple[TestClient, Any],
) -> None:
    client, app = api_client
    app.state.rate_limiter = InMemoryRateLimiter(daily_limit=1)
    invalid = _post(
        client, mode="invalid", upload_parts=[_file("files", "page.jpg", _make_image())]
    )
    valid = _post(client, upload_parts=[_file("files", "page.jpg", _make_image())])

    assert invalid.status_code == 400
    assert valid.status_code == 200


def test_multipart_admission_does_not_use_starlette_tempfile_spooling(
    api_client: tuple[TestClient, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _app = api_client

    def fail_if_spooled(*_args: Any, **_kwargs: Any) -> Any:
        pytest.fail("multipart admission must not create a spooled temporary file")

    monkeypatch.setattr(formparsers, "SpooledTemporaryFile", fail_if_spooled)
    response = _post(client, upload_parts=[_file("files", "page.jpg", _make_image())])

    assert response.status_code == 200


def test_validated_request_clear_buffers_drops_upload_references() -> None:
    request = ValidatedScanRequest(
        upload_mode="pdf",
        rulebook_id="in_residential_11m_v1",
        file=b"synthetic-pdf",
        files=[b"synthetic-image"],
        page_overrides={"override_page_1": b"synthetic-override"},
        page_count=1,
    )

    request.clear_buffers()

    assert request.file is None
    assert request.files == []
    assert request.page_overrides == {}
