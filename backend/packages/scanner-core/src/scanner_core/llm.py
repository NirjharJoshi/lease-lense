from __future__ import annotations

from collections.abc import Sequence
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field

from scanner_core.ports import ExtractedPage, NormalizedDocument
from scanner_core.rulebooks import RulebookDefinition
from scanner_core.schemas import ScanReport

PageTriageStatus = Literal[
    "valid_english_lease",
    "non_english",
    "irrelevant_junk",
    "unreadable_blurry",
]


class PageTriageDecision(BaseModel):
    """Strict Stage 1 classification for one uploaded page."""

    model_config = ConfigDict(extra="forbid")

    page_number: int = Field(ge=1, le=15)
    status: PageTriageStatus
    reason_note: str = Field(min_length=1, max_length=160)


class Stage1TriageResult(BaseModel):
    """Validated batched Stage 1 decisions."""

    model_config = ConfigDict(extra="forbid")

    decisions: list[PageTriageDecision] = Field(min_length=1, max_length=15)


class LlmClient(Protocol):
    """Internal asynchronous interface for the two analysis stages."""

    async def triage_pages(self, pages: Sequence[ExtractedPage]) -> Stage1TriageResult: ...

    async def analyze_document(
        self, document: NormalizedDocument, rulebook: RulebookDefinition
    ) -> ScanReport: ...
