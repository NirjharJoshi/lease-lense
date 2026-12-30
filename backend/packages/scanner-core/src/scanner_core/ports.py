from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from math import isfinite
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
class ModelRoutingConfig:
    """Immutable model selection and timeout policy for both analysis stages."""

    stage1_model_primary: str = "openai/gpt-6-luna-20260922"
    stage1_model_fallback: str = "openai/gpt-6-luna-20260922"
    stage2_model_primary: str = "openai/gpt-6-luna-20260922"
    stage2_model_fallback: str = "openai/gpt-6-luna-20260922"
    stage1_timeout_seconds: float = 25.0
    stage2_timeout_seconds: float = 65.0

    def __post_init__(self) -> None:
        model_names = (
            self.stage1_model_primary,
            self.stage1_model_fallback,
            self.stage2_model_primary,
            self.stage2_model_fallback,
        )
        if any(not model.strip() for model in model_names):
            raise ValueError("Model names must be non-empty")
        timeouts = (self.stage1_timeout_seconds, self.stage2_timeout_seconds)
        if any(not isfinite(timeout) or timeout <= 0 for timeout in timeouts):
            raise ValueError("Stage timeouts must be finite positive numbers")

    @classmethod
    def from_environment(cls, environment: Mapping[str, str]) -> ModelRoutingConfig:
        defaults = cls()
        return cls(
            stage1_model_primary=environment.get(
                "STAGE1_MODEL_PRIMARY", defaults.stage1_model_primary
            ).strip()
            or defaults.stage1_model_primary,
            stage1_model_fallback=environment.get(
                "STAGE1_MODEL_FALLBACK", defaults.stage1_model_fallback
            ).strip()
            or defaults.stage1_model_fallback,
            stage2_model_primary=environment.get(
                "STAGE2_MODEL_PRIMARY", defaults.stage2_model_primary
            ).strip()
            or defaults.stage2_model_primary,
            stage2_model_fallback=environment.get(
                "STAGE2_MODEL_FALLBACK", defaults.stage2_model_fallback
            ).strip()
            or defaults.stage2_model_fallback,
            stage1_timeout_seconds=defaults.stage1_timeout_seconds,
            stage2_timeout_seconds=defaults.stage2_timeout_seconds,
        )


@dataclass(frozen=True, slots=True)
class LlmProviderConfig:
    """Provider-neutral credentials and model routing configuration."""

    api_key: str = field(repr=False)
    routing: ModelRoutingConfig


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
