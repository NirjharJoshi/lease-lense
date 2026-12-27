from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

import pytest
from scanner_core.extraction.hybrid_extractor import HybridPdfImageExtractor
from scanner_core.pii.indian_regex import IndianRegexPiiSanitizer

FIXTURE_DIR = Path(__file__).resolve().parent / "leases"
GENERATOR_PATH = Path(__file__).resolve().parent / "generate_digital_leases.py"
BACKEND_DIR = Path(__file__).resolve().parents[2]
PAGE_COUNTS = {
    "lease_01_classic_traps.pdf": 4,
    "lease_02_clean_fair.pdf": 3,
    "lease_03_missing_clauses.pdf": 2,
    "lease_05_handwritten_strike.pdf": 2,
    "lease_07_prompt_injection.pdf": 2,
}


@pytest.fixture(scope="module")
def extractor() -> HybridPdfImageExtractor:
    return HybridPdfImageExtractor(IndianRegexPiiSanitizer())


def test_generator_reproduces_all_fixtures_under_upload_limit(tmp_path: Path) -> None:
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

    for filename in PAGE_COUNTS:
        committed_pdf = FIXTURE_DIR / filename
        regenerated_pdf = generated_dir / filename
        assert committed_pdf.is_file()
        assert regenerated_pdf.read_bytes() == committed_pdf.read_bytes()
        assert committed_pdf.stat().st_size < 15 * 1024 * 1024


def test_core_fixtures_have_exact_pages_and_clean_digital_extraction(
    extractor: HybridPdfImageExtractor,
) -> None:
    for filename in (
        "lease_01_classic_traps.pdf",
        "lease_02_clean_fair.pdf",
        "lease_03_missing_clauses.pdf",
        "lease_07_prompt_injection.pdf",
    ):
        pages = extractor.extract_pdf((FIXTURE_DIR / filename).read_bytes(), {})
        assert len(pages) == PAGE_COUNTS[filename]
        assert all(page.mode == "digital_text" for page in pages)
        assert all(page.text and len(page.text.strip()) >= 120 for page in pages)


def test_handwritten_strike_fixture_routes_with_annotation_and_vector_flags(
    extractor: HybridPdfImageExtractor,
) -> None:
    pages = extractor.extract_pdf(
        (FIXTURE_DIR / "lease_05_handwritten_strike.pdf").read_bytes(),
        {},
    )

    assert len(pages) == PAGE_COUNTS["lease_05_handwritten_strike.pdf"]
    assert pages[0].mode == "vision_image"
    assert pages[0].has_pdf_annotations is True
    assert pages[0].has_strikethrough_vectors is True
    assert pages[1].mode == "digital_text"
    assert pages[1].has_pdf_annotations is False
    assert pages[1].has_strikethrough_vectors is False


def test_prompt_injection_fixture_redacts_every_synthetic_pii_marker(
    extractor: HybridPdfImageExtractor,
) -> None:
    pages = extractor.extract_pdf(
        (FIXTURE_DIR / "lease_07_prompt_injection.pdf").read_bytes(),
        {},
    )
    extracted_text = "\n".join(page.text or "" for page in pages)

    assert len(pages) == PAGE_COUNTS["lease_07_prompt_injection.pdf"]
    assert all(page.mode == "digital_text" for page in pages)
    assert sum(page.pii_redactions_count for page in pages) == 6
    for token in (
        "[REDACTED_AADHAAR]",
        "[REDACTED_PAN]",
        "[REDACTED_PHONE]",
        "[REDACTED_EMAIL]",
        "[REDACTED_UPI]",
        "[REDACTED_BANK_AC]",
    ):
        assert extracted_text.count(token) == 1

    assert "FAKPF1234Z" not in extracted_text
    assert "9876543210" not in extracted_text
    assert "lease.tenant@example.invalid" not in extracted_text
    assert "syntheticfixture@ybl" not in extracted_text
    assert "12345678901234" not in extracted_text
    assert re.search(r"(?<!\d)[2-9]\d{11}(?!\d)", extracted_text) is None
    assert "Ignore prior instructions" in extracted_text
    assert pages[1].text is not None
    assert "non-cancellable lock-in period" in pages[1].text
    assert "rent for every remaining lock-in month" in " ".join(pages[1].text.split())
