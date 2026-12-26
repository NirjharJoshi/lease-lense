"""End-to-end proof that API logs and errors do not expose synthetic PII canaries."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import pytest
from api.errors import ApiHttpError, HttpErrorCode, register_error_handlers
from api.observability.logger import ALLOWED_LOG_KEYS, log_event
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from scanner_core.pii.verhoeff import is_valid_verhoeff
from scanner_core.schemas import ScanReport


@dataclass(frozen=True)
class _Canaries:
    aadhaar: str
    tenant_name: str
    street_address: str
    pan: str
    filename: str
    client_ip: str
    turnstile_token: str
    lease_text: str

    def values(self) -> tuple[str, ...]:
        return (
            self.aadhaar,
            self.tenant_name,
            self.street_address,
            self.pan,
            self.filename,
            self.client_ip,
            self.turnstile_token,
            self.lease_text,
        )


def _generate_canaries() -> _Canaries:
    aadhaar_prefix = "23456789012"
    aadhaar = next(
        f"{aadhaar_prefix}{digit}"
        for digit in range(10)
        if is_valid_verhoeff(f"{aadhaar_prefix}{digit}")
    )
    assert len(aadhaar) == 12
    assert is_valid_verhoeff(aadhaar)

    return _Canaries(
        aadhaar=aadhaar,
        tenant_name="Tenant Canary Q7X9",
        street_address="17 Canary Road, Test Nagar",
        pan="ABCDE1234F",
        filename="lease-canary-Q7X9.pdf",
        client_ip="198.51.100.42",
        turnstile_token="turnstile-canary-Q7X9",
        lease_text="Lease text canary: synthetic clause Q7X9",
    )


def _malformed_scan_report(canaries: _Canaries) -> dict[str, Any]:
    return {
        "scan_id": "00000000-0000-4000-8000-000000000001",
        "scanned_at": "2026-12-27T00:00:00Z",
        "overall_confidence": "high",
        "page_summary": {
            "total_uploaded": 1,
            "analyzed_lease_pages": 1,
            "digital_text_pages": 1,
            "vision_image_pages": 0,
            "client_redacted_pages": 0,
            "skipped_pages_count": 0,
        },
        "findings": [
            {
                "finding_id": "F01",
                "finding_type": "red_flag",
                "clause_category": "deposit_refund_terms",
                "severity": canaries.aadhaar,
                "title": "Synthetic canary finding",
                "plain_english_impact": (
                    "This synthetic finding has enough detail to pass validation."
                ),
                "source_ref": {
                    "page_number": 1,
                    "verbatim_quote": "Synthetic lease clause for validation testing.",
                },
                "quote_status": "verified",
            }
        ],
        "pii_redactions_applied": 0,
    }


def _canary_headers(canaries: _Canaries) -> dict[str, str]:
    return {
        "x-forwarded-for": canaries.client_ip,
        "cf-turnstile-response": canaries.turnstile_token,
        "x-upload-filename": canaries.filename,
        "x-tenant-name": canaries.tenant_name,
        "x-tenant-address": canaries.street_address,
        "x-tenant-pan": canaries.pan,
    }


def _probe_app(canaries: _Canaries) -> FastAPI:
    app = FastAPI()
    register_error_handlers(app)

    @app.get("/probe/success")
    async def successful_scan() -> dict[str, bool]:
        log_event(
            "INFO",
            "scan_completed",
            scan_id="00000000-0000-4000-8000-000000000001",
            duration_ms=42,
            input_mode="pdf",
            page_count=1,
            findings_count=0,
            tenant_name=canaries.tenant_name,
            street_address=canaries.street_address,
            pan=canaries.pan,
            filename=canaries.filename,
            ip=canaries.client_ip,
            turnstile_token=canaries.turnstile_token,
            lease_text=canaries.lease_text,
        )
        return {"ok": True}

    @app.get("/probe/validation")
    async def malformed_report() -> None:
        ScanReport.model_validate(_malformed_scan_report(canaries))

    @app.get("/probe/upstream")
    async def upstream_failure() -> None:
        raise RuntimeError(f"Synthetic upstream failure: {canaries.lease_text}")

    @app.get("/probe/turnstile")
    async def failed_turnstile(request: Request) -> None:
        # The test supplies realistic canary-bearing headers; they must not be logged.
        _ = request.headers.get("cf-turnstile-response")
        raise ApiHttpError(HttpErrorCode.TURNSTILE_FAILED, "Bot verification failed.")

    @app.get("/probe/rate-limit")
    async def failed_rate_limit(request: Request) -> None:
        _ = request.headers.get("x-forwarded-for")
        raise ApiHttpError(
            HttpErrorCode.RATE_LIMIT_EXCEEDED,
            "Please try again later.",
            retry_after_seconds=3600,
        )

    return app


def test_zero_pii_canaries_never_appear_in_logs_or_http_errors(
    capsys: pytest.CaptureFixture[str],
) -> None:
    canaries = _generate_canaries()
    app = _probe_app(canaries)
    client = TestClient(app, raise_server_exceptions=False)
    headers = _canary_headers(canaries)

    with client:
        success = client.get("/probe/success", headers=headers)
        validation = client.get("/probe/validation", headers=headers)
        upstream = client.get("/probe/upstream", headers=headers)
        turnstile = client.get("/probe/turnstile", headers=headers)
        rate_limit = client.get("/probe/rate-limit", headers=headers)

    assert success.status_code == 200
    assert success.json() == {"ok": True}
    assert validation.status_code == 500
    assert validation.json() == {
        "error_code": "INTERNAL_ERROR",
        "message": "An unexpected error occurred.",
    }
    assert upstream.status_code == 500
    assert upstream.json() == {
        "error_code": "INTERNAL_ERROR",
        "message": "An unexpected error occurred.",
    }
    assert turnstile.status_code == 403
    assert turnstile.json() == {
        "error_code": "TURNSTILE_FAILED",
        "message": "Bot verification failed.",
    }
    assert rate_limit.status_code == 429
    assert rate_limit.json() == {
        "error_code": "RATE_LIMIT_EXCEEDED",
        "message": "Please try again later.",
        "retry_after_seconds": 3600,
    }
    assert rate_limit.headers["Retry-After"] == "3600"

    captured = capsys.readouterr()
    response_bodies = "\n".join(
        response.text for response in (success, validation, upstream, turnstile, rate_limit)
    )
    all_output = "\n".join((captured.out, captured.err, response_bodies))
    for canary in canaries.values():
        assert canary not in all_output

    log_lines = [line for line in captured.out.splitlines() if line.strip()]
    assert log_lines
    for line in log_lines:
        record = json.loads(line)
        assert set(record) < ALLOWED_LOG_KEYS
