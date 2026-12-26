from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from scanner_core.schemas import ScanReport
from scanner_core.sse_events import SSE_EVENT_PAYLOAD_ADAPTER

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
CONTRACTS_DIRECTORY = REPOSITORY_ROOT / "contracts"

SCAN_REPORT_SCHEMA_PATH = Path("scan-report.v1.schema.json")
SSE_EVENTS_SCHEMA_PATH = Path("sse-events.v1.schema.json")
GOLDEN_DIRECTORY = Path("golden")

_GOLDEN_REPORT_INPUTS: dict[str, dict[str, Any]] = {
    "zero_findings.json": {
        "scan_id": "00000000-0000-0000-0000-000000000001",
        "scanned_at": "2026-01-01T00:00:00Z",
        "overall_confidence": "high",
        "page_summary": {
            "total_uploaded": 1,
            "analyzed_lease_pages": 1,
            "digital_text_pages": 1,
            "vision_image_pages": 0,
            "client_redacted_pages": 0,
            "skipped_pages_count": 0,
        },
        "pii_redactions_applied": 0,
    },
    "multi_findings.json": {
        "scan_id": "00000000-0000-0000-0000-000000000002",
        "scanned_at": "2026-01-01T00:00:00Z",
        "overall_confidence": "medium",
        "page_summary": {
            "total_uploaded": 2,
            "analyzed_lease_pages": 2,
            "digital_text_pages": 2,
            "vision_image_pages": 0,
            "client_redacted_pages": 0,
            "skipped_pages_count": 0,
        },
        "findings": [
            {
                "finding_id": "F01",
                "finding_type": "red_flag",
                "clause_category": "deposit_refund_terms",
                "severity": "High",
                "title": "Deposit return timing is unclear",
                "plain_english_impact": (
                    "The agreement leaves the return deadline unclear, which could delay "
                    "resolving the deposit."
                ),
                "source_ref": {
                    "page_number": 2,
                    "clause_label": "Synthetic deposit section",
                    "verbatim_quote": (
                        "SYNTHETIC SAMPLE: Deposit return details will be discussed later."
                    ),
                },
                "quote_status": "unverified",
            },
            {
                "finding_id": "F02",
                "finding_type": "missing_clause",
                "clause_category": "major_structural_repairs",
                "severity": "Medium",
                "title": "Major repair responsibility is missing",
                "plain_english_impact": (
                    "Without a clear responsibility split, necessary structural repairs "
                    "may become a dispute."
                ),
                "source_ref": {},
                "quote_status": "not_applicable",
            },
        ],
        "negotiation_edits": [
            {
                "finding_id": "F01",
                "priority_rank": 1,
                "clause_category": "deposit_refund_terms",
                "original_clause": (
                    "SYNTHETIC SAMPLE: Deposit return details will be discussed later."
                ),
                "suggested_clause": (
                    "The refundable security deposit will be returned within 30 days of "
                    "handover, less documented deductions agreed by both parties."
                ),
                "short_rationale": (
                    "Adds a clear deadline and documents permitted deductions."
                ),
            }
        ],
        "pii_redactions_applied": 0,
    },
    "skipped_pages.json": {
        "scan_id": "00000000-0000-0000-0000-000000000003",
        "scanned_at": "2026-01-01T00:00:00Z",
        "overall_confidence": "medium",
        "page_summary": {
            "total_uploaded": 3,
            "analyzed_lease_pages": 2,
            "digital_text_pages": 2,
            "vision_image_pages": 0,
            "client_redacted_pages": 0,
            "skipped_pages_count": 1,
        },
        "skipped_pages": [
            {
                "page_number": 3,
                "reason": "irrelevant_junk",
                "note": "Synthetic sample page is not lease content.",
            }
        ],
        "pii_redactions_applied": 0,
    },
    "handwriting_warnings.json": {
        "scan_id": "00000000-0000-0000-0000-000000000004",
        "scanned_at": "2026-01-01T00:00:00Z",
        "overall_confidence": "low",
        "page_summary": {
            "total_uploaded": 1,
            "analyzed_lease_pages": 1,
            "digital_text_pages": 0,
            "vision_image_pages": 1,
            "client_redacted_pages": 0,
            "skipped_pages_count": 0,
        },
        "handwriting_warnings": [
            {
                "page_number": 1,
                "warning_type": "handwritten_margin_note",
                "note": "A synthetic handwritten margin note could not be reliably interpreted.",
            }
        ],
        "pii_redactions_applied": 0,
    },
}


def _serialize_json(value: Any) -> str:
    return json.dumps(value, indent=2, sort_keys=True) + "\n"


def render_artifacts() -> dict[Path, str]:
    """Render all schemas and validated golden reports deterministically."""
    artifacts = {
        SCAN_REPORT_SCHEMA_PATH: _serialize_json(
            ScanReport.model_json_schema(mode="serialization")
        ),
        SSE_EVENTS_SCHEMA_PATH: _serialize_json(
            SSE_EVENT_PAYLOAD_ADAPTER.json_schema(mode="serialization")
        ),
    }

    for filename, payload in _GOLDEN_REPORT_INPUTS.items():
        report = ScanReport.model_validate(payload)
        artifacts[GOLDEN_DIRECTORY / filename] = _serialize_json(
            report.model_dump(mode="json")
        )

    return artifacts


def write_artifacts(contracts_directory: Path, artifacts: Mapping[Path, str]) -> None:
    """Write the rendered files beneath the contracts directory."""
    for relative_path, content in artifacts.items():
        target = contracts_directory / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def check_artifacts(contracts_directory: Path, artifacts: Mapping[Path, str]) -> int:
    """Return 0 when every generated file matches the checked-in contract."""
    mismatches: list[Path] = []
    for relative_path, expected in artifacts.items():
        target = contracts_directory / relative_path
        try:
            actual = target.read_text(encoding="utf-8")
        except OSError:
            mismatches.append(relative_path)
            continue
        if actual != expected:
            mismatches.append(relative_path)

    if mismatches:
        for relative_path in mismatches:
            print(f"Contract is missing or out of date: {relative_path}", file=sys.stderr)
        return 1

    print("Contract files are up to date.")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export backend-owned contract files.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="fail if generated contracts differ from the checked-in files",
    )
    args = parser.parse_args(argv)

    artifacts = render_artifacts()
    if args.check:
        return check_artifacts(CONTRACTS_DIRECTORY, artifacts)

    write_artifacts(CONTRACTS_DIRECTORY, artifacts)
    print(f"Exported {len(artifacts)} contract files.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
