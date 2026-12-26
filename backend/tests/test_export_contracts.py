from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import Any

from scanner_core.schemas import ScanReport


def _load_exporter() -> Any:
    script_path = Path(__file__).resolve().parents[1] / "scripts" / "export_contracts.py"
    spec = importlib.util.spec_from_file_location("export_contracts_under_test", script_path)
    if spec is None or spec.loader is None:
        raise AssertionError("Could not load the contract exporter module")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


export_contracts = _load_exporter()


def test_rendered_artifacts_include_both_schemas_and_four_valid_golden_reports() -> None:
    artifacts = export_contracts.render_artifacts()

    assert set(artifacts) == {
        export_contracts.SCAN_REPORT_SCHEMA_PATH,
        export_contracts.SSE_EVENTS_SCHEMA_PATH,
        export_contracts.GOLDEN_DIRECTORY / "zero_findings.json",
        export_contracts.GOLDEN_DIRECTORY / "multi_findings.json",
        export_contracts.GOLDEN_DIRECTORY / "skipped_pages.json",
        export_contracts.GOLDEN_DIRECTORY / "handwriting_warnings.json",
    }

    scan_schema = json.loads(artifacts[export_contracts.SCAN_REPORT_SCHEMA_PATH])
    assert scan_schema == ScanReport.model_json_schema(mode="serialization")

    from scanner_core.sse_events import SSE_EVENT_PAYLOAD_ADAPTER

    sse_schema = json.loads(artifacts[export_contracts.SSE_EVENTS_SCHEMA_PATH])
    assert sse_schema == SSE_EVENT_PAYLOAD_ADAPTER.json_schema(mode="serialization")

    for relative_path, content in artifacts.items():
        if relative_path.parent == export_contracts.GOLDEN_DIRECTORY:
            ScanReport.model_validate_json(content)


def test_rendered_artifacts_are_deterministic() -> None:
    assert export_contracts.render_artifacts() == export_contracts.render_artifacts()


def test_check_mode_detects_missing_and_changed_files_without_writing(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(export_contracts, "CONTRACTS_DIRECTORY", tmp_path)

    assert export_contracts.main(["--check"]) == 1
    assert not list(tmp_path.rglob("*"))

    assert export_contracts.main([]) == 0
    assert export_contracts.main(["--check"]) == 0

    changed_path = tmp_path / export_contracts.SCAN_REPORT_SCHEMA_PATH
    changed_path.write_text("{}\n", encoding="utf-8")
    assert export_contracts.main(["--check"]) == 1
    assert changed_path.read_text(encoding="utf-8") == "{}\n"
