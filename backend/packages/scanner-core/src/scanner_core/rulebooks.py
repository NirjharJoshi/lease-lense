from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum

from scanner_core.ports import RulebookSpec
from scanner_core.schemas import ClauseCategory, Severity


class SafeguardTier(StrEnum):
    MANDATORY = "mandatory"
    RECOMMENDED = "recommended"
    NONE = "none"


@dataclass(frozen=True, slots=True)
class RuleCategorySpec:
    """Typed red-flag and missing-safeguard rules for one clause category."""

    category: ClauseCategory
    red_flag_trigger: str
    missing_clause_trigger: str | None
    safeguard_tier: SafeguardTier
    typical_severities: tuple[Severity, ...]

    def __post_init__(self) -> None:
        if not self.red_flag_trigger.strip():
            raise ValueError("red_flag_trigger must not be empty")
        if not self.typical_severities:
            raise ValueError("typical_severities must not be empty")
        if self.missing_clause_trigger is not None and not self.missing_clause_trigger.strip():
            raise ValueError("missing_clause_trigger must be non-empty when provided")
        if (self.safeguard_tier == SafeguardTier.NONE) != (
            self.missing_clause_trigger is None
        ):
            raise ValueError("safeguard tier and missing-clause trigger must agree")


@dataclass(frozen=True, slots=True)
class RulebookDefinition(RulebookSpec):
    """Versioned, transport-neutral rulebook definition used by analysis stages."""

    categories: tuple[RuleCategorySpec, ...]

    def __post_init__(self) -> None:
        categories = tuple(spec.category for spec in self.categories)
        if len(categories) != len(set(categories)):
            raise ValueError("rulebook categories must be unique")
        if set(categories) != set(ClauseCategory):
            raise ValueError("rulebook must define every ClauseCategory exactly once")

    def render_prompt_instructions(self) -> str:
        """Render stable instructions in the canonical ClauseCategory order."""
        by_category = {spec.category: spec for spec in self.categories}
        lines = [
            f"Active rulebook: {self.rulebook_id} (version {self.rulebook_version})",
            "Evaluate each category using its red-flag and missing-clause triggers.",
        ]
        for category in ClauseCategory:
            spec = by_category[category]
            missing_trigger = spec.missing_clause_trigger or "No missing-clause finding."
            severities = ", ".join(severity.value for severity in spec.typical_severities)
            lines.extend(
                (
                    f"- {category.value}",
                    f"  Red-flag trigger: {spec.red_flag_trigger}",
                    f"  Missing-clause trigger: {missing_trigger}",
                    f"  Safeguard tier: {spec.safeguard_tier.value}",
                    f"  Typical severities: {severities}",
                )
            )
        return "\n".join(lines)


class UnknownRulebookError(LookupError):
    """Raised when a requested rulebook ID is not registered."""

    def __init__(self, rulebook_id: str) -> None:
        self.rulebook_id = rulebook_id
        super().__init__("Unknown rulebook ID")


IN_RESIDENTIAL_11M_V1 = RulebookDefinition(
    rulebook_id="in_residential_11m_v1",
    rulebook_version="1.0.0",
    categories=(
        RuleCategorySpec(
            category=ClauseCategory.LOCK_IN_TRAP,
            red_flag_trigger=(
                "One-sided tenant-only lock-in, forfeiture of entire deposit on early exit, "
                "lock-in > 6 months on an 11-month lease without mutual penalty."
            ),
            missing_clause_trigger=None,
            safeguard_tier=SafeguardTier.NONE,
            typical_severities=(Severity.HIGH,),
        ),
        RuleCategorySpec(
            category=ClauseCategory.DEPOSIT_REFUND_TERMS,
            red_flag_trigger=(
                'Vague refund timeline ("subject to inspection/satisfaction"), arbitrary '
                "forfeiture, undisclosed interest/deduction rules, deposit > 3–6 months "
                "without cap clarity."
            ),
            missing_clause_trigger=(
                "No explicit refund timeline (e.g., within 15–30 days of key handover) "
                "or itemized deduction rule."
            ),
            safeguard_tier=SafeguardTier.MANDATORY,
            typical_severities=(Severity.HIGH,),
        ),
        RuleCategorySpec(
            category=ClauseCategory.PAINTING_REPAIR_DEDUCTIONS,
            red_flag_trigger=(
                "Mandatory flat 1-month rent painting/cleaning deduction regardless of flat "
                'condition or wear-and-tear, or undefined "restoration to original new condition".'
            ),
            missing_clause_trigger="No explicit exemption for normal wear and tear.",
            safeguard_tier=SafeguardTier.RECOMMENDED,
            typical_severities=(Severity.HIGH, Severity.MEDIUM),
        ),
        RuleCategorySpec(
            category=ClauseCategory.NOTICE_PERIOD_ASYMMETRY,
            red_flag_trigger=(
                "Tenant required to give 2–3 months' notice while landlord gives 15–30 days "
                "(or zero notice), or notice prohibited during lock-in without mutual parity."
            ),
            missing_clause_trigger="Missing clear notice period for termination by either party.",
            safeguard_tier=SafeguardTier.MANDATORY,
            typical_severities=(Severity.HIGH, Severity.MEDIUM),
        ),
        RuleCategorySpec(
            category=ClauseCategory.RENT_ESCALATION,
            red_flag_trigger=(
                "Automatic renewal escalation > 10% (standard urban Indian norm: 5%–10%), "
                "unilateral mid-term rent hike, or compounding penalty interest > 18% p.a. "
                "on minor delays."
            ),
            missing_clause_trigger=None,
            safeguard_tier=SafeguardTier.NONE,
            typical_severities=(Severity.MEDIUM, Severity.HIGH),
        ),
        RuleCategorySpec(
            category=ClauseCategory.LANDLORD_ENTRY_PRIVACY,
            red_flag_trigger=(
                'Landlord/agent entry "at any time without notice", mandatory spare key '
                "retention without consent rules, or unrestricted inspection rights."
            ),
            missing_clause_trigger=(
                "No prior notice requirement (e.g., 24–48 hrs) for landlord visits."
            ),
            safeguard_tier=SafeguardTier.RECOMMENDED,
            typical_severities=(Severity.MEDIUM,),
        ),
        RuleCategorySpec(
            category=ClauseCategory.SOCIETY_MAINTENANCE_PASSTHROUGH,
            red_flag_trigger=(
                "Tenant forced to pay RWA sinking fund, corpus fund, property tax, "
                "non-occupancy charges, or capital society assessments (beyond routine "
                "monthly maintenance)."
            ),
            missing_clause_trigger=(
                "Ambiguous split between rent and monthly society maintenance."
            ),
            safeguard_tier=SafeguardTier.RECOMMENDED,
            typical_severities=(Severity.MEDIUM,),
        ),
        RuleCategorySpec(
            category=ClauseCategory.MAJOR_STRUCTURAL_REPAIRS,
            red_flag_trigger=(
                "Tenant made liable for plumbing lines, electrical wiring, roof leakage, "
                "seepage, or structural/civil repairs."
            ),
            missing_clause_trigger=(
                "No clear clause placing structural/major repairs on landlord."
            ),
            safeguard_tier=SafeguardTier.RECOMMENDED,
            typical_severities=(Severity.HIGH, Severity.MEDIUM),
        ),
        RuleCategorySpec(
            category=ClauseCategory.SUBLETTING_GUEST_RESTRICTIONS,
            red_flag_trigger=(
                "Blanket ban on family/overnight guests, opposite-gender visitors, or "
                "landlord-vetoed short stays (beyond reasonable anti-subletting clauses)."
            ),
            missing_clause_trigger=None,
            safeguard_tier=SafeguardTier.NONE,
            typical_severities=(Severity.LOW, Severity.MEDIUM),
        ),
        RuleCategorySpec(
            category=ClauseCategory.UNILATERAL_EVICTION_FORFEITURE,
            red_flag_trigger=(
                "Immediate eviction without cure period for minor rent delay (e.g., 3–5 days), "
                "disconnecting water/electricity, or seizing tenant belongings."
            ),
            missing_clause_trigger=None,
            safeguard_tier=SafeguardTier.NONE,
            typical_severities=(Severity.HIGH,),
        ),
        RuleCategorySpec(
            category=ClauseCategory.FIXTURE_INVENTORY_GAP,
            red_flag_trigger=(
                'Clause holding tenant liable for appliances/fittings ("good working condition") '
                "while referencing an empty or absent annexure."
            ),
            missing_clause_trigger=(
                "No itemized fixture/appliance inventory list attached or referenced "
                "(risk of false damage claims at move-out)."
            ),
            safeguard_tier=SafeguardTier.MANDATORY,
            typical_severities=(Severity.MEDIUM,),
        ),
        RuleCategorySpec(
            category=ClauseCategory.OTHER_UNFAIR_CLAUSE,
            red_flag_trigger=(
                "Catch-all for genuine non-standard traps (e.g., excessive late fees, tenant "
                "paying stamp/brokerage renewal fees unilaterally, forced arbitration in "
                "distant city)."
            ),
            missing_clause_trigger=None,
            safeguard_tier=SafeguardTier.NONE,
            typical_severities=(Severity.LOW, Severity.MEDIUM, Severity.HIGH),
        ),
    ),
)


class InMemoryRulebookRegistry:
    """In-memory registry, seeded with the MVP Indian residential rulebook."""

    __slots__ = ("_rulebooks",)

    def __init__(self, additional_rulebooks: Iterable[RulebookDefinition] = ()) -> None:
        self._rulebooks: dict[str, RulebookDefinition] = {
            IN_RESIDENTIAL_11M_V1.rulebook_id: IN_RESIDENTIAL_11M_V1
        }
        for definition in additional_rulebooks:
            self.register(definition)

    def register(self, definition: RulebookDefinition) -> None:
        if definition.rulebook_id in self._rulebooks:
            raise ValueError("rulebook ID is already registered")
        self._rulebooks[definition.rulebook_id] = definition

    def get(self, rulebook_id: str) -> RulebookDefinition:
        try:
            return self._rulebooks[rulebook_id]
        except KeyError:
            raise UnknownRulebookError(rulebook_id) from None
