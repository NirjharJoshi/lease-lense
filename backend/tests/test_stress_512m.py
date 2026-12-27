"""Docker-free unit checks for the local memory stress harness."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest

_HARNESS_PATH = Path(__file__).resolve().parents[1] / "scripts" / "stress_512m.py"
_spec = importlib.util.spec_from_file_location("stress_512m", _HARNESS_PATH)
assert _spec is not None and _spec.loader is not None
stress = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = stress
_spec.loader.exec_module(stress)


def test_memory_usage_normalizes_docker_units_to_bytes() -> None:
    assert stress._memory_usage_bytes("360MiB / 512MiB") == 360 * 1024**2
    assert stress._memory_usage_bytes("375.5MB / 512MB") == 375_500_000
    with pytest.raises(ValueError, match="Cannot parse"):
        stress._memory_usage_bytes("unknown / 512MiB")


def test_sse_parser_ignores_keepalives_and_requires_done_report() -> None:
    report = json.dumps(
        {
            "page_summary": {
                "total_uploaded": 15,
                "vision_image_pages": 8,
                "client_redacted_pages": 1,
            }
        }
    )
    frames = stress._parse_sse_frames(
        [": keepalive", "", "event: queued", "data: {}", "", "event: done", f"data: {report}"]
    )
    result = stress._scan_result(frames)
    assert result == stress.ScanResult(("queued", "done"), 15, 8, 1)
    with pytest.raises(RuntimeError, match="SSE error: QUEUE_TIMEOUT"):
        stress._scan_result(
            stress._parse_sse_frames(["event: error", 'data: {"error_code":"QUEUE_TIMEOUT"}', ""])
        )
    with pytest.raises(RuntimeError, match="done event"):
        stress._scan_result([("validating", "{}")])


def test_stress_outcomes_require_three_scans_queue_headroom_and_no_oom() -> None:
    completed = stress.ScanResult(("validating", "done"), 15, 8, 1)
    queued = replace(completed, events=("queued", "validating", "done"))
    results = [completed, completed, queued]
    stress._validate_outcomes(results, 379_999_999, "false 0 true")

    with pytest.raises(RuntimeError, match="380 MB"):
        stress._validate_outcomes(results, 380_000_000, "false 0 true")
    with pytest.raises(RuntimeError, match="queued"):
        stress._validate_outcomes([completed] * 3, 200_000_000, "false 0 true")
    with pytest.raises(RuntimeError, match="15 mixed/overridden"):
        stress._validate_outcomes(
            [replace(queued, redacted_pages=0)] * 3, 200_000_000, "false 0 true"
        )
    for inspect in ("true 0 true", "false 1 true", "false 0 false"):
        with pytest.raises(RuntimeError, match="OOM-killed"):
            stress._validate_outcomes(results, 200_000_000, inspect)


@pytest.mark.parametrize("fail_scan", [False, True])
def test_main_uses_production_docker_limits_and_cleans_up(
    monkeypatch: pytest.MonkeyPatch, fail_scan: bool
) -> None:
    calls: list[tuple[str, ...]] = []

    def fake_docker(*args: str, timeout: float = 30) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        stdout = (
            "127.0.0.1:12345"
            if args[0] == "port"
            else "false 0 true"
            if args[0] == "inspect"
            else ""
        )
        return subprocess.CompletedProcess(["docker", *args], 0, stdout, "")

    async def fake_exercise(url: str, container: str) -> tuple[list[stress.ScanResult], int]:
        assert url == "http://127.0.0.1:12345"
        assert container.startswith("lease-lense-stress-")
        if fail_scan:
            raise RuntimeError("synthetic scan failed")
        result = stress.ScanResult(("queued", "done"), 15, 8, 1)
        return [result] * 3, 300_000_000

    monkeypatch.setattr(stress.shutil, "which", lambda _: "/usr/bin/docker")
    monkeypatch.setattr(stress, "_docker", fake_docker)
    monkeypatch.setattr(stress, "_exercise", fake_exercise)
    if fail_scan:
        with pytest.raises(RuntimeError, match="synthetic scan failed"):
            stress.main()
    else:
        stress.main()
    build = next(args for args in calls if args[0] == "build")
    assert "apps/api/Dockerfile" in " ".join(build)
    run = next(args for args in calls if args[0] == "run")
    for required in (
        "--memory=512m",
        "--memory-swap=512m",
        "APP_ENV=development",
        "LLM_MODE=mock",
        "MOCK_LLM_DELAY_SECONDS=5",
        "RATE_LIMIT_BACKEND=memory",
        "MAX_CONCURRENT_SCANS=2",
    ):
        assert required in run
    assert [args[0] for args in calls[-2:]] == ["rm", "image"]


def test_stress_inputs_are_synthetic_existing_fixtures() -> None:
    assert stress.PDF.exists()
    assert stress.OVERRIDE.exists()
    assert stress.PDF.read_bytes().startswith(b"%PDF-")
    assert stress.OVERRIDE.read_bytes().startswith(b"\xff\xd8\xff")
