from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Severity(StrEnum):
    HIGH = "High"
    MEDIUM = "Medium"
    LOW = "Low"


class FindingType(StrEnum):
    RED_FLAG = "red_flag"
    MISSING_CLAUSE = "missing_clause"


class QuoteStatus(StrEnum):
    VERIFIED = "verified"
    UNVERIFIED = "unverified"
    VISUAL_UNVERIFIED = "visual_unverified"
    NOT_APPLICABLE = "not_applicable"


class ClauseCategory(StrEnum):
    LOCK_IN_TRAP = "lock_in_trap"
    DEPOSIT_REFUND_TERMS = "deposit_refund_terms"
    PAINTING_REPAIR_DEDUCTIONS = "painting_repair_deductions"
    NOTICE_PERIOD_ASYMMETRY = "notice_period_asymmetry"
    RENT_ESCALATION = "rent_escalation"
    LANDLORD_ENTRY_PRIVACY = "landlord_entry_privacy"
    SOCIETY_MAINTENANCE_PASSTHROUGH = "society_maintenance_passthrough"
    MAJOR_STRUCTURAL_REPAIRS = "major_structural_repairs"
    SUBLETTING_GUEST_RESTRICTIONS = "subletting_guest_restrictions"
    UNILATERAL_EVICTION_FORFEITURE = "unilateral_eviction_forfeiture"
    FIXTURE_INVENTORY_GAP = "fixture_inventory_gap"
    OTHER_UNFAIR_CLAUSE = "other_unfair_clause"


class SkipReason(StrEnum):
    NON_ENGLISH = "non_english"
    IRRELEVANT_JUNK = "irrelevant_junk"
    UNREADABLE_BLURRY = "unreadable_blurry"


class SkippedPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page_number: int = Field(ge=1, le=15)
    reason: SkipReason
    note: str = Field(min_length=1, max_length=160)


class HandwritingWarning(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page_number: int = Field(ge=1, le=15)
    warning_type: Literal["handwritten_margin_note", "strikethrough_edit", "pdf_annotation"]
    note: str = Field(min_length=1, max_length=200)


class SourceReference(BaseModel):
    model_config = ConfigDict(extra="forbid")

    page_number: int | None = Field(default=None, ge=1, le=15)
    clause_label: str | None = Field(default=None, max_length=64)
    verbatim_quote: str | None = Field(default=None, max_length=600)


class Finding(BaseModel):
    model_config = ConfigDict(extra="forbid")

    finding_id: str = Field(pattern=r"^F\d{2}$")
    finding_type: FindingType
    clause_category: ClauseCategory
    severity: Severity
    title: str = Field(min_length=5, max_length=110)
    plain_english_impact: str = Field(min_length=15, max_length=450)
    source_ref: SourceReference
    quote_status: QuoteStatus
    match_score: int | None = Field(default=None, ge=0, le=100)

    @model_validator(mode="after")
    def validate_reference_consistency(self) -> Finding:
        if self.finding_type == FindingType.MISSING_CLAUSE:
            if self.quote_status != QuoteStatus.NOT_APPLICABLE:
                raise ValueError("missing_clause must use quote_status='not_applicable'")
        elif self.source_ref.page_number is None or not self.source_ref.verbatim_quote:
            raise ValueError("red_flag requires page_number and verbatim_quote")
        return self


class NegotiationEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    finding_id: str = Field(pattern=r"^F\d{2}$")
    priority_rank: int = Field(ge=1, le=4)
    clause_category: ClauseCategory
    original_clause: str = Field(min_length=3, max_length=600)
    suggested_clause: str = Field(min_length=15, max_length=700)
    short_rationale: str = Field(min_length=10, max_length=240)


class EmailDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subject: str = Field(min_length=5, max_length=140)
    body: str = Field(min_length=30, max_length=2500)


class ToneDraftPair(BaseModel):
    model_config = ConfigDict(extra="forbid")

    soft: str = Field(min_length=30, max_length=1800)
    firm: str = Field(min_length=30, max_length=1800)


class EmailTonePair(BaseModel):
    model_config = ConfigDict(extra="forbid")

    soft: EmailDraft
    firm: EmailDraft


class OutreachDrafts(BaseModel):
    model_config = ConfigDict(extra="forbid")

    whatsapp: ToneDraftPair
    email: EmailTonePair


class PageSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total_uploaded: int = Field(ge=1, le=15)
    analyzed_lease_pages: int = Field(ge=1, le=15)
    digital_text_pages: int = Field(ge=0, le=15)
    vision_image_pages: int = Field(ge=0, le=15)
    client_redacted_pages: int = Field(ge=0, le=15)
    skipped_pages_count: int = Field(ge=0, le=14)


class ScanReport(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["1.0.0"] = "1.0.0"
    scan_id: UUID
    scanned_at: datetime
    rulebook_id: str = "in_residential_11m_v1"
    rulebook_version: str = "1.0.0"
    overall_confidence: Literal["high", "medium", "low"]
    page_summary: PageSummary
    skipped_pages: list[SkippedPage] = Field(default_factory=list)
    handwriting_warnings: list[HandwritingWarning] = Field(default_factory=list)
    findings: list[Finding] = Field(default_factory=list, max_length=12)
    negotiation_edits: list[NegotiationEdit] = Field(default_factory=list, max_length=4)
    outreach_drafts: OutreachDrafts | None = None
    pii_redactions_applied: int = Field(ge=0)
    legal_disclaimer: str = (
        "Informational review only, not legal advice. Verify flagged clauses against your "
        "original signed agreement and consult a qualified advocate for binding legal guidance."
    )
