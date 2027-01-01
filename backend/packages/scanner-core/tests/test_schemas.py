from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError
from scanner_core.schemas import (
    ClauseCategory,
    Finding,
    FindingType,
    PageSummary,
    QuoteStatus,
    ScanReport,
    Severity,
    SourceReference,
)


def make_finding(
    finding_id: str,
    finding_type: FindingType,
    *,
    quote_status: QuoteStatus,
    page_number: int | None = 1,
    verbatim_quote: str | None = "The tenant shall pay the stated rent monthly.",
) -> dict[str, object]:
    return {
        "finding_id": finding_id,
        "finding_type": finding_type,
        "clause_category": ClauseCategory.DEPOSIT_REFUND_TERMS,
        "severity": Severity.HIGH,
        "title": "Deposit return is unclear",
        "plain_english_impact": (
            "The agreement does not set a clear deadline for returning the deposit."
        ),
        "source_ref": {
            "page_number": page_number,
            "clause_label": "Clause 4",
            "verbatim_quote": verbatim_quote,
        },
        "quote_status": quote_status,
    }


def make_report_payload(findings: list[dict[str, object]] | None = None) -> dict[str, object]:
    return {
        "scan_id": str(uuid4()),
        "scanned_at": datetime(2026, 12, 26, 12, 0, tzinfo=UTC),
        "overall_confidence": "high",
        "page_summary": {
            "total_uploaded": 2,
            "analyzed_lease_pages": 2,
            "digital_text_pages": 2,
            "vision_image_pages": 0,
            "client_redacted_pages": 0,
            "skipped_pages_count": 0,
        },
        "findings": findings or [],
        "pii_redactions_applied": 0,
    }


def test_report_accepts_zero_findings_and_uses_safe_defaults() -> None:
    report = ScanReport.model_validate(make_report_payload())

    assert report.schema_version == "1.0.0"
    assert report.findings == []
    assert report.negotiation_edits == []
    assert report.outreach_drafts is None
    assert report.legal_disclaimer.startswith("Informational review only, not legal advice.")


def test_report_accepts_multiple_red_flag_and_missing_clause_findings() -> None:
    red_flag = make_finding("F01", FindingType.RED_FLAG, quote_status=QuoteStatus.VERIFIED)
    missing_clause = make_finding(
        "F02",
        FindingType.MISSING_CLAUSE,
        quote_status=QuoteStatus.NOT_APPLICABLE,
        page_number=None,
        verbatim_quote=None,
    )

    report = ScanReport.model_validate(make_report_payload([red_flag, missing_clause]))

    assert len(report.findings) == 2
    assert report.findings[0].finding_type == FindingType.RED_FLAG
    assert report.findings[1].finding_type == FindingType.MISSING_CLAUSE


def test_report_accepts_more_than_99_findings_and_variable_width_ids() -> None:
    findings = [
        make_finding(
            f"F{index:02d}",
            FindingType.RED_FLAG,
            quote_status=QuoteStatus.VERIFIED,
        )
        for index in range(1, 102)
    ]

    report = ScanReport.model_validate(make_report_payload(findings))

    assert len(report.findings) == 101
    assert report.findings[98].finding_id == "F99"
    assert report.findings[99].finding_id == "F100"
    assert report.findings[100].finding_id == "F101"


def test_clause_category_has_all_twelve_stable_values() -> None:
    assert len(ClauseCategory) == 12
    assert ClauseCategory.OTHER_UNFAIR_CLAUSE.value == "other_unfair_clause"


def test_extra_fields_are_rejected_at_report_and_nested_model_levels() -> None:
    report_payload = make_report_payload()
    report_payload["unexpected"] = "not allowed"

    with pytest.raises(ValidationError):
        ScanReport.model_validate(report_payload)

    page_summary_payload = {
        "total_uploaded": 1,
        "analyzed_lease_pages": 1,
        "digital_text_pages": 1,
        "vision_image_pages": 0,
        "client_redacted_pages": 0,
        "skipped_pages_count": 0,
        "unexpected": "not allowed",
    }
    with pytest.raises(ValidationError):
        PageSummary.model_validate(page_summary_payload)

    source_ref_payload = {"page_number": 1, "unexpected": "not allowed"}
    with pytest.raises(ValidationError):
        SourceReference.model_validate(source_ref_payload)


def test_missing_clause_requires_not_applicable_quote_status() -> None:
    payload = make_finding("F01", FindingType.MISSING_CLAUSE, quote_status=QuoteStatus.VERIFIED)

    with pytest.raises(ValidationError, match="missing_clause must use"):
        Finding.model_validate(payload)


def test_red_flag_requires_page_number_and_verbatim_quote() -> None:
    missing_page = make_finding(
        "F01",
        FindingType.RED_FLAG,
        quote_status=QuoteStatus.UNVERIFIED,
        page_number=None,
    )
    missing_quote = make_finding(
        "F02",
        FindingType.RED_FLAG,
        quote_status=QuoteStatus.UNVERIFIED,
        verbatim_quote=None,
    )

    with pytest.raises(ValidationError, match="red_flag requires"):
        Finding.model_validate(missing_page)
    with pytest.raises(ValidationError, match="red_flag requires"):
        Finding.model_validate(missing_quote)
