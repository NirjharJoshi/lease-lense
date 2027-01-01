"""Zero-PII HTTP error serialization for the API edge."""

from __future__ import annotations

from enum import StrEnum
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from api.observability.logger import SAFE_VALIDATION_ERROR_TYPES, log_event


class HttpErrorCode(StrEnum):
    """Stable API error codes and their synchronous HTTP status mappings."""

    INVALID_REQUEST = "INVALID_REQUEST"
    TURNSTILE_FAILED = "TURNSTILE_FAILED"
    PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"
    UNSUPPORTED_MEDIA_TYPE = "UNSUPPORTED_MEDIA_TYPE"
    PAGE_LIMIT_EXCEEDED = "PAGE_LIMIT_EXCEEDED"
    PDF_PASSWORD_PROTECTED = "PDF_PASSWORD_PROTECTED"
    RATE_LIMIT_EXCEEDED = "RATE_LIMIT_EXCEEDED"
    INTERNAL_ERROR = "INTERNAL_ERROR"


_HTTP_STATUS_BY_ERROR_CODE: dict[HttpErrorCode, int] = {
    HttpErrorCode.INVALID_REQUEST: 400,
    HttpErrorCode.TURNSTILE_FAILED: 403,
    HttpErrorCode.PAYLOAD_TOO_LARGE: 413,
    HttpErrorCode.UNSUPPORTED_MEDIA_TYPE: 415,
    HttpErrorCode.PAGE_LIMIT_EXCEEDED: 422,
    HttpErrorCode.PDF_PASSWORD_PROTECTED: 422,
    HttpErrorCode.RATE_LIMIT_EXCEEDED: 429,
    HttpErrorCode.INTERNAL_ERROR: 500,
}


class ApiHttpError(Exception):
    """An intentional, user-safe API error with a stable wire representation."""

    def __init__(
        self,
        error_code: HttpErrorCode,
        message: str,
        retry_after_seconds: int | None = None,
    ) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message
        self.retry_after_seconds = retry_after_seconds
        self.status_code = _HTTP_STATUS_BY_ERROR_CODE[error_code]


_MAX_VALIDATION_LOG_ENTRIES = 10
_MAX_VALIDATION_LOCATION_DEPTH = 8


def sanitize_validation_errors(
    exc: RequestValidationError | ValidationError,
) -> list[str]:
    """Summarize validation failures without serializing input-controlled field names."""
    sanitized: list[str] = []
    for detail in exc.errors()[:_MAX_VALIDATION_LOG_ENTRIES]:
        location = detail.get("loc", ())
        depth = len(location) if isinstance(location, (tuple, list)) else 0
        safe_depth = min(depth, _MAX_VALIDATION_LOCATION_DEPTH)

        error_type = detail.get("type")
        safe_error_type = (
            error_type
            if isinstance(error_type, str) and error_type in SAFE_VALIDATION_ERROR_TYPES
            else "unknown"
        )
        sanitized.append(f"depth_{safe_depth}: {safe_error_type}")
    return sanitized


def _error_response(
    error_code: HttpErrorCode,
    message: str,
    status_code: int,
    retry_after_seconds: int | None = None,
) -> JSONResponse:
    content: dict[str, Any] = {
        "error_code": error_code.value,
        "message": message,
    }
    headers: dict[str, str] = {}
    if retry_after_seconds is not None:
        content["retry_after_seconds"] = retry_after_seconds
        headers["Retry-After"] = str(retry_after_seconds)
    return JSONResponse(status_code=status_code, content=content, headers=headers)


async def _handle_api_http_error(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, ApiHttpError):
        return await _handle_unexpected_error(_request, exc)

    log_event(
        "WARNING",
        "http_error",
        error_code=exc.error_code.value,
        http_status=exc.status_code,
        stage="http",
    )
    return _error_response(
        error_code=exc.error_code,
        message=exc.message,
        status_code=exc.status_code,
        retry_after_seconds=exc.retry_after_seconds,
    )


async def _handle_request_validation_error(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, RequestValidationError):
        return await _handle_unexpected_error(_request, exc)

    log_event(
        "WARNING",
        "request_validation_failed",
        error_class=type(exc).__name__,
        error_code=HttpErrorCode.INVALID_REQUEST.value,
        http_status=400,
        stage="http",
        validation_locs=sanitize_validation_errors(exc),
    )
    return _error_response(
        error_code=HttpErrorCode.INVALID_REQUEST,
        message="Invalid request.",
        status_code=400,
    )


async def _handle_pydantic_validation_error(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, ValidationError):
        return await _handle_unexpected_error(_request, exc)

    log_event(
        "ERROR",
        "validation_failed",
        error_class=type(exc).__name__,
        error_code=HttpErrorCode.INTERNAL_ERROR.value,
        http_status=500,
        stage="validation",
        validation_locs=sanitize_validation_errors(exc),
    )
    return _error_response(
        error_code=HttpErrorCode.INTERNAL_ERROR,
        message="An unexpected error occurred.",
        status_code=500,
    )


async def _handle_unexpected_error(_request: Request, exc: Exception) -> JSONResponse:
    log_event(
        "ERROR",
        "unhandled_exception",
        error_class=type(exc).__name__,
        error_code=HttpErrorCode.INTERNAL_ERROR.value,
        http_status=500,
        stage="http",
    )
    return _error_response(
        error_code=HttpErrorCode.INTERNAL_ERROR,
        message="An unexpected error occurred.",
        status_code=500,
    )


def register_error_handlers(app: FastAPI) -> None:
    """Install the shared API error handlers on a FastAPI application."""
    app.add_exception_handler(ApiHttpError, _handle_api_http_error)
    app.add_exception_handler(RequestValidationError, _handle_request_validation_error)
    app.add_exception_handler(ValidationError, _handle_pydantic_validation_error)
    app.add_exception_handler(Exception, _handle_unexpected_error)
