"""Unauthenticated health endpoint for cold-start and platform probes."""

from __future__ import annotations

from typing import Annotated, Literal, cast

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict
from scanner_core.ports import RulebookRegistry
from scanner_core.schemas import ScanReport

from api.concurrency import ScanConcurrencyBulkhead

ACTIVE_RULEBOOK_ID = "in_residential_11m_v1"
SERVICE_NAME = "rent-redflag-scanner-api"


class HealthConcurrency(BaseModel):
    """Concurrency values exposed by the health response."""

    model_config = ConfigDict(extra="forbid")

    max_concurrent_scans: int
    active_scans: int


class HealthResponse(BaseModel):
    """Stable health response contract consumed by probes and the SPA."""

    model_config = ConfigDict(extra="forbid")

    status: Literal["ok"]
    service: Literal["rent-redflag-scanner-api"]
    schema_version: Literal["1.0.0"]
    rulebook_id: str
    rulebook_version: str
    concurrency: HealthConcurrency


def get_scan_concurrency_bulkhead(request: Request) -> ScanConcurrencyBulkhead:
    """Resolve the process-wide scan bulkhead from application state."""
    return cast(ScanConcurrencyBulkhead, request.app.state.scan_concurrency_bulkhead)


def get_rulebook_registry(request: Request) -> RulebookRegistry:
    """Resolve the active rulebook registry from application state."""
    return cast(RulebookRegistry, request.app.state.rulebook_registry)


router = APIRouter()


@router.get("/api/health", response_model=HealthResponse)
def read_health(
    bulkhead: Annotated[ScanConcurrencyBulkhead, Depends(get_scan_concurrency_bulkhead)],
    rulebook_registry: Annotated[RulebookRegistry, Depends(get_rulebook_registry)],
) -> HealthResponse:
    """Return version metadata and the live scan concurrency snapshot."""
    rulebook = rulebook_registry.get(ACTIVE_RULEBOOK_ID)
    return HealthResponse(
        status="ok",
        service=SERVICE_NAME,
        schema_version=ScanReport.model_fields["schema_version"].default,
        rulebook_id=rulebook.rulebook_id,
        rulebook_version=rulebook.rulebook_version,
        concurrency=HealthConcurrency(**bulkhead.snapshot()),
    )
