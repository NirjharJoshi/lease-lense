from __future__ import annotations

import json
from pathlib import Path

from scanner_core.schemas import ScanReport

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
CONTRACTS_DIRECTORY = REPOSITORY_ROOT / "contracts"
SCAN_REPORT_SCHEMA = CONTRACTS_DIRECTORY / "scan-report.schema.json"


def main() -> None:
    CONTRACTS_DIRECTORY.mkdir(parents=True, exist_ok=True)
    schema = ScanReport.model_json_schema(mode="serialization")
    SCAN_REPORT_SCHEMA.write_text(
        json.dumps(schema, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
