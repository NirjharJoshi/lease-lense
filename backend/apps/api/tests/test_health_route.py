"""Tests for the unauthenticated API health endpoint."""

from __future__ import annotations

from unittest.mock import Mock

from api.concurrency import ScanConcurrencyBulkhead
from api.config import ApiSettings
from api.main import create_app
from api.routes.health import get_rulebook_registry, get_scan_concurrency_bulkhead
from fastapi.testclient import TestClient
from scanner_core.ports import RulebookRegistry
from scanner_core.rulebooks import InMemoryRulebookRegistry


def test_health_returns_exact_contract_from_injected_dependencies() -> None:
    settings = ApiSettings(_env_file=None, max_concurrent_scans=5)
    app = create_app(settings)

    bulkhead = Mock(spec=ScanConcurrencyBulkhead)
    bulkhead.snapshot.return_value = {"max_concurrent_scans": 5, "active_scans": 1}
    rulebook_registry = Mock(spec=RulebookRegistry)
    rulebook_registry.get.return_value = InMemoryRulebookRegistry().get("in_residential_11m_v1")
    app.dependency_overrides[get_scan_concurrency_bulkhead] = lambda: bulkhead
    app.dependency_overrides[get_rulebook_registry] = lambda: rulebook_registry

    with TestClient(app) as client:
        response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "rent-redflag-scanner-api",
        "schema_version": "1.0.0",
        "rulebook_id": "in_residential_11m_v1",
        "rulebook_version": "1.0.0",
        "concurrency": {"max_concurrent_scans": 5, "active_scans": 1},
    }
    bulkhead.snapshot.assert_called_once_with()
    rulebook_registry.get.assert_called_once_with("in_residential_11m_v1")


def test_health_uses_shared_app_dependencies_without_authentication() -> None:
    app = create_app(ApiSettings(_env_file=None))

    with TestClient(app) as client:
        turnstile_verifier = Mock()
        rate_limiter = Mock()
        openrouter_client = Mock()
        app.state.turnstile_verifier = turnstile_verifier
        app.state.rate_limiter = rate_limiter
        app.state.openrouter_client = openrouter_client

        response = client.get("/api/health")

    assert turnstile_verifier.mock_calls == []
    assert rate_limiter.mock_calls == []
    assert openrouter_client.mock_calls == []
    assert response.status_code == 200
    assert response.json()["concurrency"] == {"max_concurrent_scans": 2, "active_scans": 0}
    assert response.json()["rulebook_id"] == "in_residential_11m_v1"
    assert response.json()["rulebook_version"] == "1.0.0"
