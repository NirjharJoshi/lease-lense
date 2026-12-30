from __future__ import annotations

import asyncio
import os
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from scanner_core.pipeline import ScanPipeline, build_scan_pipeline

BACKEND_DIR = Path(__file__).resolve().parents[2]


def test_manifest_fixtures_load_and_execute_with_mock(
    lease_fixture_loader: Callable[[str], Any],
    lease_fixture_ids_in_manifest: tuple[str, ...],
) -> None:
    # The manifest currently indexes seven core leases plus the 15-page stress fixture.
    assert len(lease_fixture_ids_in_manifest) >= 7
    fixtures = [lease_fixture_loader(fixture_id) for fixture_id in lease_fixture_ids_in_manifest]
    assert {fixture.fixture_id for fixture in fixtures} == set(lease_fixture_ids_in_manifest)

    pipeline = build_scan_pipeline(environment={"LLM_MODE": "mock"})

    async def scan_all_fixtures() -> None:
        for fixture in fixtures:
            assert sum(len(upload) for upload in fixture.uploads) < 15 * 1024 * 1024
            if fixture.format == "pdf":
                assert len(fixture.uploads) == 1
                report = await pipeline.scan_pdf(fixture.uploads[0])
            else:
                report = await pipeline.scan_images(fixture.uploads)
            assert report.page_summary.total_uploaded == fixture.expected_page_count

    asyncio.run(scan_all_fixtures())


def test_default_pytest_deselects_live_eval_tests(tmp_path: Path) -> None:
    probe = tmp_path / "test_marker_isolation.py"
    probe.write_text(
        "import pytest\n\n"
        "@pytest.mark.live_eval\n"
        "def test_live_case():\n    pass\n\n"
        "def test_routine_case():\n    pass\n",
        encoding="utf-8",
    )
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "--collect-only",
            "-q",
            "-c",
            str(BACKEND_DIR / "pyproject.toml"),
            str(probe),
        ],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=False,
    )
    output = result.stdout + result.stderr
    assert result.returncode == 0, output
    assert "1 deselected" in output


def test_live_eval_without_key_fails_with_clear_preflight(tmp_path: Path) -> None:
    environment = os.environ.copy()
    environment.pop("OPENROUTER_API_KEY_LEASE_LENSE", None)
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-c",
            str(BACKEND_DIR / "pyproject.toml"),
            "-m",
            "live_eval",
            "tests/evals/test_eval_harness_smoke.py::test_live_scan_pipeline_factory",
        ],
        cwd=BACKEND_DIR,
        env=environment,
        capture_output=True,
        text=True,
        check=False,
    )
    output = result.stdout + result.stderr
    assert result.returncode != 0
    assert "OPENROUTER_API_KEY_LEASE_LENSE is required to run tests marked live_eval" in output


@pytest.mark.live_eval
def test_live_scan_pipeline_factory(live_scan_pipeline: ScanPipeline) -> None:
    """The live fixture constructs the OpenRouter pipeline without making a request."""
    assert isinstance(live_scan_pipeline, ScanPipeline)
