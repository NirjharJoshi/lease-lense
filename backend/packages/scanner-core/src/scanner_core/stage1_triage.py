from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from scanner_core.llm import LlmClient, PageTriageDecision
from scanner_core.ports import ExtractedPage
from scanner_core.schemas import SkippedPage, SkipReason
from scanner_core.sse_events import SseErrorCode


@dataclass(slots=True)
class Stage1TriageSelection:
    """The original pages retained for analysis and pages excluded by triage."""

    valid_pages: list[ExtractedPage]
    skipped_pages: list[SkippedPage]


class NoValidLeasePagesError(RuntimeError):
    """Stage 1 found no English lease pages suitable for analysis."""

    def __init__(self, skipped_pages: list[SkippedPage]) -> None:
        self.error_code = SseErrorCode.NO_VALID_ENGLISH_LEASE_PAGES
        self.skipped_pages = skipped_pages
        super().__init__("No valid English lease pages remain after triage.")


async def triage_lease_pages(
    llm_client: LlmClient,
    pages: Sequence[ExtractedPage],
) -> Stage1TriageSelection:
    """Run one Stage 1 triage and return ordered valid and skipped pages."""

    ordered_pages = sorted(pages, key=lambda page: page.page_number)
    if not ordered_pages:
        raise NoValidLeasePagesError([])

    page_numbers = [page.page_number for page in ordered_pages]
    if len(set(page_numbers)) != len(page_numbers):
        raise ValueError("Stage 1 input contains duplicate page numbers.")

    triage_result = await llm_client.triage_pages(ordered_pages)
    decisions_by_page: dict[int, PageTriageDecision] = {}
    for decision in triage_result.decisions:
        if decision.page_number in decisions_by_page:
            raise ValueError("Stage 1 returned duplicate page decisions.")
        decisions_by_page[decision.page_number] = decision

    if set(decisions_by_page) != set(page_numbers):
        raise ValueError("Stage 1 decisions do not match the submitted pages.")

    valid_pages: list[ExtractedPage] = []
    skipped_pages: list[SkippedPage] = []
    for page in ordered_pages:
        decision = decisions_by_page[page.page_number]
        if decision.status == "valid_english_lease":
            valid_pages.append(page)
            continue
        skipped_pages.append(
            SkippedPage(
                page_number=page.page_number,
                reason=SkipReason(decision.status),
                note=decision.reason_note,
            )
        )

    if not valid_pages:
        raise NoValidLeasePagesError(skipped_pages)

    return Stage1TriageSelection(
        valid_pages=valid_pages,
        skipped_pages=skipped_pages,
    )
