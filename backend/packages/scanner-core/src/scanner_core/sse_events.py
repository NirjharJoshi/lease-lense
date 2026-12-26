from __future__ import annotations

from enum import StrEnum
from typing import Literal, TypeAlias

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

from scanner_core.schemas import ScanReport, SkippedPage


class SseErrorCode(StrEnum):
    QUEUE_TIMEOUT = "QUEUE_TIMEOUT"
    PDF_CORRUPT_OR_ENCRYPTED = "PDF_CORRUPT_OR_ENCRYPTED"
    NO_VALID_ENGLISH_LEASE_PAGES = "NO_VALID_ENGLISH_LEASE_PAGES"
    ZDR_PROVIDER_UNAVAILABLE = "ZDR_PROVIDER_UNAVAILABLE"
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


class SseTriagingPagesEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: Literal["triaging_pages"]
    message: str = Field(min_length=1)
    valid_pages: int = Field(ge=0, le=15)
    skipped_pages: int = Field(ge=0, le=15)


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


SseEventPayload: TypeAlias = (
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
