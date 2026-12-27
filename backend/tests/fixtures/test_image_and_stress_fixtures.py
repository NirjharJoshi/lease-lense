from __future__ import annotations

import json
import subprocess
import sys
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from PIL import Image
from scanner_core.extraction.hybrid_extractor import HybridPdfImageExtractor
from scanner_core.extraction.validators import validate_image_bytes, validate_pdf_bytes
from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer

FIXTURE_DIR = Path(__file__).resolve().parent / "leases"
GENERATOR_PATH = Path(__file__).resolve().parent / "generate_image_and_stress_fixtures.py"
BACKEND_DIR = Path(__file__).resolve().parents[2]
MAX_IMAGE_PIXELS = 40_000_000
MAX_UPLOAD_BYTES = 15 * 1024 * 1024
EXPECTED_PAGE_COUNTS = {
    "lease_01_classic_traps": 4,
    "lease_02_clean_fair": 3,
    "lease_03_missing_clauses": 2,
    "lease_04_scanned_skewed": 3,
    "lease_05_handwritten_strike": 2,
    "lease_06_mixed_junk": 5,
    "lease_07_prompt_injection": 2,
    "stress_15page_mixed": 15,
}
GENERATED_PATHS = (
    "lease_04_scanned_skewed/page_01.jpg",
    "lease_04_scanned_skewed/page_02.jpg",
    "lease_04_scanned_skewed/page_03.jpg",
    "lease_06_mixed_junk/page_01.jpg",
    "lease_06_mixed_junk/page_02.jpg",
    "lease_06_mixed_junk/page_03.jpg",
    "lease_06_mixed_junk/page_04.jpg",
    "lease_06_mixed_junk/page_05.jpg",
    "stress_15page_mixed.pdf",
    "manifest.json",
)


@pytest.fixture(scope="module")
def extractor() -> HybridPdfImageExtractor:
    return HybridPdfImageExtractor(IndianRegexPiiSanitizer())


def _read_manifest() -> dict[str, Any]:
    manifest = json.loads((FIXTURE_DIR / "manifest.json").read_text(encoding="utf-8"))
    assert isinstance(manifest, dict)
    return manifest


def test_generator_reproduces_all_generated_assets_and_manifest(tmp_path: Path) -> None:
    generated_dir = tmp_path / "leases"
    subprocess.run(
        [
            sys.executable,
            str(GENERATOR_PATH),
            "--output-dir",
            str(generated_dir),
        ],
        cwd=BACKEND_DIR,
        check=True,
        capture_output=True,
        text=True,
    )

    for relative_path in GENERATED_PATHS:
        committed = FIXTURE_DIR / relative_path
        regenerated = generated_dir / relative_path
        assert committed.is_file()
        assert regenerated.read_bytes() == committed.read_bytes()


def test_manifest_covers_core_cases_and_stress_pdf() -> None:
    manifest = _read_manifest()
    assert manifest["schema_version"] == "1.0.0"
    fixtures = manifest["fixtures"]
    assert isinstance(fixtures, list)
    fixtures_by_id = {fixture["fixture_id"]: fixture for fixture in fixtures}
    assert set(fixtures_by_id) == set(EXPECTED_PAGE_COUNTS)

    for fixture_id, expected_page_count in EXPECTED_PAGE_COUNTS.items():
        fixture = fixtures_by_id[fixture_id]
        assert fixture["expected_page_count"] == expected_page_count
        assert fixture["format"] in {"jpeg", "pdf"}
        assert isinstance(fixture["archetype"], str) and fixture["archetype"].strip()
        paths = fixture["paths"]
        expected_asset_count = expected_page_count if fixture["format"] == "jpeg" else 1
        assert len(paths) == expected_asset_count
        for relative_path in paths:
            path = Path(relative_path)
            assert not path.is_absolute()
            assert ".." not in path.parts
            assert (FIXTURE_DIR / path).is_file()


def test_image_fixtures_are_safe_and_route_to_vision(extractor: HybridPdfImageExtractor) -> None:
    manifest = _read_manifest()
    fixtures_by_id = {fixture["fixture_id"]: fixture for fixture in manifest["fixtures"]}

    for fixture_id in ("lease_04_scanned_skewed", "lease_06_mixed_junk"):
        fixture = fixtures_by_id[fixture_id]
        image_bytes = [(FIXTURE_DIR / path).read_bytes() for path in fixture["paths"]]
        assert len(image_bytes) == fixture["expected_page_count"]
        assert sum(map(len, image_bytes)) < MAX_UPLOAD_BYTES

        for payload in image_bytes:
            assert payload.startswith(b"\xff\xd8\xff")
            assert validate_image_bytes(payload) == "jpeg"
            with Image.open(BytesIO(payload)) as image:
                assert image.format == "JPEG"
                assert image.width * image.height <= MAX_IMAGE_PIXELS

        extracted = extractor.extract_images(image_bytes)
        assert [page.page_number for page in extracted] == list(
            range(1, fixture["expected_page_count"] + 1)
        )
        assert all(page.mode == "vision_image" for page in extracted)
        assert all(
            page.image_jpeg_bytes and page.image_jpeg_bytes.startswith(b"\xff\xd8\xff")
            for page in extracted
        )
        assert all(
            page.triage_thumb_bytes and page.triage_thumb_bytes.startswith(b"\xff\xd8\xff")
            for page in extracted
        )


def test_stress_pdf_has_fifteen_mixed_digital_and_vision_pages(
    extractor: HybridPdfImageExtractor,
) -> None:
    stress_path = FIXTURE_DIR / "stress_15page_mixed.pdf"
    pdf_bytes = stress_path.read_bytes()
    assert pdf_bytes.startswith(b"%PDF-")
    assert len(pdf_bytes) < MAX_UPLOAD_BYTES
    assert validate_pdf_bytes(pdf_bytes, max_pages=15) == 15

    pages = extractor.extract_pdf(pdf_bytes, {})
    assert [page.page_number for page in pages] == list(range(1, 16))
    expected_modes = [
        "vision_image" if page_number % 2 == 0 else "digital_text" for page_number in range(1, 16)
    ]
    assert [page.mode for page in pages] == expected_modes
    assert pages[0].text is not None
    assert "| Monthly rent | INR 24,000 | Sample |" in pages[0].text
    assert pages[8].text is not None
    assert "| Security deposit | INR 48,000 | Sample |" in pages[8].text
    assert pages[7].has_pdf_annotations is True
    assert all(
        pages[page_number - 1].image_jpeg_bytes
        and pages[page_number - 1].image_jpeg_bytes.startswith(b"\xff\xd8\xff")
        for page_number in (2, 4, 6, 8, 10, 12, 14)
    )
