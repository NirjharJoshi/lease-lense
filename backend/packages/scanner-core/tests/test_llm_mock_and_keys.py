from __future__ import annotations

import asyncio
import socket
from dataclasses import FrozenInstanceError
from uuid import uuid4

import pytest
from scanner_core.adapters.env_owner_key_resolver import (
    EnvOwnerKeyResolver,
    LlmConfigurationError,
)
from scanner_core.adapters.mock_llm import MockLlmClient
from scanner_core.llm import LlmClient, PageTriageStatus
from scanner_core.ports import ExtractedPage, ModelRoutingConfig, NormalizedDocument
from scanner_core.rulebooks import IN_RESIDENTIAL_11M_V1
from scanner_core.schemas import ScanReport


def make_page(
    page_number: int,
    mode: str = "digital_text",
    *,
    is_client_redacted: bool = False,
    pii_redactions_count: int = 0,
) -> ExtractedPage:
    return ExtractedPage(
        page_number=page_number,
        mode=mode,  # type: ignore[arg-type]
        text="Sample residential lease page" if mode == "digital_text" else None,
        image_jpeg_bytes=b"jpeg" if mode == "vision_image" else None,
        triage_thumb_bytes=b"thumb" if mode == "vision_image" else None,
        is_client_redacted=is_client_redacted,
        has_pdf_annotations=False,
        has_strikethrough_vectors=False,
        pii_redactions_count=pii_redactions_count,
    )


def make_document(pages: list[ExtractedPage]) -> NormalizedDocument:
    return NormalizedDocument(
        scan_id=uuid4(),
        rulebook_id="in_residential_11m_v1",
        pages=pages,
        pii_redactions_applied=sum(page.pii_redactions_count for page in pages),
    )


def test_env_owner_key_resolver_uses_injected_environment_and_model_routes() -> None:
    resolver = EnvOwnerKeyResolver(
        {
            "LLM_MODE": "openrouter",
            "OPENROUTER_API_KEY_LEASE_LENSE": "owner-secret-key",
            "STAGE1_MODEL_PRIMARY": "provider/triage-primary",
            "STAGE1_MODEL_FALLBACK": "provider/triage-fallback",
            "STAGE2_MODEL_PRIMARY": "provider/analysis-primary",
            "STAGE2_MODEL_FALLBACK": "provider/analysis-fallback",
        }
    )

    config = resolver.resolve()

    assert config.api_key == "owner-secret-key"
    assert config.routing == ModelRoutingConfig(
        stage1_model_primary="provider/triage-primary",
        stage1_model_fallback="provider/triage-fallback",
        stage2_model_primary="provider/analysis-primary",
        stage2_model_fallback="provider/analysis-fallback",
    )
    assert config.routing.stage1_timeout_seconds == 25.0
    assert config.routing.stage2_timeout_seconds == 65.0
    assert "owner-secret-key" not in repr(config)


def test_env_owner_key_resolver_fails_cleanly_when_live_key_is_missing() -> None:
    with pytest.raises(
        LlmConfigurationError, match="OPENROUTER_API_KEY_LEASE_LENSE is required"
    ) as error:
        EnvOwnerKeyResolver({"LLM_MODE": "openrouter"}).resolve()

    assert "None" not in str(error.value)


def test_env_owner_key_resolver_does_not_require_a_key_in_mock_mode() -> None:
    config = EnvOwnerKeyResolver(
        {
            "LLM_MODE": "mock",
            "STAGE1_MODEL_PRIMARY": "test/stage1-primary",
            "STAGE1_MODEL_FALLBACK": "test/stage1-fallback",
            "STAGE2_MODEL_PRIMARY": "test/stage2-primary",
            "STAGE2_MODEL_FALLBACK": "test/stage2-fallback",
        }
    ).resolve()

    assert config.api_key == ""
    assert config.routing.stage1_model_primary == "test/stage1-primary"


def test_model_routing_config_is_immutable_and_rejects_invalid_timeouts() -> None:
    config = ModelRoutingConfig(
        stage1_model_primary="test/stage1-primary",
        stage1_model_fallback="test/stage1-fallback",
        stage2_model_primary="test/stage2-primary",
        stage2_model_fallback="test/stage2-fallback",
    )

    with pytest.raises(FrozenInstanceError):
        config.stage1_model_primary = "changed"  # type: ignore[misc]
    with pytest.raises(ValueError, match="finite positive"):
        ModelRoutingConfig(
            stage1_model_primary="test/stage1-primary",
            stage1_model_fallback="test/stage1-fallback",
            stage2_model_primary="test/stage2-primary",
            stage2_model_fallback="test/stage2-fallback",
            stage1_timeout_seconds=0,
        )


def test_env_owner_key_resolver_requires_model_environment_in_openrouter_mode() -> None:
    with pytest.raises(LlmConfigurationError, match="STAGE1_MODEL_PRIMARY"):
        EnvOwnerKeyResolver(
            {
                "LLM_MODE": "openrouter",
                "OPENROUTER_API_KEY_LEASE_LENSE": "test-owner-key",
            }
        ).resolve()


def test_mock_llm_returns_valid_stage_results_for_input_pages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = [
        make_page(2, is_client_redacted=True, pii_redactions_count=1),
        make_page(5, "vision_image"),
    ]
    document = make_document(pages)
    client: LlmClient = MockLlmClient()

    def fail_network(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("MockLlmClient attempted a network connection")

    monkeypatch.setattr(socket.socket, "connect", fail_network)
    triage = asyncio.run(client.triage_pages(pages))
    report = asyncio.run(client.analyze_document(document, IN_RESIDENTIAL_11M_V1))

    assert [decision.page_number for decision in triage.decisions] == [2, 5]
    assert all(decision.status == "valid_english_lease" for decision in triage.decisions)
    assert all(
        decision.status
        in (
            "valid_english_lease",
            "non_english",
            "irrelevant_junk",
            "unreadable_blurry",
        )
        for decision in triage.decisions
    )
    assert {decision.status for decision in triage.decisions} <= set(PageTriageStatus.__args__)
    assert ScanReport.model_validate(report.model_dump()) == report
    assert report.schema_version == "1.0.0"
    assert report.scan_id == document.scan_id
    assert report.page_summary.total_uploaded == 2
    assert report.page_summary.analyzed_lease_pages == 2
    assert report.page_summary.digital_text_pages == 1
    assert report.page_summary.vision_image_pages == 1
    assert report.page_summary.client_redacted_pages == 1
    assert report.pii_redactions_applied == 1
    assert report.findings == []
    assert report.negotiation_edits == []
    assert report.outreach_drafts is None


def test_mock_llm_stage_delay_is_configurable_and_zero_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    delays: list[float] = []

    async def record_sleep(delay: float) -> None:
        delays.append(delay)

    monkeypatch.setattr("scanner_core.adapters.mock_llm.asyncio.sleep", record_sleep)
    pages = [make_page(1)]
    document = make_document(pages)

    asyncio.run(MockLlmClient().triage_pages(pages))
    asyncio.run(MockLlmClient().analyze_document(document, IN_RESIDENTIAL_11M_V1))
    assert delays == []

    delayed_client = MockLlmClient(stage_delay_seconds=0.125)
    asyncio.run(delayed_client.triage_pages(pages))
    asyncio.run(delayed_client.analyze_document(document, IN_RESIDENTIAL_11M_V1))
    assert delays == [0.125, 0.125]


def test_mock_llm_rejects_invalid_stage_delay() -> None:
    with pytest.raises(ValueError, match="non-negative"):
        MockLlmClient(stage_delay_seconds=-1)
