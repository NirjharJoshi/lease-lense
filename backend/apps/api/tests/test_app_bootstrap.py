"""ASGI tests for FastAPI app startup and edge wiring."""

from __future__ import annotations

import logging
from collections.abc import Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

from api.adapters.memory_rate_limiter import InMemoryRateLimiter
from api.config import ApiSettings
from api.errors import ApiHttpError, HttpErrorCode
from api.main import create_app
from api.observability.logger import AllowlistJsonFormatter
from api.security.turnstile import CloudflareTurnstileVerifier


@pytest.fixture(autouse=True)
def preserve_logging_configuration() -> Iterator[None]:
    """Keep app startup logging configuration isolated from other tests."""
    root_logger = logging.getLogger()
    root_handlers = root_logger.handlers[:]
    root_level = root_logger.level
    api_logger = logging.getLogger("api")
    api_handlers = api_logger.handlers[:]
    api_level = api_logger.level
    api_propagate = api_logger.propagate
    try:
        yield
    finally:
        root_logger.handlers[:] = root_handlers
        root_logger.setLevel(root_level)
        api_logger.handlers[:] = api_handlers
        api_logger.setLevel(api_level)
        api_logger.propagate = api_propagate


def test_development_lifespan_attaches_dependencies_and_closes_http_client() -> None:
    settings = ApiSettings(_env_file=None)
    app = create_app(settings)

    with TestClient(app):
        http_client = app.state.http_client
        assert app.state.settings is settings
        assert isinstance(http_client, httpx.AsyncClient)
        assert isinstance(app.state.turnstile_verifier, CloudflareTurnstileVerifier)
        assert isinstance(app.state.rate_limiter, InMemoryRateLimiter)
        root_handlers = logging.getLogger().handlers
        assert len(root_handlers) == 1
        assert isinstance(root_handlers[0].formatter, AllowlistJsonFormatter)
        assert logging.getLogger("api").propagate

    assert http_client.is_closed


def test_production_misconfiguration_aborts_app_startup() -> None:
    settings = ApiSettings(_env_file=None, app_env="production")

    with pytest.raises(RuntimeError, match="LLM_MODE must be 'openrouter'"):
        with TestClient(create_app(settings)):
            pytest.fail("misconfigured production app unexpectedly started")


def test_body_size_and_strict_cors_middleware_are_registered() -> None:
    settings = ApiSettings(
        _env_file=None,
        allowed_origins=["https://tenant.example"],
        max_upload_bytes=8,
    )
    app = create_app(settings)

    @app.get("/")
    async def read_root() -> dict[str, str]:
        return {"status": "ok"}

    with TestClient(app) as client:
        oversized = client.post("/upload", content=b"123456789")
        assert oversized.status_code == 413
        assert oversized.json()["error_code"] == "PAYLOAD_TOO_LARGE"

        allowed_preflight = client.options(
            "/",
            headers={
                "Origin": "https://tenant.example",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert allowed_preflight.status_code == 200
        assert allowed_preflight.headers["access-control-allow-origin"] == (
            "https://tenant.example"
        )

        rejected_preflight = client.options(
            "/",
            headers={
                "Origin": "https://untrusted.example",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert rejected_preflight.status_code == 400
        assert "access-control-allow-origin" not in rejected_preflight.headers


def test_sanitized_exception_handlers_are_registered() -> None:
    app = create_app(ApiSettings(_env_file=None))

    @app.get("/api-error")
    async def api_error() -> None:
        raise ApiHttpError(HttpErrorCode.RATE_LIMIT_EXCEEDED, "Try again later.", 60)

    @app.get("/unexpected-error")
    async def unexpected_error() -> None:
        raise RuntimeError("private lease details must not escape")

    with TestClient(app, raise_server_exceptions=False) as client:
        api_error_response = client.get("/api-error")
        assert api_error_response.status_code == 429
        assert api_error_response.json() == {
            "error_code": "RATE_LIMIT_EXCEEDED",
            "message": "Try again later.",
            "retry_after_seconds": 60,
        }
        assert api_error_response.headers["Retry-After"] == "60"

        unexpected_error_response = client.get("/unexpected-error")
        assert unexpected_error_response.status_code == 500
        assert unexpected_error_response.json() == {
            "error_code": "INTERNAL_ERROR",
            "message": "An unexpected error occurred.",
        }
        assert "private lease details" not in unexpected_error_response.text
