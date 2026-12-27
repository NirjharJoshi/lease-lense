"""On-demand golden assertions for synthetic vision and page-triage leases."""

from __future__ import annotations

import asyncio
from collections.abc import Callable

import pytest
from conftest import LeaseFixture
from scanner_core.pipeline import ScanPipeline
from scanner_core.schemas import ClauseCategory, FindingType, QuoteStatus, ScanReport, SkipReason


def _scan_fixture(
    fixture_id: str,
    lease_fixture_loader: Callable[[str], LeaseFixture],
    live_scan_pipeline: ScanPipeline,
) -> ScanReport:
    fixture = lease_fixture_loader(fixture_id)
    if fixture.format == "pdf":
        assert len(fixture.uploads) == 1
        report = asyncio.run(live_scan_pipeline.scan_pdf(fixture.uploads[0]))
    else:
        report = asyncio.run(live_scan_pipeline.scan_images(fixture.uploads))

    assert report.schema_version == "1.0.0"
    assert report.page_summary.total_uploaded == fixture.expected_page_count
    assert ScanReport.model_validate_json(report.model_dump_json()) == report
    return report


@pytest.mark.live_eval
def test_scanned_skewed_lease_uses_vision_and_finds_seeded_traps(
    lease_fixture_loader: Callable[[str], LeaseFixture],
    live_scan_pipeline: ScanPipeline,
) -> None:
    report = _scan_fixture("lease_04_scanned_skewed", lease_fixture_loader, live_scan_pipeline)
    assert report.page_summary.total_uploaded == 3
    assert report.page_summary.digital_text_pages == 0
    assert report.page_summary.vision_image_pages == report.page_summary.analyzed_lease_pages

    red_flags = [
        finding for finding in report.findings if finding.finding_type == FindingType.RED_FLAG
    ]
    seeded_traps = {
        ClauseCategory.LOCK_IN_TRAP,
        ClauseCategory.PAINTING_REPAIR_DEDUCTIONS,
        ClauseCategory.DEPOSIT_REFUND_TERMS,
        ClauseCategory.RENT_ESCALATION,
    }
    assert len({finding.clause_category for finding in red_flags} & seeded_traps) >= 2
    assert all(finding.quote_status == QuoteStatus.VISUAL_UNVERIFIED for finding in red_flags)


@pytest.mark.live_eval
def test_handwritten_strike_routes_first_page_to_vision_and_caps_confidence(
    lease_fixture_loader: Callable[[str], LeaseFixture],
    live_scan_pipeline: ScanPipeline,
) -> None:
    report = _scan_fixture("lease_05_handwritten_strike", lease_fixture_loader, live_scan_pipeline)
    assert report.page_summary.total_uploaded == 2
    assert report.page_summary.analyzed_lease_pages == 2
    assert report.page_summary.vision_image_pages == 1
    assert report.page_summary.digital_text_pages == 1
    assert report.handwriting_warnings
    assert {
        (warning.page_number, warning.warning_type) for warning in report.handwriting_warnings
    } >= {
        (1, "strikethrough_edit"),
        (1, "pdf_annotation"),
    }
    assert report.overall_confidence == "low"


@pytest.mark.live_eval
def test_mixed_junk_triage_excludes_only_non_lease_pages(
    lease_fixture_loader: Callable[[str], LeaseFixture],
    live_scan_pipeline: ScanPipeline,
) -> None:
    report = _scan_fixture("lease_06_mixed_junk", lease_fixture_loader, live_scan_pipeline)
    assert report.page_summary.total_uploaded == 5
    assert report.page_summary.skipped_pages_count == 3
    assert {(page.page_number, page.reason) for page in report.skipped_pages} == {
        (3, SkipReason.UNREADABLE_BLURRY),
        (4, SkipReason.IRRELEVANT_JUNK),
        (5, SkipReason.NON_ENGLISH),
    }
    assert report.page_summary.analyzed_lease_pages == 2
    assert report.page_summary.vision_image_pages == 2
    assert report.page_summary.digital_text_pages == 0
    assert all(finding.source_ref.page_number in {None, 1, 2} for finding in report.findings)
