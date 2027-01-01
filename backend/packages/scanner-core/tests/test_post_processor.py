from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal
from uuid import uuid4

from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer
from scanner_core.ports import ExtractedPage
from scanner_core.post_processor import post_process_report
from scanner_core.schemas import (
    ClauseCategory,
    EmailDraft,
    EmailTonePair,
    Finding,
    FindingType,
    HandwritingWarning,
    NegotiationEdit,
    OutreachDrafts,
    PageSummary,
    QuoteStatus,
    ScanReport,
    Severity,
    SourceReference,
    ToneDraftPair,
)


def _finding(
    finding_id: str,
    *,
    label: str,
    severity: Severity = Severity.MEDIUM,
    finding_type: FindingType = FindingType.RED_FLAG,
    page_number: int | None = 1,
    quote: str | None = "The tenant shall pay the stated rent monthly.",
) -> Finding:
    missing_clause = finding_type == FindingType.MISSING_CLAUSE
    return Finding(
        finding_id=finding_id,
        finding_type=finding_type,
        clause_category=ClauseCategory.DEPOSIT_REFUND_TERMS,
        severity=severity,
        title=f"Finding {label} review",
        plain_english_impact=(f"Finding {label} could reduce tenant protection under the lease."),
        source_ref=SourceReference(
            page_number=page_number,
            clause_label=f"Clause {label}",
            verbatim_quote=None if missing_clause else quote,
        ),
        quote_status=(QuoteStatus.NOT_APPLICABLE if missing_clause else QuoteStatus.UNVERIFIED),
    )


def _edit(finding_id: str, priority_rank: int) -> NegotiationEdit:
    return NegotiationEdit(
        finding_id=finding_id,
        priority_rank=priority_rank,
        clause_category=ClauseCategory.DEPOSIT_REFUND_TERMS,
        original_clause="The tenant shall pay a deposit.",
        suggested_clause=("The landlord shall return the deposit within thirty days of handover."),
        short_rationale="Set a clear refund deadline.",
    )


def _outreach_drafts() -> OutreachDrafts:
    return OutreachDrafts(
        whatsapp=ToneDraftPair(
            soft="Could we discuss the deposit terms before signing the lease?",
            firm="Please revise the deposit terms before we proceed with signing.",
        ),
        email=EmailTonePair(
            soft=EmailDraft(
                subject="Request to clarify deposit terms",
                body=(
                    "Could you please clarify the deposit refund timeline before we "
                    "finalize the lease agreement?"
                ),
            ),
            firm=EmailDraft(
                subject="Please revise deposit terms",
                body=(
                    "Please update the deposit clause with a clear refund timeline "
                    "before we finalize the agreement."
                ),
            ),
        ),
    )


def _report(
    findings: list[Finding] | None = None,
    *,
    negotiation_edits: list[NegotiationEdit] | None = None,
    outreach_drafts: OutreachDrafts | None = None,
    handwriting_warnings: list[HandwritingWarning] | None = None,
    overall_confidence: Literal["high", "medium", "low"] = "high",
    pii_redactions_applied: int = 0,
) -> ScanReport:
    return ScanReport(
        scan_id=uuid4(),
        scanned_at=datetime(2026, 12, 26, 12, 0, tzinfo=UTC),
        overall_confidence=overall_confidence,
        page_summary=PageSummary(
            total_uploaded=15,
            analyzed_lease_pages=15,
            digital_text_pages=15,
            vision_image_pages=0,
            client_redacted_pages=0,
            skipped_pages_count=0,
        ),
        findings=findings or [],
        negotiation_edits=negotiation_edits or [],
        outreach_drafts=outreach_drafts,
        handwriting_warnings=handwriting_warnings or [],
        pii_redactions_applied=pii_redactions_applied,
    )


def _page(
    page_number: int,
    *,
    has_pdf_annotations: bool = False,
    has_strikethrough_vectors: bool = False,
) -> ExtractedPage:
    return ExtractedPage(
        page_number=page_number,
        mode="digital_text",
        text="Synthetic lease page.",
        image_jpeg_bytes=None,
        triage_thumb_bytes=None,
        is_client_redacted=False,
        has_pdf_annotations=has_pdf_annotations,
        has_strikethrough_vectors=has_strikethrough_vectors,
        pii_redactions_count=0,
    )


def _post_process(
    report: ScanReport,
    *,
    valid_page_numbers: set[int],
    pages: list[ExtractedPage] | None = None,
) -> ScanReport:
    return post_process_report(
        report,
        valid_page_numbers=valid_page_numbers,
        extracted_pages=pages or [],
        pii_sanitizer=IndianRegexPiiSanitizer(),
    )


def test_discards_invalid_page_findings_and_their_negotiation_edits() -> None:
    valid = _finding("F01", label="valid", page_number=1)
    invalid = _finding("F02", label="invalid", page_number=2)
    report = _report(
        [valid, invalid],
        negotiation_edits=[_edit("F01", 1), _edit("F02", 2)],
        outreach_drafts=_outreach_drafts(),
    )

    result = _post_process(report, valid_page_numbers={1})

    assert [finding.title for finding in result.findings] == ["Finding valid review"]
    assert [edit.finding_id for edit in result.negotiation_edits] == ["F01"]
    assert result.outreach_drafts is not None
    assert [finding.finding_id for finding in report.findings] == ["F01", "F02"]


def test_sorts_and_reindexes_all_findings_and_prioritizes_edits() -> None:
    source_findings = [
        _finding("F01", label="low-late", severity=Severity.LOW, page_number=8),
        _finding(
            "F02",
            label="medium-missing",
            severity=Severity.MEDIUM,
            finding_type=FindingType.MISSING_CLAUSE,
            page_number=None,
        ),
        _finding(
            "F03",
            label="high-missing",
            severity=Severity.HIGH,
            finding_type=FindingType.MISSING_CLAUSE,
            page_number=None,
        ),
        _finding("F04", label="high-red-late", severity=Severity.HIGH, page_number=5),
        _finding("F05", label="high-red-early", severity=Severity.HIGH, page_number=2),
        _finding("F06", label="medium-red-late", severity=Severity.MEDIUM, page_number=4),
        _finding("F07", label="medium-red-early", severity=Severity.MEDIUM, page_number=1),
        _finding(
            "F08",
            label="low-missing",
            severity=Severity.LOW,
            finding_type=FindingType.MISSING_CLAUSE,
            page_number=None,
        ),
        _finding("F09", label="high-red-middle", severity=Severity.HIGH, page_number=3),
        _finding("F10", label="medium-red-middle", severity=Severity.MEDIUM, page_number=3),
        _finding("F11", label="low-red-late", severity=Severity.LOW, page_number=6),
        _finding("F12", label="low-red-early", severity=Severity.LOW, page_number=2),
        _finding("F13", label="low-red-middle", severity=Severity.LOW, page_number=4),
    ]
    report = _report(
        source_findings,
        negotiation_edits=[
            _edit("F08", 1),
            _edit("F04", 2),
            _edit("F09", 3),
            _edit("F06", 1),  # Medium priority follows every High edit.
        ],
    )

    result = _post_process(report, valid_page_numbers=set(range(1, 16)))

    assert [finding.title for finding in result.findings] == [
        "Finding high-red-early review",
        "Finding high-red-middle review",
        "Finding high-red-late review",
        "Finding high-missing review",
        "Finding medium-red-early review",
        "Finding medium-red-middle review",
        "Finding medium-red-late review",
        "Finding medium-missing review",
        "Finding low-red-early review",
        "Finding low-red-middle review",
        "Finding low-red-late review",
        "Finding low-late review",
        "Finding low-missing review",
    ]
    assert [finding.finding_id for finding in result.findings] == [
        f"F{index:02d}" for index in range(1, 14)
    ]
    assert [edit.finding_id for edit in result.negotiation_edits] == [
        "F03",
        "F02",
        "F07",
        "F13",
    ]
    assert [edit.priority_rank for edit in result.negotiation_edits] == [1, 2, 3, 4]
    assert all(
        edit.finding_id in {item.finding_id for item in result.findings}
        for edit in result.negotiation_edits
    )


def test_post_processor_keeps_all_findings_and_expands_ids_past_two_digits() -> None:
    source_findings = [
        _finding(f"F{index:02d}", label=f"synthetic-{index}") for index in range(1, 102)
    ]

    result = _post_process(_report(source_findings), valid_page_numbers={1})

    assert len(result.findings) == 101
    assert result.findings[0].finding_id == "F01"
    assert result.findings[98].finding_id == "F99"
    assert result.findings[99].finding_id == "F100"
    assert result.findings[100].finding_id == "F101"


def test_merges_page_flags_once_and_downgrades_confidence_deterministically() -> None:
    existing_warning = HandwritingWarning(
        page_number=1,
        warning_type="pdf_annotation",
        note="Existing annotation warning.",
    )
    report = _report(handwriting_warnings=[existing_warning])
    pages = [
        _page(3, has_pdf_annotations=True),
        _page(1, has_pdf_annotations=True, has_strikethrough_vectors=True),
        _page(2, has_strikethrough_vectors=True),
        _page(4, has_pdf_annotations=True),  # Not a triage-valid page.
    ]

    result = _post_process(report, valid_page_numbers={1, 2, 3}, pages=pages)
    repeated = _post_process(report, valid_page_numbers={1, 2, 3}, pages=pages)

    assert [
        (warning.page_number, warning.warning_type) for warning in result.handwriting_warnings
    ] == [
        (1, "pdf_annotation"),
        (1, "strikethrough_edit"),
        (2, "strikethrough_edit"),
        (3, "pdf_annotation"),
    ]
    assert result.handwriting_warnings == repeated.handwriting_warnings
    assert result.overall_confidence == "low"
    assert report.overall_confidence == "high"
    assert (
        len(
            [
                w
                for w in result.handwriting_warnings
                if w.page_number == 1 and w.warning_type == "pdf_annotation"
            ]
        )
        == 1
    )


def test_zero_surviving_findings_clears_edits_and_outreach_drafts() -> None:
    report = _report(
        [_finding("F01", label="invalid", page_number=2)],
        negotiation_edits=[_edit("F01", 1)],
        outreach_drafts=_outreach_drafts(),
    )

    result = _post_process(report, valid_page_numbers={1})

    assert result.findings == []
    assert result.negotiation_edits == []
    assert result.outreach_drafts is None


def test_final_report_scrub_redacts_pii_and_adds_to_redaction_count() -> None:
    report = _report(
        [
            _finding(
                "F01",
                label="PAN quote",
                quote="The owner provided PAN ABCPD1234E for this agreement.",
            )
        ],
        pii_redactions_applied=2,
    )

    result = _post_process(report, valid_page_numbers={1})

    assert result.findings[0].source_ref.verbatim_quote == (
        "The owner provided PAN [REDACTED_PAN] for this agreement."
    )
    assert result.pii_redactions_applied == 3
    assert report.findings[0].source_ref.verbatim_quote == (
        "The owner provided PAN ABCPD1234E for this agreement."
    )
