"""Deterministic final safeguards for a generated scan report."""

from __future__ import annotations

from collections.abc import Collection, Sequence
from typing import Literal

from scanner_core.ports import ExtractedPage, PiiSanitizer
from scanner_core.schemas import (
    Finding,
    FindingType,
    HandwritingWarning,
    NegotiationEdit,
    ScanReport,
    Severity,
)

_SeverityOrder = {
    Severity.HIGH: 0,
    Severity.MEDIUM: 1,
    Severity.LOW: 2,
}
_FindingTypeOrder = {
    FindingType.RED_FLAG: 0,
    FindingType.MISSING_CLAUSE: 1,
}
_WarningType = Literal[
    "handwritten_margin_note",
    "strikethrough_edit",
    "pdf_annotation",
]


def post_process_report(
    report: ScanReport,
    *,
    valid_page_numbers: Collection[int],
    extracted_pages: Sequence[ExtractedPage],
    pii_sanitizer: PiiSanitizer,
) -> ScanReport:
    """Return a finalized report without mutating its inputs.

    Citations outside the triage-approved page set are discarded along with any
    edits that refer to them. Remaining findings and edits are sorted and
    re-indexed before deterministic extraction warnings and the final PII scrub
    are applied.
    """
    valid_pages = frozenset(valid_page_numbers)
    findings_with_order = [
        (index, finding)
        for index, finding in enumerate(report.findings)
        if finding.source_ref.page_number is None or finding.source_ref.page_number in valid_pages
    ]
    findings_with_order.sort(key=_finding_sort_key)
    surviving = findings_with_order[:12]

    finding_id_map: dict[str, str] = {}
    findings: list[Finding] = []
    for index, (_source_order, finding) in enumerate(surviving, start=1):
        new_id = f"F{index:02d}"
        finding_id_map.setdefault(finding.finding_id, new_id)
        findings.append(finding.model_copy(update={"finding_id": new_id}))

    edits = _remap_edits(report.negotiation_edits, finding_id_map, findings)[:4]
    negotiation_edits = [
        edit.model_copy(update={"priority_rank": rank}) for rank, edit in enumerate(edits, start=1)
    ]

    handwriting_warnings = _merge_handwriting_warnings(
        report.handwriting_warnings,
        extracted_pages,
        valid_pages,
    )
    report_data = report.model_dump(mode="python")
    report_data.update(
        {
            "findings": findings,
            "negotiation_edits": negotiation_edits,
            "outreach_drafts": report.outreach_drafts if findings else None,
            "handwriting_warnings": handwriting_warnings,
            "overall_confidence": ("low" if handwriting_warnings else report.overall_confidence),
        }
    )

    finalized_report = ScanReport.model_validate(report_data)
    scrubbed_report, redactions = pii_sanitizer.scrub_report(finalized_report)
    scrubbed_data = scrubbed_report.model_dump(mode="python")
    scrubbed_data["pii_redactions_applied"] = scrubbed_report.pii_redactions_applied + redactions
    return ScanReport.model_validate(scrubbed_data)


def _finding_sort_key(item: tuple[int, Finding]) -> tuple[int, int, int, int]:
    source_order, finding = item
    page_number = finding.source_ref.page_number
    return (
        _SeverityOrder[finding.severity],
        _FindingTypeOrder[finding.finding_type],
        page_number if page_number is not None else 16,
        source_order,
    )


def _remap_edits(
    edits: Sequence[NegotiationEdit],
    finding_id_map: dict[str, str],
    findings: Sequence[Finding],
) -> list[NegotiationEdit]:
    surviving_severity = {finding.finding_id: finding.severity for finding in findings}
    remapped: list[tuple[int, NegotiationEdit, str]] = []
    for source_order, edit in enumerate(edits):
        new_finding_id = finding_id_map.get(edit.finding_id)
        if new_finding_id is not None:
            remapped.append((source_order, edit, new_finding_id))

    remapped.sort(
        key=lambda item: (
            _SeverityOrder[surviving_severity[item[2]]],
            item[1].priority_rank,
            item[0],
        )
    )
    return [
        edit.model_copy(update={"finding_id": new_finding_id})
        for _source_order, edit, new_finding_id in remapped[:4]
    ]


def _merge_handwriting_warnings(
    existing: Sequence[HandwritingWarning],
    extracted_pages: Sequence[ExtractedPage],
    valid_page_numbers: frozenset[int],
) -> list[HandwritingWarning]:
    warnings = list(existing)
    warning_keys = {(warning.page_number, warning.warning_type) for warning in existing}

    for page in sorted(extracted_pages, key=lambda item: item.page_number):
        if page.page_number not in valid_page_numbers:
            continue
        if page.has_pdf_annotations:
            _append_warning_if_missing(
                warnings,
                warning_keys,
                page.page_number,
                "pdf_annotation",
                "PDF annotations detected; review this page for handwritten edits.",
            )
        if page.has_strikethrough_vectors:
            _append_warning_if_missing(
                warnings,
                warning_keys,
                page.page_number,
                "strikethrough_edit",
                "Strikethrough marks detected; verify the original clause.",
            )
    return warnings


def _append_warning_if_missing(
    warnings: list[HandwritingWarning],
    warning_keys: set[tuple[int, _WarningType]],
    page_number: int,
    warning_type: _WarningType,
    note: str,
) -> None:
    key = (page_number, warning_type)
    if key not in warning_keys:
        warnings.append(
            HandwritingWarning(
                page_number=page_number,
                warning_type=warning_type,
                note=note,
            )
        )
        warning_keys.add(key)
