from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal, Protocol
from uuid import UUID

from scanner_core.schemas import ScanReport

if TYPE_CHECKING:
    from scanner_core.rulebooks import RulebookDefinition


@dataclass(slots=True)
class ExtractedPage:
    """One sanitized page extracted from an uploaded lease."""

    page_number: int
    mode: Literal["digital_text", "vision_image"]
    text: str | None
    image_jpeg_bytes: bytes | None
    triage_thumb_bytes: bytes | None
    is_client_redacted: bool
    has_pdf_annotations: bool
    has_strikethrough_vectors: bool
    pii_redactions_count: int


@dataclass(slots=True)
class NormalizedDocument:
    """Transport-neutral, ordered representation passed through the scan pipeline."""

    scan_id: UUID
    rulebook_id: str
    pages: list[ExtractedPage]
    pii_redactions_applied: int


@dataclass(frozen=True, slots=True)
class RulebookSpec:
    """Minimal typed identity for a versioned rulebook implementation."""

    rulebook_id: str
    rulebook_version: str


@dataclass(frozen=True, slots=True)
class LlmProviderConfig:
    """Provider-neutral credentials and model routing configuration."""

    api_key: str
    stage1_model: str
    stage1_fallback_model: str
    stage2_model: str
    stage2_fallback_model: str


class DocumentExtractor(Protocol):
    def extract_pdf(
        self,
        pdf_bytes: bytes,
        page_overrides: dict[int, bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]: ...

    def extract_images(
        self,
        images: list[bytes],
        max_pages: int = 15,
    ) -> list[ExtractedPage]: ...


class PiiSanitizer(Protocol):
    def scrub_text(self, text: str) -> tuple[str, int]: ...

    def scrub_report(self, report: ScanReport) -> tuple[ScanReport, int]: ...


class RulebookRegistry(Protocol):
    def get(self, rulebook_id: str) -> RulebookDefinition: ...


class LlmKeyResolver(Protocol):
    def resolve(self) -> LlmProviderConfig: ...


class ReportStore(Protocol):
    async def save(self, report: ScanReport) -> None: ...
