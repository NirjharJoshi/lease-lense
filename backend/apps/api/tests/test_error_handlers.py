"""Tests for the API HTTP error taxonomy and sanitized exception handlers."""

import json
from typing import Any

import pytest
from api.errors import ApiHttpError, HttpErrorCode, register_error_handlers
from api.observability.logger import ALLOWED_LOG_KEYS
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel, ConfigDict, ValidationError

_ERROR_CASES = [
    (HttpErrorCode.INVALID_REQUEST, 400),
    (HttpErrorCode.TURNSTILE_FAILED, 403),
    (HttpErrorCode.PAYLOAD_TOO_LARGE, 413),
    (HttpErrorCode.UNSUPPORTED_MEDIA_TYPE, 415),
    (HttpErrorCode.PAGE_LIMIT_EXCEEDED, 422),
    (HttpErrorCode.PDF_PASSWORD_PROTECTED, 422),
    (HttpErrorCode.RATE_LIMIT_EXCEEDED, 429),
    (HttpErrorCode.INTERNAL_ERROR, 500),
]


def _app_with_handlers() -> FastAPI:
    app = FastAPI()
    register_error_handlers(app)
    return app


def _parse_logs(output: str) -> list[dict[str, Any]]:
    records = [json.loads(line) for line in output.splitlines()]
    assert all(set(record) <= ALLOWED_LOG_KEYS for record in records)
    return records


@pytest.mark.parametrize(("error_code", "status_code"), _ERROR_CASES)
def test_api_http_error_maps_code_to_status_and_omits_optional_retry_fields(
    error_code: HttpErrorCode, status_code: int
) -> None:
    app = _app_with_handlers()

    @app.get("/")
    async def raise_api_error() -> None:
        raise ApiHttpError(error_code, "Safe error message")

    response = TestClient(app).get("/")

    assert response.status_code == status_code
    assert response.json() == {
        "error_code": error_code.value,
        "message": "Safe error message",
    }
    assert "Retry-After" not in response.headers


def test_api_http_error_sets_retry_after_header_and_body_field() -> None:
    app = _app_with_handlers()

    @app.get("/")
    async def raise_rate_limit_error() -> None:
        raise ApiHttpError(
            HttpErrorCode.RATE_LIMIT_EXCEEDED,
            "Please try again later.",
            retry_after_seconds=3600,
        )

    response = TestClient(app).get("/")

    assert response.status_code == 429
    assert response.json() == {
        "error_code": "RATE_LIMIT_EXCEEDED",
        "message": "Please try again later.",
        "retry_after_seconds": 3600,
    }
    assert response.headers["Retry-After"] == "3600"


def test_request_validation_response_and_logs_omit_submitted_input(
    capsys: pytest.CaptureFixture[str],
) -> None:
    app = _app_with_handlers()

    @app.get("/validate")
    async def validate_count(count: int) -> int:
        return count

    canary = "tenant-pii-canary-9842"
    response = TestClient(app).get("/validate", params={"count": canary})

    assert response.status_code == 400
    assert response.json() == {
        "error_code": "INVALID_REQUEST",
        "message": "Invalid request.",
    }
    logs = capsys.readouterr().out
    assert canary not in response.text
    assert canary not in logs
    records = _parse_logs(logs)
    assert records[0]["error_class"] == "RequestValidationError"
    assert records[0]["error_code"] == "INVALID_REQUEST"
    assert records[0]["http_status"] == 400
    assert records[0]["stage"] == "http"
    assert records[0]["validation_locs"] == ["depth_2: int_parsing"]


def test_pydantic_validation_response_and_logs_omit_input_and_traceback(
    capsys: pytest.CaptureFixture[str],
) -> None:
    class Payload(BaseModel):
        account_number: int

    canary = "lease-pii-canary-7731"
    with pytest.raises(ValidationError) as validation_error:
        Payload(account_number=canary)

    app = _app_with_handlers()

    @app.get("/validate")
    async def validate_payload() -> None:
        raise validation_error.value

    response = TestClient(app).get("/validate")

    assert response.status_code == 500
    assert response.json() == {
        "error_code": "INTERNAL_ERROR",
        "message": "An unexpected error occurred.",
    }
    logs = capsys.readouterr().out
    assert canary not in response.text
    assert canary not in logs
    records = _parse_logs(logs)
    assert records[0]["error_class"] == "ValidationError"
    assert records[0]["error_code"] == "INTERNAL_ERROR"
    assert records[0]["http_status"] == 500
    assert records[0]["stage"] == "validation"
    assert records[0]["validation_locs"] == ["depth_1: int_parsing"]


def test_validation_logs_redact_input_controlled_field_names(
    capsys: pytest.CaptureFixture[str],
) -> None:
    class Payload(BaseModel):
        model_config = ConfigDict(extra="forbid")

        accepted: str

    canary = "tenant-pii-canary-field-name"
    with pytest.raises(ValidationError) as validation_error:
        Payload.model_validate({"accepted": "ok", canary: "untrusted-value"})

    app = _app_with_handlers()

    @app.get("/validate")
    async def validate_payload() -> None:
        raise validation_error.value

    response = TestClient(app).get("/validate")
    logs = capsys.readouterr().out

    assert response.status_code == 500
    assert canary not in response.text
    assert canary not in logs
    records = _parse_logs(logs)
    assert records[0]["validation_locs"] == ["depth_1: extra_forbidden"]


def test_unhandled_exception_returns_generic_500_without_raw_exception(
    capsys: pytest.CaptureFixture[str],
) -> None:
    app = _app_with_handlers()

    @app.get("/crash")
    async def crash() -> None:
        raise RuntimeError("unhandled-pii-canary")

    response = TestClient(app, raise_server_exceptions=False).get("/crash")

    assert response.status_code == 500
    assert response.json() == {
        "error_code": "INTERNAL_ERROR",
        "message": "An unexpected error occurred.",
    }
    logs = capsys.readouterr().out
    assert "unhandled-pii-canary" not in response.text
    assert "unhandled-pii-canary" not in logs
    records = _parse_logs(logs)
    assert records[0]["error_class"] == "RuntimeError"
    assert records[0]["error_code"] == "INTERNAL_ERROR"
    assert records[0]["http_status"] == 500
    assert records[0]["stage"] == "http"
