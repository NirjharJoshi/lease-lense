from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer
from scanner_core.pii.verhoeff import is_valid_verhoeff
from scanner_core.schemas import ScanReport


def _generate_verhoeff_vectors() -> tuple[str, str]:
    """Generate checksum-valid and invalid synthetic 12-digit values at runtime."""
    prefix = "23456789012"
    candidates = [f"{prefix}{check_digit}" for check_digit in range(10)]
    valid = next(value for value in candidates if is_valid_verhoeff(value))
    invalid = next(value for value in candidates if not is_valid_verhoeff(value))
    return valid, invalid


def test_scrub_text_redacts_only_runtime_generated_verhoeff_valid_aadhaar() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    valid_aadhaar, invalid_certificate = _generate_verhoeff_vectors()

    scrubbed_valid, valid_count = sanitizer.scrub_text(f"Aadhaar {valid_aadhaar}")
    scrubbed_invalid, invalid_count = sanitizer.scrub_text(
        f"E-stamp certificate serial {invalid_certificate}"
    )

    assert is_valid_verhoeff(valid_aadhaar)
    assert not is_valid_verhoeff(invalid_certificate)
    assert scrubbed_valid == "Aadhaar [REDACTED_AADHAAR]"
    assert valid_count == 1
    assert scrubbed_invalid == f"E-stamp certificate serial {invalid_certificate}"
    assert invalid_count == 0


def test_scrub_text_preserves_common_non_pii_numbers_and_identifiers() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    text = (
        "Monthly rent ₹25,000; security deposit ₹75,000; agreement date 2026-12-26; "
        "plot number 42; PIN code 560001; lease reference LOT-AZ90Q3."
    )

    scrubbed, count = sanitizer.scrub_text(text)

    assert scrubbed == text
    assert count == 0


def test_scrub_text_respects_mobile_boundaries_and_upi_provider_scope() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    _valid_aadhaar, invalid_certificate = _generate_verhoeff_vectors()
    long_account_reference = "912345678901234567"
    text = (
        f"Mobile 9876543210; certificate {invalid_certificate}; "
        f"account reference {long_account_reference}."
    )

    scrubbed, count = sanitizer.scrub_text(text)

    assert scrubbed == (
        f"Mobile [REDACTED_PHONE]; certificate {invalid_certificate}; "
        f"account reference {long_account_reference}."
    )
    assert count == 1

    upi_text = "Rent via tenant@OKSBI or tenant@unknownpsp."
    scrubbed_upi, upi_count = sanitizer.scrub_text(upi_text)

    assert scrubbed_upi == "Rent via [REDACTED_UPI] or tenant@unknownpsp."
    assert upi_count == 1


def test_scrub_text_preserves_bank_keyword_and_redacts_only_account_digits() -> None:
    sanitizer = IndianRegexPiiSanitizer()

    scrubbed, count = sanitizer.scrub_text("Payment details: A/C: 1234567890123456")

    assert scrubbed == "Payment details: A/C: [REDACTED_BANK_AC]"
    assert count == 1


def _make_report(
    *,
    aadhaar: str,
    pan: str,
    phone: str,
    email: str,
    upi: str,
    bank_account: str,
) -> ScanReport:
    return ScanReport.model_validate(
        {
            "scan_id": str(uuid4()),
            "scanned_at": datetime(2026, 12, 26, 12, 0, tzinfo=UTC),
            "overall_confidence": "high",
            "page_summary": {
                "total_uploaded": 1,
                "analyzed_lease_pages": 1,
                "digital_text_pages": 0,
                "vision_image_pages": 1,
                "client_redacted_pages": 0,
                "skipped_pages_count": 0,
            },
            "findings": [
                {
                    "finding_id": "F01",
                    "finding_type": "red_flag",
                    "clause_category": "deposit_refund_terms",
                    "severity": "High",
                    "title": "Deposit details need review",
                    "plain_english_impact": f"Contact {email} or call {phone} about this clause.",
                    "source_ref": {
                        "page_number": 1,
                        "clause_label": "Deposit terms",
                        "verbatim_quote": f"Owner Aadhaar: {aadhaar}",
                    },
                    "quote_status": "visual_unverified",
                    "match_score": None,
                }
            ],
            "negotiation_edits": [
                {
                    "finding_id": "F01",
                    "priority_rank": 1,
                    "clause_category": "deposit_refund_terms",
                    "original_clause": f"A/C: {bank_account}",
                    "suggested_clause": f"Please pay rent to {upi} starting next month.",
                    "short_rationale": f"Confirm PAN {pan} before signing.",
                }
            ],
            "outreach_drafts": {
                "whatsapp": {
                    "soft": f"Please contact {email} to discuss the deposit clause.",
                    "firm": f"Please call {phone} to resolve this deposit issue.",
                },
                "email": {
                    "soft": {
                        "subject": f"UPI {upi} payment details",
                        "body": (
                            f"Please email {email} to confirm the payment details for the lease."
                        ),
                    },
                    "firm": {
                        "subject": f"Call {phone} about this lease",
                        "body": f"Please confirm PAN {pan} before we finalize the lease terms.",
                    },
                },
            },
            "pii_redactions_applied": 0,
        }
    )


def test_scrub_report_redacts_vision_pii_across_report_and_all_draft_tones() -> None:
    sanitizer = IndianRegexPiiSanitizer()
    aadhaar, _invalid_certificate = _generate_verhoeff_vectors()
    pan = "ABCPD1234E"
    phone = "9876543210"
    email = "tenant@example.test"
    upi = "rent@OKSBI"
    bank_account = "1234567890123456"
    report = _make_report(
        aadhaar=aadhaar,
        pan=pan,
        phone=phone,
        email=email,
        upi=upi,
        bank_account=bank_account,
    )

    scrubbed, count = sanitizer.scrub_report(report)

    assert scrubbed is not report
    assert count == 12
    assert scrubbed.findings[0].source_ref.verbatim_quote == "Owner Aadhaar: [REDACTED_AADHAAR]"
    assert scrubbed.findings[0].plain_english_impact == (
        "Contact [REDACTED_EMAIL] or call [REDACTED_PHONE] about this clause."
    )
    assert scrubbed.negotiation_edits[0].original_clause == "A/C: [REDACTED_BANK_AC]"
    assert scrubbed.negotiation_edits[0].suggested_clause == (
        "Please pay rent to [REDACTED_UPI] starting next month."
    )
    assert scrubbed.negotiation_edits[0].short_rationale == (
        "Confirm PAN [REDACTED_PAN] before signing."
    )
    assert scrubbed.outreach_drafts is not None
    assert scrubbed.outreach_drafts.whatsapp.soft == (
        "Please contact [REDACTED_EMAIL] to discuss the deposit clause."
    )
    assert scrubbed.outreach_drafts.whatsapp.firm == (
        "Please call [REDACTED_PHONE] to resolve this deposit issue."
    )
    assert scrubbed.outreach_drafts.email.soft.subject == "UPI [REDACTED_UPI] payment details"
    assert scrubbed.outreach_drafts.email.soft.body == (
        "Please email [REDACTED_EMAIL] to confirm the payment details for the lease."
    )
    assert scrubbed.outreach_drafts.email.firm.subject == "Call [REDACTED_PHONE] about this lease"
    assert scrubbed.outreach_drafts.email.firm.body == (
        "Please confirm PAN [REDACTED_PAN] before we finalize the lease terms."
    )

    # Scrubbing returns a valid independent ScanReport and leaves the caller's report intact.
    validated = ScanReport.model_validate(scrubbed.model_dump(mode="python"))
    assert validated == scrubbed
    assert report.findings[0].source_ref.verbatim_quote == f"Owner Aadhaar: {aadhaar}"
    assert report.negotiation_edits[0].original_clause == f"A/C: {bank_account}"
