"""Context-aware Indian personal-information scrubbing for scanner-core."""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import cast

from scanner_core.pii.verhoeff import is_valid_verhoeff
from scanner_core.schemas import ScanReport

_REDACTED_AADHAAR = "[REDACTED_AADHAAR]"
_REDACTED_PAN = "[REDACTED_PAN]"
_REDACTED_PHONE = "[REDACTED_PHONE]"
_REDACTED_EMAIL = "[REDACTED_EMAIL]"
_REDACTED_UPI = "[REDACTED_UPI]"
_REDACTED_BANK_AC = "[REDACTED_BANK_AC]"

_AADHAAR_RE = re.compile(r"\b[2-9][0-9]{3}(?:[\s-]?[0-9]{4}){2}\b")
_PAN_RE = re.compile(r"\b[A-Z]{3}[PCHFATBLJG][A-Z][0-9]{4}[A-Z]\b", re.IGNORECASE)
_BANK_ACCOUNT_RE = re.compile(
    r"(?:\ba/c\b|\baccount\b\s*(?:no\.?|number)?|\bacct\b|\bneft\b|\brtgs\b|\bimps\b)"
    r"[\s:#-]{0,12}([0-9]{9,18})\b",
    re.IGNORECASE,
)
_MOBILE_RE = re.compile(r"(?<![0-9])(?:\+91[\s-]?|0)?[6-9][0-9]{9}(?![0-9])")
_UPI_RE = re.compile(
    r"\b[a-zA-Z0-9.\-_]{2,}@(okaxis|okhdfcbank|okicici|oksbi|ybl|ibl|axl|paytm|upi|apl|fbl|icici|sbi|hdfcbank)\b",
    re.IGNORECASE,
)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")

_Replacement = Callable[[re.Match[str]], str]


def _replace_matches(
    text: str,
    pattern: re.Pattern[str],
    replacement: _Replacement,
) -> tuple[str, int]:
    """Replace matching spans and count only spans that actually changed."""
    redactions = 0

    def apply(match: re.Match[str]) -> str:
        nonlocal redactions
        replaced = replacement(match)
        if replaced != match.group(0):
            redactions += 1
        return replaced

    return pattern.sub(apply, text), redactions


def _replace_with_token(token: str) -> _Replacement:
    return lambda _match: token


def _replace_aadhaar(match: re.Match[str]) -> str:
    digits = re.sub(r"[\s-]", "", match.group(0))
    if is_valid_verhoeff(digits):
        return _REDACTED_AADHAAR
    return match.group(0)


def _replace_bank_account(match: re.Match[str]) -> str:
    start, end = match.span(1)
    match_start = match.start()
    prefix = match.group(0)[: start - match_start]
    suffix = match.group(0)[end - match_start :]
    return f"{prefix}{_REDACTED_BANK_AC}{suffix}"


def _scrub_limited_text(text: str, max_length: int) -> tuple[str, int]:
    scrubbed, count = _scrub_text(text)
    # Redaction tokens can be longer than the digits they replace. Preserve the
    # ScanReport field bounds even when scrubbing a value already at its limit.
    return scrubbed[:max_length], count


def _scrub_text(text: str) -> tuple[str, int]:
    redactions = 0
    # Context wins over digit-only recognizers: a bank account is reported with
    # the bank-account token even if its digits also happen to pass Verhoeff.
    for pattern, replacement in (
        (_BANK_ACCOUNT_RE, _replace_bank_account),
        (_AADHAAR_RE, _replace_aadhaar),
        (_PAN_RE, _replace_with_token(_REDACTED_PAN)),
        (_MOBILE_RE, _replace_with_token(_REDACTED_PHONE)),
        (_UPI_RE, _replace_with_token(_REDACTED_UPI)),
        (_EMAIL_RE, _replace_with_token(_REDACTED_EMAIL)),
    ):
        text, count = _replace_matches(text, pattern, replacement)
        redactions += count
    return text, redactions


def _scrub_dict_field(
    values: dict[str, object],
    field: str,
    max_length: int,
) -> int:
    value = values.get(field)
    if not isinstance(value, str):
        return 0
    values[field], count = _scrub_limited_text(value, max_length)
    return count


def _scrub_outreach_drafts(value: object) -> tuple[object, int]:
    if not isinstance(value, dict):
        return value, 0

    outreach = cast(dict[str, object], value)
    redactions = 0

    whatsapp_value = outreach.get("whatsapp")
    if isinstance(whatsapp_value, dict):
        whatsapp = cast(dict[str, object], whatsapp_value)
        redactions += _scrub_dict_field(whatsapp, "soft", 1800)
        redactions += _scrub_dict_field(whatsapp, "firm", 1800)

    email_value = outreach.get("email")
    if isinstance(email_value, dict):
        email = cast(dict[str, object], email_value)
        for tone in ("soft", "firm"):
            draft_value = email.get(tone)
            if isinstance(draft_value, dict):
                draft = cast(dict[str, object], draft_value)
                redactions += _scrub_dict_field(draft, "subject", 140)
                redactions += _scrub_dict_field(draft, "body", 2500)

    return outreach, redactions


class IndianRegexPiiSanitizer:
    """Redact common Indian identifiers and contact details from report text."""

    def scrub_text(self, text: str) -> tuple[str, int]:
        """Return a deterministic scrubbed copy and the number of replacements."""
        return _scrub_text(text)

    def scrub_report(self, report: ScanReport) -> tuple[ScanReport, int]:
        """Return a validated, independently scrubbed copy of a scan report."""
        report_data = cast(dict[str, object], report.model_dump(mode="python"))
        redactions = 0

        skipped_pages = cast(list[dict[str, object]], report_data["skipped_pages"])
        for page in skipped_pages:
            redactions += _scrub_dict_field(page, "note", 160)

        handwriting_warnings = cast(list[dict[str, object]], report_data["handwriting_warnings"])
        for warning in handwriting_warnings:
            redactions += _scrub_dict_field(warning, "note", 200)

        findings = cast(list[dict[str, object]], report_data["findings"])
        for finding in findings:
            redactions += _scrub_dict_field(finding, "title", 110)
            redactions += _scrub_dict_field(finding, "plain_english_impact", 450)
            source_ref = cast(dict[str, object], finding["source_ref"])
            redactions += _scrub_dict_field(source_ref, "clause_label", 64)
            redactions += _scrub_dict_field(source_ref, "verbatim_quote", 600)

        negotiation_edits = cast(list[dict[str, object]], report_data["negotiation_edits"])
        for edit in negotiation_edits:
            redactions += _scrub_dict_field(edit, "original_clause", 600)
            redactions += _scrub_dict_field(edit, "suggested_clause", 700)
            redactions += _scrub_dict_field(edit, "short_rationale", 240)

        outreach_drafts, count = _scrub_outreach_drafts(report_data["outreach_drafts"])
        report_data["outreach_drafts"] = outreach_drafts
        redactions += count

        scrubbed_report = ScanReport.model_validate(report_data)
        return scrubbed_report, redactions
