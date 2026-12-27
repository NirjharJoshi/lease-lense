"""Tests for app lifespan composition and route dependency wiring."""

from __future__ import annotations

from unittest.mock import Mock

import httpx
from api.concurrency import ScanConcurrencyBulkhead
from api.config import ApiSettings
from api.dependencies import (
    get_rulebook_registry,
    get_scan_concurrency_bulkhead,
    get_scan_pipeline,
)
from api.errors import ApiHttpError
from api.main import create_app
from api.middleware import MaxBodySizeMiddleware
from api.security.turnstile import CloudflareTurnstileVerifier
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient
from scanner_core.pipeline import ScanPipeline
from scanner_core.ports import RulebookRegistry
from scanner_core.rulebooks import InMemoryRulebookRegistry


def test_lifespan_builds_shared_runtime_dependencies_and_closes_http_client() -> None:
    app = create_app(ApiSettings(_env_file=None))

    with TestClient(app):
        http_client = app.state.http_client
        assert isinstance(http_client, httpx.AsyncClient)
        assert isinstance(app.state.scan_concurrency_bulkhead, ScanConcurrencyBulkhead)
        assert isinstance(app.state.rulebook_registry, InMemoryRulebookRegistry)
        assert isinstance(app.state.turnstile_verifier, CloudflareTurnstileVerifier)
        assert isinstance(app.state.scan_pipeline, ScanPipeline)
        assert app.state.settings.llm_mode == "mock"

    assert http_client.is_closed


def test_health_and_scan_routers_use_overridable_dependencies() -> None:
    settings = ApiSettings(
        _env_file=None,
        allowed_origins=["https://tenant.example"],
        max_upload_bytes=8,
    )
    app = create_app(settings)

    bulkhead = Mock(spec=ScanConcurrencyBulkhead)
    bulkhead.snapshot.return_value = {"max_concurrent_scans": 4, "active_scans": 1}
    registry = Mock(spec=RulebookRegistry)
    registry.get.return_value = InMemoryRulebookRegistry().get("in_residential_11m_v1")
    pipeline = Mock(spec=ScanPipeline)
    dependency_calls: list[str] = []

    def override_bulkhead() -> ScanConcurrencyBulkhead:
        dependency_calls.append("bulkhead")
        return bulkhead

    def override_registry() -> RulebookRegistry:
        dependency_calls.append("registry")
        return registry

    def override_pipeline() -> ScanPipeline:
        dependency_calls.append("pipeline")
        return pipeline

    app.dependency_overrides[get_scan_concurrency_bulkhead] = override_bulkhead
    app.dependency_overrides[get_rulebook_registry] = override_registry
    app.dependency_overrides[get_scan_pipeline] = override_pipeline

    middleware_types = {middleware.cls for middleware in app.user_middleware}
    assert MaxBodySizeMiddleware in middleware_types
    assert CORSMiddleware in middleware_types
    assert ApiHttpError in app.exception_handlers

    with TestClient(app) as client:
        health_response = client.get("/api/health")
        scan_response = client.post(
            "/api/scan",
            content=b"{}",
            headers={"Content-Type": "application/json"},
        )
        allowed_preflight = client.options(
            "/api/health",
            headers={
                "Origin": "https://tenant.example",
                "Access-Control-Request-Method": "GET",
            },
        )

    assert health_response.status_code == 200
    assert health_response.json()["concurrency"] == {
        "max_concurrent_scans": 4,
        "active_scans": 1,
    }
    assert scan_response.status_code == 415
    assert allowed_preflight.status_code == 200
    assert allowed_preflight.headers["access-control-allow-origin"] == "https://tenant.example"
    assert dependency_calls == ["bulkhead", "registry", "bulkhead", "pipeline"]
    bulkhead.snapshot.assert_called_once_with()
    registry.get.assert_called_once_with("in_residential_11m_v1")
