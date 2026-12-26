from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer
from scanner_core.pii.verhoeff import is_valid_verhoeff
from scanner_core.schemas import ScanReport

# Independent, small fixture helper for generating checksum-valid synthetic values.
_D = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 2, 3, 4, 0, 6, 7, 8, 9, 5),
    (2, 3, 4, 0, 1, 7, 8, 9, 5, 6),
    (3, 4, 0, 1, 2, 8, 9, 5, 6, 7),
    (4, 0, 1, 2, 3, 9, 5, 6, 7, 8),
    (5, 9, 8, 7, 6, 0, 4, 3, 2, 1),
    (6, 5, 9, 8, 7, 1, 0, 4, 3, 2),
    (7, 6, 5, 9, 8, 2, 1, 0, 4, 3),
    (8, 7, 6, 5, 9, 3, 2, 1, 0, 4),
    (9, 8, 7, 6, 5, 4, 3, 2, 1, 0),
)
_P = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 5, 7, 6, 2, 8, 3, 0, 9, 4),
    (5, 8, 0, 3, 7, 9, 6, 1, 4, 2),
    (8, 9, 1, 6, 0, 4, 3, 5, 2, 7),
    (9, 4, 5, 3, 1, 2, 6, 8, 7, 0),
    (4, 2, 8, 6, 5, 7, 3, 9, 0, 1),
    (2, 7, 9, 3, 8, 0, 6, 4, 1, 5),
    (7, 0, 4, 6, 9, 1, 3, 2, 5, 8),
)
_INV = (0, 4, 3, 2, 1, 5, 6, 7, 8, 9)


def make_verhoeff_valid_number(first_eleven_digits: str) -> str:
    checksum = 0
    for index, character in enumerate(reversed(first_eleven_digits)):
        checksum = _D[checksum][_P[(index + 1) % 8][int(character)]]
    return f"{first_eleven_digits}{_INV[checksum]}"


def make_report(aadhaar: str) -> ScanReport:
    return ScanReport.model_validate(
        {
            "scan_id": str(uuid4()),
            "scanned_at": datetime(2026, 12, 26, 12, 0, tzinfo=UTC),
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
                    "severity": "High",
                    "title": "Tenant phone 9876543210 is exposed",
                    "plain_english_impact": (
                        "Contact the tenant at tenant@example.com about this deposit clause."
                    ),
                    "source_ref": {
                        "page_number": 1,
                        "clause_label": "Aadhaar " + aadhaar,
                        "verbatim_quote": "Deposit identifier: " + aadhaar,
                    },
                    "quote_status": "verified",
                    "match_score": 99,
                }
            ],
            "negotiation_edits": [
                {
                    "finding_id": "F01",
                    "priority_rank": 1,
                    "clause_category": "deposit_refund_terms",
                    "original_clause": "Account number 123456789012 is listed here.",
                    "suggested_clause": "Please send rent to tenant@example.com instead.",
                    "short_rationale": "Call 9876543210 to confirm the revised clause.",
                }
            ],
            "outreach_drafts": {
                "whatsapp": {
                    "soft": "Please contact tenant@example.com about the lease terms.",
                    "firm": "Please call 9876543210 to resolve the lease issue.",
                },
                "email": {
                    "soft": {
                        "subject": "Rent@OKSBI payment details",
                        "body": "Please contact tenant@example.com to confirm the account details.",
                    },
                    "firm": {
                        "subject": "Call 9876543210 about rent",
                        "body": (
                            "Please update the payment instructions to avoid sharing account data."
                        ),
                    },
                },
            },
            "pii_redactions_applied": 0,
        }
    )


def test_verhoeff_accepts_valid_and_rejects_invalid_values() -> None:
    assert is_valid_verhoeff("2363")
    assert not is_valid_verhoeff("2364")
    assert not is_valid_verhoeff("")
    assert not is_valid_verhoeff("12-34")
    assert not is_valid_verhoeff("١٢٣٤")


def test_scrub_text_redacts_valid_indian_identifiers_and_contacts() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    aadhaar = make_verhoeff_valid_number("23456789012")
    text = (
        f"Aadhaar {aadhaar}, PAN ABCPD1234E, phone +91 9876543210, "
        "email tenant@example.com, UPI rent@OKSBI, A/C: 123456789012"
    )

    scrubbed, count = sanitizer.scrub_text(text)

    assert count == 6
    assert "[REDACTED_AADHAAR]" in scrubbed
    assert "[REDACTED_PAN]" in scrubbed
    assert "[REDACTED_PHONE]" in scrubbed
    assert "[REDACTED_EMAIL]" in scrubbed
    assert "[REDACTED_UPI]" in scrubbed
    assert "A/C: [REDACTED_BANK_AC]" in scrubbed
    assert text.startswith("Aadhaar " + aadhaar)


def test_scrub_text_leaves_invalid_aadhaar_and_unknown_upi_unchanged() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    valid = make_verhoeff_valid_number("23456789012")
    invalid = valid[:-1] + str((int(valid[-1]) + 1) % 10)
    text = f"Certificate {invalid}; payment rent@unknownpsp"

    scrubbed, count = sanitizer.scrub_text(text)

    assert scrubbed == text
    assert count == 0


def test_scrub_report_returns_valid_copy_and_scrubs_text_fields() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    aadhaar = make_verhoeff_valid_number("23456789012")
    report = make_report(aadhaar)
    original_quote = report.findings[0].source_ref.verbatim_quote

    scrubbed, count = sanitizer.scrub_report(report)

    assert count == 12
    assert scrubbed is not report
    assert scrubbed.model_dump() != report.model_dump()
    assert report.findings[0].source_ref.verbatim_quote == original_quote
    assert scrubbed.findings[0].source_ref.verbatim_quote == (
        "Deposit identifier: [REDACTED_AADHAAR]"
    )
    assert scrubbed.findings[0].title == "Tenant phone [REDACTED_PHONE] is exposed"
    assert scrubbed.findings[0].plain_english_impact.endswith(
        "[REDACTED_EMAIL] about this deposit clause."
    )
    assert scrubbed.findings[0].source_ref.clause_label == "Aadhaar [REDACTED_AADHAAR]"
    assert scrubbed.negotiation_edits[0].original_clause == (
        "Account number [REDACTED_BANK_AC] is listed here."
    )
    assert "[REDACTED_EMAIL]" in scrubbed.negotiation_edits[0].suggested_clause
    assert "[REDACTED_PHONE]" in scrubbed.negotiation_edits[0].short_rationale
    assert "[REDACTED_EMAIL]" in scrubbed.outreach_drafts.whatsapp.soft
    assert "[REDACTED_PHONE]" in scrubbed.outreach_drafts.whatsapp.firm
    assert scrubbed.outreach_drafts.email.soft.subject == "[REDACTED_UPI] payment details"
    assert "[REDACTED_EMAIL]" in scrubbed.outreach_drafts.email.soft.body
    assert "[REDACTED_PHONE]" in scrubbed.outreach_drafts.email.firm.subject
    assert scrubbed.outreach_drafts.email.firm.body.startswith("Please update")


def test_scrub_report_preserves_field_bounds_when_redaction_expands_text() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    aadhaar = make_verhoeff_valid_number("23456789012")
    payload = make_report(aadhaar).model_dump(mode="python")
    payload["findings"][0]["title"] = "Deposit return is unclear"
    payload["findings"][0]["plain_english_impact"] = "x" * 437 + " " + aadhaar
    payload["findings"][0]["source_ref"]["clause_label"] = "Clause 1"
    payload["findings"][0]["source_ref"]["verbatim_quote"] = "Deposit return is due soon."
    payload["negotiation_edits"] = []
    payload["outreach_drafts"] = None
    report = ScanReport.model_validate(payload)

    scrubbed, count = sanitizer.scrub_report(report)

    assert count == 1
    assert len(scrubbed.findings[0].plain_english_impact) == 450
