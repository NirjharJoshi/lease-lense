from __future__ import annotations

from typing import Literal

import pytest
from scanner_core import quote_verifier
from scanner_core.ports import ExtractedPage
from scanner_core.quote_verifier import verify_quotes
from scanner_core.schemas import (
    ClauseCategory,
    Finding,
    FindingType,
    QuoteStatus,
    Severity,
    SourceReference,
)


def _page(
    page_number: int,
    text: str | None,
    mode: Literal["digital_text", "vision_image"] = "digital_text",
) -> ExtractedPage:
    return ExtractedPage(
        page_number=page_number,
        mode=mode,
        text=text,
        image_jpeg_bytes=None,
        triage_thumb_bytes=None,
        is_client_redacted=False,
        has_pdf_annotations=False,
        has_strikethrough_vectors=False,
        pii_redactions_count=0,
    )


def _finding(
    quote: str,
    page_number: int | None = 1,
    *,
    finding_type: FindingType = FindingType.RED_FLAG,
    quote_status: QuoteStatus = QuoteStatus.UNVERIFIED,
    match_score: int | None = None,
) -> Finding:
    return Finding(
        finding_id="F01",
        finding_type=finding_type,
        clause_category=ClauseCategory.RENT_ESCALATION,
        severity=Severity.MEDIUM,
        title="Unclear rent increase",
        plain_english_impact="The rent increase term does not define a clear calculation.",
        source_ref=SourceReference(
            page_number=page_number,
            verbatim_quote=quote or None,
        ),
        quote_status=quote_status,
        match_score=match_score,
    )


def test_normalizes_line_wraps_curly_quotes_dashes_and_outer_punctuation() -> None:
    finding = _finding(
        "“The tenant’s rent increases—subject to notice—annually.”",
    )
    page = _page(
        1,
        "  THE TENANT'S   RENT INCREASES-SUBJECT TO\nNOTICE-ANNUALLY!\n",
    )

    result = verify_quotes([finding], [page])

    assert result[0].quote_status == QuoteStatus.VERIFIED
    assert result[0].match_score == 100


@pytest.mark.parametrize(
    ("raw_score", "expected_score", "expected_status"),
    [
        (87.49, 87, QuoteStatus.UNVERIFIED),
        (87.5, 88, QuoteStatus.VERIFIED),
    ],
)
def test_rounds_score_and_applies_88_threshold(
    monkeypatch: pytest.MonkeyPatch,
    raw_score: float,
    expected_score: int,
    expected_status: QuoteStatus,
) -> None:
    finding = _finding("Annual rent may increase.")
    monkeypatch.setattr(quote_verifier.fuzz, "partial_ratio", lambda _a, _b: raw_score)

    result = verify_quotes([finding], [_page(1, "Some lease wording.")])

    assert result[0].quote_status == expected_status
    assert result[0].match_score == expected_score


def test_falls_back_to_other_digital_page_without_mutating_input() -> None:
    quote = "The security deposit shall be refunded within thirty days."
    finding = _finding(quote, page_number=1)

    result = verify_quotes(
        [finding],
        [
            _page(1, "Rent is payable monthly in advance."),
            _page(2, f"Additional terms: {quote}"),
        ],
    )

    assert len(result) == 1
    assert result[0].quote_status == QuoteStatus.VERIFIED
    assert result[0].match_score == 100
    assert result[0].source_ref.page_number == 2
    assert finding.source_ref.page_number == 1
    assert finding.quote_status == QuoteStatus.UNVERIFIED


def test_vision_page_is_visual_unverified_without_digital_fallback() -> None:
    quote = "The tenant must provide thirty days notice."
    finding = _finding(quote, page_number=1)

    result = verify_quotes(
        [finding],
        [
            _page(1, None, mode="vision_image"),
            _page(2, quote),
        ],
    )

    assert result[0].quote_status == QuoteStatus.VISUAL_UNVERIFIED
    assert result[0].match_score is None
    assert result[0].source_ref.page_number == 1


def test_missing_clause_is_not_applicable_and_has_no_match_score() -> None:
    finding = _finding(
        "",
        page_number=None,
        finding_type=FindingType.MISSING_CLAUSE,
        quote_status=QuoteStatus.NOT_APPLICABLE,
        match_score=75,
    )

    result = verify_quotes([finding], [_page(1, "Any lease text")])

    assert result[0].quote_status == QuoteStatus.NOT_APPLICABLE
    assert result[0].match_score is None


def test_unverified_findings_are_preserved_with_their_score() -> None:
    finding = _finding("A very specific clause that is not present in this page.")

    result = verify_quotes([finding], [_page(1, "Completely unrelated lease text.")])

    assert len(result) == 1
    assert result[0].finding_id == finding.finding_id
    assert result[0].quote_status == QuoteStatus.UNVERIFIED
    assert result[0].match_score is not None
    assert result[0].match_score < 88
