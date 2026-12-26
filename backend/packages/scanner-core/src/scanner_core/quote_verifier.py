from __future__ import annotations

import unicodedata
from collections.abc import Sequence

from rapidfuzz import fuzz

from scanner_core.ports import ExtractedPage
from scanner_core.schemas import Finding, FindingType, QuoteStatus

_SCORE_THRESHOLD = 88
_QUOTE_TRANSLATION = str.maketrans(
    {
        "‘": "'",
        "’": "'",
        "“": '"',
        "”": '"',
        "–": "-",
        "—": "-",
    }
)


def _normalize_text(text: str) -> str:
    """Normalize quote and page text consistently before fuzzy matching."""
    normalized = " ".join(text.translate(_QUOTE_TRANSLATION).lower().split())
    start = 0
    end = len(normalized)
    while start < end and unicodedata.category(normalized[start]).startswith("P"):
        start += 1
    while end > start and unicodedata.category(normalized[end - 1]).startswith("P"):
        end -= 1
    return normalized[start:end].strip()


def _score_quote(normalized_quote: str, normalized_page_text: str) -> int:
    if not normalized_quote or not normalized_page_text:
        return 0
    return int(round(fuzz.partial_ratio(normalized_quote, normalized_page_text)))


def _copy_finding(
    finding: Finding,
    *,
    quote_status: QuoteStatus,
    match_score: int | None,
    page_number: int | None = None,
) -> Finding:
    source_ref = finding.source_ref
    if page_number is not None and page_number != source_ref.page_number:
        source_ref = source_ref.model_copy(update={"page_number": page_number})
    return finding.model_copy(
        update={
            "source_ref": source_ref,
            "quote_status": quote_status,
            "match_score": match_score,
        }
    )


def verify_quotes(
    findings: Sequence[Finding], pages: Sequence[ExtractedPage]
) -> list[Finding]:
    """Return copied findings with quote evidence verified against extracted pages.

    Digital quote matches use rapidfuzz partial_ratio. A failed cited-page match
    may be rescued by another digital page; image pages are never text-verified.
    The inputs are not mutated and no findings are discarded.
    """
    pages_by_number = {page.page_number: page for page in pages}
    digital_pages = sorted(
        (page for page in pages if page.mode == "digital_text"),
        key=lambda page: page.page_number,
    )
    verified_findings: list[Finding] = []

    for finding in findings:
        if finding.finding_type == FindingType.MISSING_CLAUSE:
            verified_findings.append(
                _copy_finding(
                    finding,
                    quote_status=QuoteStatus.NOT_APPLICABLE,
                    match_score=None,
                )
            )
            continue

        cited_page_number = finding.source_ref.page_number
        cited_page = (
            pages_by_number.get(cited_page_number)
            if cited_page_number is not None
            else None
        )
        if cited_page is not None and cited_page.mode == "vision_image":
            verified_findings.append(
                _copy_finding(
                    finding,
                    quote_status=QuoteStatus.VISUAL_UNVERIFIED,
                    match_score=None,
                )
            )
            continue

        if cited_page is None or cited_page.mode != "digital_text":
            verified_findings.append(
                _copy_finding(
                    finding,
                    quote_status=QuoteStatus.UNVERIFIED,
                    match_score=None,
                )
            )
            continue

        normalized_quote = _normalize_text(finding.source_ref.verbatim_quote or "")
        normalized_cited_text = _normalize_text(cited_page.text or "")
        cited_score = _score_quote(normalized_quote, normalized_cited_text)
        if cited_score >= _SCORE_THRESHOLD:
            verified_findings.append(
                _copy_finding(
                    finding,
                    quote_status=QuoteStatus.VERIFIED,
                    match_score=cited_score,
                )
            )
            continue

        best_fallback: tuple[int, int] | None = None
        for page in digital_pages:
            if page.page_number == cited_page.page_number:
                continue
            score = _score_quote(normalized_quote, _normalize_text(page.text or ""))
            if score >= _SCORE_THRESHOLD and (
                best_fallback is None
                or score > best_fallback[0]
                or (score == best_fallback[0] and page.page_number < best_fallback[1])
            ):
                best_fallback = (score, page.page_number)

        if best_fallback is not None:
            verified_findings.append(
                _copy_finding(
                    finding,
                    quote_status=QuoteStatus.VERIFIED,
                    match_score=best_fallback[0],
                    page_number=best_fallback[1],
                )
            )
        else:
            verified_findings.append(
                _copy_finding(
                    finding,
                    quote_status=QuoteStatus.UNVERIFIED,
                    match_score=cited_score,
                )
            )

    return verified_findings
