from __future__ import annotations

from dataclasses import replace

import pytest
from scanner_core.rulebooks import (
    IN_RESIDENTIAL_11M_V1,
    InMemoryRulebookRegistry,
    RuleCategorySpec,
    SafeguardTier,
    UnknownRulebookError,
)
from scanner_core.schemas import ClauseCategory, Severity


def test_default_rulebook_covers_every_clause_category_with_triggers() -> None:
    assert len(IN_RESIDENTIAL_11M_V1.categories) == len(ClauseCategory) == 12
    assert {spec.category for spec in IN_RESIDENTIAL_11M_V1.categories} == set(ClauseCategory)
    assert all(spec.red_flag_trigger.strip() for spec in IN_RESIDENTIAL_11M_V1.categories)
    assert all(spec.typical_severities for spec in IN_RESIDENTIAL_11M_V1.categories)

    by_category = {spec.category: spec for spec in IN_RESIDENTIAL_11M_V1.categories}
    assert by_category[ClauseCategory.DEPOSIT_REFUND_TERMS].missing_clause_trigger == (
        "No explicit refund timeline (e.g., within 15–30 days of key handover) "
        "or itemized deduction rule."
    )
    assert by_category[ClauseCategory.NOTICE_PERIOD_ASYMMETRY].missing_clause_trigger == (
        "Missing clear notice period for termination by either party."
    )
    assert by_category[ClauseCategory.FIXTURE_INVENTORY_GAP].missing_clause_trigger == (
        "No itemized fixture/appliance inventory list attached or referenced "
        "(risk of false damage claims at move-out)."
    )
    assert by_category[ClauseCategory.OTHER_UNFAIR_CLAUSE].typical_severities == (
        Severity.LOW,
        Severity.MEDIUM,
        Severity.HIGH,
    )


def test_default_rulebook_assigns_required_safeguard_tiers() -> None:
    by_category = {spec.category: spec for spec in IN_RESIDENTIAL_11M_V1.categories}
    mandatory = {
        ClauseCategory.DEPOSIT_REFUND_TERMS,
        ClauseCategory.NOTICE_PERIOD_ASYMMETRY,
        ClauseCategory.FIXTURE_INVENTORY_GAP,
    }
    recommended = {
        ClauseCategory.PAINTING_REPAIR_DEDUCTIONS,
        ClauseCategory.LANDLORD_ENTRY_PRIVACY,
        ClauseCategory.SOCIETY_MAINTENANCE_PASSTHROUGH,
        ClauseCategory.MAJOR_STRUCTURAL_REPAIRS,
    }
    not_flagged_when_absent = {
        ClauseCategory.LOCK_IN_TRAP,
        ClauseCategory.RENT_ESCALATION,
        ClauseCategory.SUBLETTING_GUEST_RESTRICTIONS,
        ClauseCategory.UNILATERAL_EVICTION_FORFEITURE,
        ClauseCategory.OTHER_UNFAIR_CLAUSE,
    }

    assert {
        category
        for category, spec in by_category.items()
        if spec.safeguard_tier == SafeguardTier.MANDATORY
    } == mandatory
    assert {
        category
        for category, spec in by_category.items()
        if spec.safeguard_tier == SafeguardTier.RECOMMENDED
    } == recommended
    assert {
        category
        for category, spec in by_category.items()
        if spec.safeguard_tier == SafeguardTier.NONE
    } == not_flagged_when_absent
    assert all(
        by_category[category].missing_clause_trigger is None
        for category in not_flagged_when_absent
    )


def test_rulebook_prompt_rendering_is_deterministic_and_canonical() -> None:
    rendered = IN_RESIDENTIAL_11M_V1.render_prompt_instructions()

    assert rendered == IN_RESIDENTIAL_11M_V1.render_prompt_instructions()
    category_positions = [rendered.index(f"- {category.value}\n") for category in ClauseCategory]
    assert category_positions == sorted(category_positions)
    assert "Safeguard tier: mandatory" in rendered
    assert "Typical severities: Low, Medium, High" in rendered
    assert "No missing-clause finding." in rendered


def test_registry_registers_default_and_accepts_additional_rulebooks() -> None:
    registry = InMemoryRulebookRegistry()
    extra_rulebook = replace(IN_RESIDENTIAL_11M_V1, rulebook_id="test_rulebook")
    registry.register(extra_rulebook)

    assert registry.get("in_residential_11m_v1") is IN_RESIDENTIAL_11M_V1
    assert registry.get("test_rulebook") is extra_rulebook
    assert "test_rulebook" in extra_rulebook.render_prompt_instructions()


def test_registry_raises_typed_error_for_unknown_rulebook() -> None:
    registry = InMemoryRulebookRegistry()

    with pytest.raises(UnknownRulebookError) as exc_info:
        registry.get("unknown_rulebook")

    assert exc_info.value.rulebook_id == "unknown_rulebook"


def test_rulebook_definition_rejects_incomplete_category_coverage() -> None:
    incomplete = IN_RESIDENTIAL_11M_V1.categories[:-1]

    with pytest.raises(ValueError, match="every ClauseCategory"):
        replace(IN_RESIDENTIAL_11M_V1, categories=incomplete)


def test_rule_category_spec_rejects_safeguard_without_missing_trigger() -> None:
    with pytest.raises(ValueError, match="must agree"):
        RuleCategorySpec(
            category=ClauseCategory.LOCK_IN_TRAP,
            red_flag_trigger="A tenant-only lock-in clause.",
            missing_clause_trigger=None,
            safeguard_tier=SafeguardTier.MANDATORY,
            typical_severities=(Severity.HIGH,),
        )
