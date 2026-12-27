"""FastAPI dependency getters for application-owned runtime adapters."""

from __future__ import annotations

from typing import cast

from fastapi import Request
from scanner_core.pipeline import ScanPipeline
from scanner_core.ports import RulebookRegistry

from api.concurrency import ScanConcurrencyBulkhead


def get_scan_concurrency_bulkhead(request: Request) -> ScanConcurrencyBulkhead:
    """Resolve the process-wide scan bulkhead from application state."""
    return cast(ScanConcurrencyBulkhead, request.app.state.scan_concurrency_bulkhead)


def get_rulebook_registry(request: Request) -> RulebookRegistry:
    """Resolve the active rulebook registry from application state."""
    return cast(RulebookRegistry, request.app.state.rulebook_registry)


def get_scan_pipeline(request: Request) -> ScanPipeline:
    """Resolve the shared transport-neutral scan pipeline from application state."""
    return cast(ScanPipeline, request.app.state.scan_pipeline)
