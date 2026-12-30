from __future__ import annotations

import json
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, cast

import pytest
from scanner_core.extraction.validators import validate_images, validate_pdf_bytes
from scanner_core.pipeline import ScanPipeline, build_scan_pipeline

FIXTURE_DIR = Path(__file__).resolve().parents[1] / "fixtures" / "leases"
FixtureFormat = Literal["pdf", "jpeg"]


@dataclass(frozen=True)
class LeaseFixture:
    """Manifest entry and validated raw upload bytes for one synthetic lease."""

    fixture_id: str
    format: FixtureFormat
    expected_page_count: int
    uploads: tuple[bytes, ...]


def _manifest_entries() -> list[dict[str, Any]]:
    manifest_path = FIXTURE_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict):
        raise ValueError("Lease fixture manifest must be a JSON object.")
    entries = manifest.get("fixtures")
    if not isinstance(entries, list) or not all(isinstance(entry, dict) for entry in entries):
        raise ValueError("Lease fixture manifest must contain a fixtures array of objects.")
    return cast(list[dict[str, Any]], entries)


def lease_fixture_ids() -> tuple[str, ...]:
    """Return fixture IDs in manifest order."""
    fixture_ids = [entry.get("fixture_id") for entry in _manifest_entries()]
    if not all(isinstance(fixture_id, str) and fixture_id for fixture_id in fixture_ids):
        raise ValueError("Every lease fixture manifest entry must have a non-empty fixture_id.")
    return tuple(cast(str, fixture_id) for fixture_id in fixture_ids)


def load_lease_fixture(fixture_id: str) -> LeaseFixture:
    """Load and validate raw upload bytes for a manifest-indexed synthetic lease."""
    entry = next(
        (item for item in _manifest_entries() if item.get("fixture_id") == fixture_id),
        None,
    )
    if entry is None:
        raise KeyError(f"Unknown lease fixture: {fixture_id}")

    expected_page_count = entry.get("expected_page_count")
    if (
        not isinstance(expected_page_count, int)
        or isinstance(expected_page_count, bool)
        or not 1 <= expected_page_count <= 15
    ):
        raise ValueError(f"Invalid expected page count for lease fixture {fixture_id}.")

    paths_value = entry.get("paths")
    if (
        not isinstance(paths_value, list)
        or not paths_value
        or not all(isinstance(path, str) and path for path in paths_value)
    ):
        raise ValueError(f"Invalid asset paths for lease fixture {fixture_id}.")

    fixture_root = FIXTURE_DIR.resolve()
    asset_paths: list[Path] = []
    for raw_path in cast(list[str], paths_value):
        relative_path = Path(raw_path)
        resolved_path = (fixture_root / relative_path).resolve()
        if relative_path.is_absolute() or not resolved_path.is_relative_to(fixture_root):
            raise ValueError(f"Unsafe asset path for lease fixture {fixture_id}.")
        if not resolved_path.is_file():
            raise FileNotFoundError(f"Missing asset for lease fixture {fixture_id}.")
        asset_paths.append(resolved_path)

    uploads = tuple(path.read_bytes() for path in asset_paths)
    fixture_format = entry.get("format")
    if fixture_format == "pdf":
        if len(uploads) != 1:
            raise ValueError(f"PDF fixture {fixture_id} must contain exactly one asset.")
        actual_page_count = validate_pdf_bytes(uploads[0], max_pages=15)
        if actual_page_count != expected_page_count:
            raise ValueError(f"Unexpected page count for lease fixture {fixture_id}.")
        normalized_format: FixtureFormat = "pdf"
    elif fixture_format == "jpeg":
        if len(uploads) != expected_page_count:
            raise ValueError(f"Unexpected image count for lease fixture {fixture_id}.")
        validate_images(uploads, max_pages=15)
        normalized_format = "jpeg"
    else:
        raise ValueError(f"Unsupported format for lease fixture {fixture_id}.")

    return LeaseFixture(
        fixture_id=fixture_id,
        format=normalized_format,
        expected_page_count=expected_page_count,
        uploads=uploads,
    )


def _require_openrouter_api_key() -> str:
    api_key = os.environ.get("OPENROUTER_API_KEY_LEASE_LENSE", "").strip()
    if not api_key:
        raise pytest.UsageError(
            "OPENROUTER_API_KEY_LEASE_LENSE is required to run tests marked live_eval. "
            "Set it only for an explicitly requested live eval run."
        )
    return api_key


def pytest_collection_finish(session: pytest.Session) -> None:
    """Fail before live tests run if the owner-funded OpenRouter key is missing."""
    selected_live_tests = [
        item for item in session.items if item.get_closest_marker("live_eval") is not None
    ]
    if selected_live_tests:
        _require_openrouter_api_key()


@pytest.fixture(scope="session")
def lease_fixture_loader() -> Callable[[str], LeaseFixture]:
    """Provide the manifest-backed lease fixture loader to eval tests."""
    return load_lease_fixture


@pytest.fixture(scope="session")
def lease_fixture_ids_in_manifest() -> tuple[str, ...]:
    """Provide every manifest fixture ID, including the stress fixture."""
    return lease_fixture_ids()


@pytest.fixture(scope="session")
def live_scan_pipeline() -> ScanPipeline:
    """Build the live OpenRouter pipeline using the configured provider policy."""
    api_key = _require_openrouter_api_key()
    environment = os.environ.copy()
    environment["LLM_MODE"] = "openrouter"
    environment["OPENROUTER_API_KEY_LEASE_LENSE"] = api_key
    return build_scan_pipeline(environment=environment)
