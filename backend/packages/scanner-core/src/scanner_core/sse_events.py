from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

from scanner_core.schemas import ScanReport, SkippedPage, SkipReason


class SseErrorCode(StrEnum):
    QUEUE_TIMEOUT = "QUEUE_TIMEOUT"
    PDF_CORRUPT_OR_ENCRYPTED = "PDF_CORRUPT_OR_ENCRYPTED"
    NO_VALID_ENGLISH_LEASE_PAGES = "NO_VALID_ENGLISH_LEASE_PAGES"
    LLM_PROVIDER_UNAVAILABLE = "LLM_PROVIDER_UNAVAILABLE"
    ANALYSIS_SCHEMA_ERROR = "ANALYSIS_SCHEMA_ERROR"
    INTERNAL_ERROR = "INTERNAL_ERROR"


class SseQueuedEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: Literal["queued"]
    message: str = Field(min_length=1)
    wait_timeout_seconds: int = Field(gt=0)


class SseValidatingEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: Literal["validating"]
    message: str = Field(min_length=1)
    total_pages: int = Field(ge=1, le=15)


class SseExtractingEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: Literal["extracting"]
    message: str = Field(min_length=1)
    pages_processed: int = Field(ge=1, le=15)
    text_pages: int = Field(ge=0, le=15)
    vision_pages: int = Field(ge=0, le=15)


class SsePageDecision(BaseModel):
    """A privacy-safe page disposition suitable for the live activity trail."""

    model_config = ConfigDict(extra="forbid")

    page_number: int = Field(ge=1, le=15)
    outcome: Literal["kept", "skipped"]
    reason: SkipReason | None

    @model_validator(mode="after")
    def validate_reason_consistency(self) -> SsePageDecision:
        if self.outcome == "kept" and self.reason is not None:
            raise ValueError("kept pages cannot have a skip reason")
        if self.outcome == "skipped" and self.reason is None:
            raise ValueError("skipped pages must have a fixed skip reason")
        return self


class SseTriagingPagesEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: Literal["triaging_pages"]
    message: str = Field(min_length=1)
    valid_pages: int = Field(ge=0, le=15)
    skipped_pages: int = Field(ge=0, le=15)
    page_decisions: list[SsePageDecision] = Field(max_length=15)

    @model_validator(mode="after")
    def validate_page_decisions(self) -> SseTriagingPagesEvent:
        page_numbers = [decision.page_number for decision in self.page_decisions]
        if len(set(page_numbers)) != len(page_numbers):
            raise ValueError("page decisions must not repeat page numbers")
        if sum(decision.outcome == "kept" for decision in self.page_decisions) != self.valid_pages:
            raise ValueError("valid_pages must match the kept page decisions")
        if (
            sum(decision.outcome == "skipped" for decision in self.page_decisions)
            != self.skipped_pages
        ):
            raise ValueError("skipped_pages must match the skipped page decisions")
        return self


class SseAnalyzingClausesEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: Literal["analyzing_clauses"]
    message: str = Field(min_length=1)


class SseVerifyingQuotesEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: Literal["verifying_quotes"]
    message: str = Field(min_length=1)


class SseDoneEvent(ScanReport):
    """The terminal done payload is the canonical ScanReport JSON body."""

    model_config = ConfigDict(extra="forbid")


class SseErrorEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    error_code: SseErrorCode
    message: str = Field(min_length=1)
    retryable: bool
    skipped_pages: list[SkippedPage] | None = None


type SseEventPayload = (
    SseQueuedEvent
    | SseValidatingEvent
    | SseExtractingEvent
    | SseTriagingPagesEvent
    | SseAnalyzingClausesEvent
    | SseVerifyingQuotesEvent
    | SseDoneEvent
    | SseErrorEvent
)

SSE_EVENT_PAYLOAD_ADAPTER: TypeAdapter[SseEventPayload] = TypeAdapter(SseEventPayload)
