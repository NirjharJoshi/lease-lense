"""FastAPI application factory and API-edge dependency wiring."""

from __future__ import annotations

import logging
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from scanner_core.rulebooks import InMemoryRulebookRegistry

from api.adapters.rate_limiter_factory import build_rate_limiter
from api.boot_guard import validate_production_boot_guard
from api.concurrency import ScanConcurrencyBulkhead
from api.config import ApiSettings
from api.errors import register_error_handlers
from api.middleware import MaxBodySizeMiddleware, configure_cors
from api.observability.logger import AllowlistJsonFormatter
from api.routes.health import router as health_router
from api.security.turnstile import CloudflareTurnstileVerifier


def _configure_logging() -> None:
    """Route root and API logs through the allowlist-only JSON formatter."""
    root_logger = logging.getLogger()
    root_logger.setLevel(logging.INFO)
    root_logger.handlers.clear()

    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(AllowlistJsonFormatter())
    root_logger.addHandler(handler)

    api_logger = logging.getLogger("api")
    api_logger.setLevel(logging.INFO)
    api_logger.handlers.clear()
    api_logger.propagate = True


def create_app(settings: ApiSettings | None = None) -> FastAPI:
    """Build the API app; open runtime dependencies only in its lifespan."""
    app_settings = settings if settings is not None else ApiSettings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        validate_production_boot_guard(app_settings)
        _configure_logging()

        rate_limiter = build_rate_limiter(app_settings)
        http_client = httpx.AsyncClient()
        try:
            app.state.settings = app_settings
            app.state.http_client = http_client
            app.state.scan_concurrency_bulkhead = ScanConcurrencyBulkhead(app_settings)
            app.state.rulebook_registry = InMemoryRulebookRegistry()
            app.state.turnstile_verifier = CloudflareTurnstileVerifier(
                http_client,
                app_settings.turnstile_secret_key,
            )
            app.state.rate_limiter = rate_limiter
            yield
        finally:
            await http_client.aclose()

    app = FastAPI(lifespan=lifespan)
    app.include_router(health_router)
    app.add_middleware(
        MaxBodySizeMiddleware,
        max_upload_bytes=app_settings.max_upload_bytes,
    )
    configure_cors(app, app_settings)
    register_error_handlers(app)
    return app


app = create_app()
