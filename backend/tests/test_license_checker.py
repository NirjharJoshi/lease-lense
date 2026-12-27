from __future__ import annotations

import importlib.util
from email.message import Message
from importlib import metadata
from pathlib import Path
from typing import Any

import pytest


def _load_checker() -> Any:
    script_path = Path(__file__).resolve().parents[1] / "scripts" / "check_licenses.py"
    spec = importlib.util.spec_from_file_location("check_licenses_under_test", script_path)
    if spec is None or spec.loader is None:
        raise AssertionError("Could not load the license checker module")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check_licenses = _load_checker()


@pytest.mark.parametrize("label", ["AGPL-3.0", "GPL-2.0-only", "LGPL-3.0"])
def test_copyleft_licenses_are_rejected(label: str) -> None:
    assert check_licenses.is_copyleft_license(label)


@pytest.mark.parametrize(
    "label", ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "PSF-2.0", "MPL-2.0"]
)
def test_permissive_and_mpl_licenses_are_allowed(label: str) -> None:
    assert not check_licenses.is_copyleft_license(label)


@pytest.mark.parametrize(
    "label", ["GPLv3", "LGPL-2.1-or-later", "GNU Affero General Public License v3"]
)
def test_alternative_copyleft_labels_are_rejected(label: str) -> None:
    assert check_licenses.is_copyleft_license(label)


class _InstalledDistribution:
    def __init__(self, version: str, license_label: str) -> None:
        self.version = version
        self.metadata = Message()
        self.metadata["License-Expression"] = license_label


def test_audit_only_checks_exported_runtime_packages() -> None:
    looked_up: list[str] = []

    def lookup(name: str) -> metadata.Distribution:
        looked_up.append(name)
        return _InstalledDistribution("1.0", "MIT")  # type: ignore[return-value]

    checked, violations = check_licenses.audit_runtime_requirements(
        "runtime-package==1.0\n", lookup
    )

    assert checked == 1
    assert violations == []
    assert looked_up == ["runtime-package"]  # A dev-only package is never exported or looked up.
    assert "--frozen" in check_licenses.EXPORT_COMMAND
    assert "--no-dev" in check_licenses.EXPORT_COMMAND
    assert "--no-emit-workspace" in check_licenses.EXPORT_COMMAND


def test_audit_reports_forbidden_installed_license() -> None:
    def lookup(_name: str) -> metadata.Distribution:
        return _InstalledDistribution("1.0", "MIT OR AGPL-3.0")  # type: ignore[return-value]

    checked, violations = check_licenses.audit_runtime_requirements("bad-package==1.0\n", lookup)

    assert checked == 1
    assert len(violations) == 1
    assert "bad-package==1.0" in violations[0]


def test_audit_skips_uninstalled_platform_specific_dependency() -> None:
    def lookup(name: str) -> metadata.Distribution:
        if name == "other-platform":
            raise metadata.PackageNotFoundError(name)
        return _InstalledDistribution("1.0", "Apache-2.0")  # type: ignore[return-value]

    checked, violations = check_licenses.audit_runtime_requirements(
        "runtime-package==1.0\nother-platform==1.0 ; sys_platform == 'emscripten'\n", lookup
    )

    assert (checked, violations) == (1, [])


def test_audit_fails_if_required_runtime_package_is_missing() -> None:
    def missing(name: str) -> metadata.Distribution:
        raise metadata.PackageNotFoundError(name)

    with pytest.raises(RuntimeError, match="not installed"):
        check_licenses.audit_runtime_requirements("required-package==1.0\n", missing)


def test_audit_fails_if_installed_version_differs_from_lockfile() -> None:
    def lookup(_name: str) -> metadata.Distribution:
        return _InstalledDistribution("2.0", "MIT")  # type: ignore[return-value]

    with pytest.raises(RuntimeError, match="differs from the lockfile"):
        check_licenses.audit_runtime_requirements("required-package==1.0\n", lookup)
