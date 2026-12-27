"""Audit locked production Python dependencies for copyleft licenses."""

from __future__ import annotations

import re
import subprocess
import sys
from collections.abc import Callable
from importlib import metadata
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
EXPORT_COMMAND = (
    "uv",
    "export",
    "--project",
    str(BACKEND_ROOT),
    "--frozen",
    "--no-dev",
    "--no-emit-workspace",
    "--no-header",
    "--no-annotate",
    "--no-hashes",
)
REQUIREMENT = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^;\s]+)(?:\s*;\s*(.+))?$")
COPYLEFT = re.compile(
    r"\b(?:AGPL|GPL|LGPL)(?:v\d+(?:\.\d+)?)?\b"
    r"|\bGNU (?:Affero |Lesser )?General Public License\b",
    re.IGNORECASE,
)


def is_copyleft_license(label: str) -> bool:
    """Return whether a license label contains an AGPL/GPL/LGPL family license."""
    return COPYLEFT.search(label) is not None


def _export_runtime_requirements() -> str:
    result = subprocess.run(
        EXPORT_COMMAND,
        cwd=BACKEND_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout


def _parse_requirements(exported: str) -> dict[str, tuple[str, bool]]:
    requirements: dict[str, tuple[str, bool]] = {}
    for line in exported.splitlines():
        if not line or line.startswith("#"):
            continue
        match = REQUIREMENT.fullmatch(line)
        if match is None:
            raise ValueError(f"Unrecognized uv export requirement: {line}")
        name, version, marker = match.groups()
        requirements[re.sub(r"[-_.]+", "-", name).lower()] = (version, marker is not None)
    if not requirements:
        raise ValueError("The production dependency export is empty")
    return requirements


def audit_runtime_requirements(
    exported: str,
    lookup: Callable[[str], metadata.Distribution] = metadata.distribution,
) -> tuple[int, list[str]]:
    """Inspect only locked runtime distributions installed for this platform."""
    checked = 0
    violations: list[str] = []
    for name, (version, has_marker) in sorted(_parse_requirements(exported).items()):
        try:
            distribution = lookup(name)
        except metadata.PackageNotFoundError as exc:
            if has_marker:  # The export also includes packages for other platforms.
                continue
            raise RuntimeError(f"Runtime dependency is not installed: {name}") from exc
        if distribution.version != version:
            raise RuntimeError(f"Installed runtime dependency differs from the lockfile: {name}")

        package_metadata = distribution.metadata
        labels = [
            package_metadata.get("License-Expression", ""),
            package_metadata.get("License", ""),
            *(
                classifier
                for classifier in package_metadata.get_all("Classifier", [])
                if classifier.startswith("License ::")
            ),
        ]
        labels = [label for label in labels if label]
        if not labels:
            raise RuntimeError(f"Runtime dependency has no license metadata: {name}")
        checked += 1
        if any(is_copyleft_license(label) for label in labels):
            violations.append(f"{name}=={version}: {', '.join(labels)}")
    return checked, violations


def main() -> int:
    try:
        checked, violations = audit_runtime_requirements(_export_runtime_requirements())
    except (subprocess.CalledProcessError, RuntimeError, ValueError) as exc:
        print(f"Runtime license audit could not complete: {exc}", file=sys.stderr)
        return 1
    for violation in violations:
        print(f"Forbidden runtime license: {violation}", file=sys.stderr)
    print(f"Audited {checked} locked production Python dependencies")
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
