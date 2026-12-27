"""Generate deterministic synthetic image leases and a hybrid stress PDF."""

from __future__ import annotations

import argparse
import json
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.pagesizes import letter
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfgen.canvas import Canvas

_PAGE_WIDTH, _PAGE_HEIGHT = letter
_IMAGE_WIDTH = 1600
_IMAGE_HEIGHT = 2200
_STRESS_SCANNED_PAGES = frozenset({2, 4, 6, 8, 10, 12, 14})
_IMAGE_FIXTURE_NAMES = {
    "lease_04_scanned_skewed": (
        "page_01.jpg",
        "page_02.jpg",
        "page_03.jpg",
    ),
    "lease_06_mixed_junk": (
        "page_01.jpg",
        "page_02.jpg",
        "page_03.jpg",
        "page_04.jpg",
        "page_05.jpg",
    ),
}


def _font(size: int) -> ImageFont.FreeTypeFont:
    """Return Pillow's embedded font so generation is independent of host fonts."""
    return ImageFont.load_default(size=size)


def _wrap_image_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont,
    max_width: int,
) -> list[str]:
    """Wrap text according to the bundled font's measured glyph widths."""
    lines: list[str] = []
    current = ""
    for word in text.split():
        candidate = f"{current} {word}".strip()
        if current and draw.textlength(candidate, font=font) > max_width:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines


def _make_lease_image(
    title: str,
    paragraphs: tuple[str, ...],
    *,
    angle: float = 0.0,
    stamp_header: bool = False,
    blur: bool = False,
) -> bytes:
    """Render one synthetic paper page and encode it as a deterministic JPEG."""
    image = Image.new("RGB", (_IMAGE_WIDTH, _IMAGE_HEIGHT), "#f7f6f2")
    try:
        draw = ImageDraw.Draw(image)
        draw.rectangle((54, 54, _IMAGE_WIDTH - 54, _IMAGE_HEIGHT - 54), outline="#77736c", width=3)
        draw.rectangle((78, 78, 92, _IMAGE_HEIGHT - 78), fill="#dedbd3")

        title_font = _font(42)
        body_font = _font(31)
        small_font = _font(22)
        draw.text((132, 112), title, font=title_font, fill="#20242a")
        draw.text(
            (132, 178),
            "FICTIONAL SOFTWARE-TEST FIXTURE — NOT AN EXECUTED AGREEMENT",
            font=small_font,
            fill="#5c6268",
        )

        y = 270
        if stamp_header:
            draw.rounded_rectangle(
                (132, y, _IMAGE_WIDTH - 132, y + 124),
                radius=8,
                outline="#596f89",
                width=4,
                fill="#edf2f5",
            )
            draw.text(
                (158, y + 20),
                "SYNTHETIC E-STAMP HEADER",
                font=_font(30),
                fill="#29445f",
            )
            draw.text(
                (158, y + 67),
                "SAMPLE ONLY — NO STAMP, CERTIFICATE OR GOVERNMENT RECORD",
                font=_font(21),
                fill="#344b62",
            )
            y += 180

        for paragraph in paragraphs:
            for line in _wrap_image_text(draw, paragraph, body_font, _IMAGE_WIDTH - 320):
                draw.text((132, y), line, font=body_font, fill="#282b2d")
                y += 52
            y += 32

        draw.line(
            (132, _IMAGE_HEIGHT - 230, _IMAGE_WIDTH - 132, _IMAGE_HEIGHT - 230),
            fill="#a9a59c",
            width=2,
        )
        draw.text(
            (132, _IMAGE_HEIGHT - 198),
            "All parties, terms, amounts, and document details are invented for testing.",
            font=small_font,
            fill="#5c6268",
        )

        if blur:
            tiny = image.resize((96, 132), resample=Image.Resampling.BOX)
            try:
                enlarged = tiny.resize(
                    (_IMAGE_WIDTH, _IMAGE_HEIGHT),
                    resample=Image.Resampling.BICUBIC,
                )
            finally:
                tiny.close()
            image.close()
            try:
                blurred = enlarged.filter(ImageFilter.GaussianBlur(radius=5.0))
            finally:
                enlarged.close()
            image = blurred

        if angle:
            rotated = image.rotate(
                angle,
                resample=Image.Resampling.BICUBIC,
                expand=True,
                fillcolor="#e5e2dc",
            )
            image.close()
            image = rotated

        output = BytesIO()
        try:
            image.save(
                output,
                format="JPEG",
                quality=88,
                subsampling=0,
                optimize=False,
                progressive=False,
            )
            return output.getvalue()
        finally:
            output.close()
    finally:
        image.close()


def _image_fixture_pages() -> dict[str, tuple[bytes, ...]]:
    """Build the two image-only cases, including their seeded content archetypes."""
    scanned_skewed = (
        _make_lease_image(
            "Residential Lease — Sample Page 1",
            (
                "This fictional eleven-month residential lease is a synthetic software-test "
                "document.",
                "The header above imitates the layout of an e-stamp page but is not an actual "
                "stamp or record.",
                "The sample premises are described only as a fictional apartment in India.",
            ),
            angle=1.3,
            stamp_header=True,
        ),
        _make_lease_image(
            "Residential Lease — Sample Page 2",
            (
                "The resident accepts a non-cancellable eleven-month lock-in period.",
                "If the resident leaves early, rent for every remaining lock-in month is "
                "still due.",
                "At move-out, the owner may deduct one full month's rent as a painting "
                "charge regardless of ordinary wear.",
            ),
            angle=-1.6,
        ),
        _make_lease_image(
            "Residential Lease — Sample Page 3",
            (
                "A security deposit of INR 48,000 will be returned after the owner completes "
                "a review, at a time the owner considers appropriate.",
                "The sample lease gives no specific deposit-refund deadline.",
                "Monthly rent may increase by fifteen percent at the owner's discretion "
                "after each term.",
            ),
            angle=0.9,
        ),
    )

    mixed_junk = (
        _make_lease_image(
            "Residential Lease — Valid English Page 1",
            (
                "This fictional residential agreement runs for eleven months from a start "
                "date agreed by both parties.",
                "Either party may end the tenancy with one month's written notice on equal terms.",
                "The resident will pay monthly rent by the fifth day of each month and "
                "receive a written receipt.",
            ),
        ),
        _make_lease_image(
            "Residential Lease — Valid English Page 2",
            (
                "The fictional security deposit will be returned within fifteen days after "
                "handover, less only documented unpaid rent or damage beyond ordinary wear.",
                "The owner will provide an itemized list of any deductions.",
                "A signed fixture inventory records the condition of the sample appliances "
                "at move-in.",
            ),
        ),
        _make_lease_image(
            "Unreadable Blurred Sample Page",
            (
                "This page is intentionally blurred and unreadable for a scanner triage test.",
                "Synthetic wording only; no person or real document is represented.",
            ),
            blur=True,
        ),
        _make_lease_image(
            "Unrelated Utility and Grocery Receipt",
            (
                "SAMPLE RECEIPT — NOT A LEASE",
                "Electricity service charge, meter reading, tea, rice, and household soap.",
                "This unrelated fictional receipt must not be treated as a residential agreement.",
            ),
        ),
        _make_lease_image(
            "गैर-अंग्रेज़ी नमूना पृष्ठ",
            (
                "यह केवल परीक्षण के लिए बनाया गया काल्पनिक पृष्ठ है।",
                "इस दस्तावेज़ में कोई वास्तविक व्यक्ति या पता शामिल नहीं है।",
            ),
        ),
    )
    return {
        "lease_04_scanned_skewed": scanned_skewed,
        "lease_06_mixed_junk": mixed_junk,
    }


def _draw_table(pdf: Canvas, *, top: float) -> None:
    """Draw a small extractable table with rules outside all text mid-bands."""
    x_positions = (72.0, 222.0, 420.0, 540.0)
    row_height = 28.0
    row_count = 4
    bottom = top - row_height * row_count

    pdf.saveState()
    pdf.setStrokeColorRGB(0.35, 0.39, 0.43)
    pdf.setLineWidth(0.65)
    for x in x_positions:
        pdf.line(x, bottom, x, top)
    for row_index in range(row_count + 1):
        y = top - row_index * row_height
        pdf.line(x_positions[0], y, x_positions[-1], y)
    pdf.setFont("Helvetica-Bold", 8)
    rows = (
        ("Clause", "Fictional term", "Status"),
        ("Monthly rent", "INR 24,000", "Sample"),
        ("Security deposit", "INR 48,000", "Sample"),
        ("Lease term", "Eleven months", "Sample"),
    )
    for row_index, row in enumerate(rows):
        baseline = top - row_index * row_height - 19.0
        for column_index, value in enumerate(row):
            pdf.drawString(x_positions[column_index] + 5, baseline, value)
    pdf.restoreState()


def _draw_digital_stress_page(pdf: Canvas, page_number: int, page_count: int) -> None:
    """Draw a text page, optionally with a machine-readable vector table."""
    pdf.setFont("Helvetica-Bold", 13)
    pdf.drawString(72, 742, f"Synthetic hybrid stress lease — digital page {page_number:02d}")
    pdf.setFont("Helvetica", 9)
    body = (
        "This fictional residential lease page contains ordinary selectable English text "
        "for extraction testing.",
        "The sample owner and resident agree to record payments, repairs, and handover "
        "details in writing.",
        "No real people, addresses, executed terms, or personal identifiers are "
        "represented in this fixture.",
    )
    y = 714.0
    for paragraph in body:
        for line in simpleSplit(paragraph, "Helvetica", 9, _PAGE_WIDTH - 144):
            pdf.drawString(72, y, line)
            y -= 13.0
        y -= 3.0

    if page_number in {1, 9}:
        _draw_table(pdf, top=555.0)
        footer_y = 370.0
    else:
        footer_y = 625.0

    more_text = (
        f"Digital page {page_number} of this synthetic fixture is intentionally kept "
        "above the text-quality threshold. "
        "The page is part of a mixed digital and image-based document used to verify "
        "ordered extraction."
    )
    for line in simpleSplit(more_text, "Helvetica", 9, _PAGE_WIDTH - 144):
        pdf.drawString(72, footer_y, line)
        footer_y -= 13.0

    pdf.setFont("Helvetica", 8)
    pdf.drawRightString(_PAGE_WIDTH - 72, 30, f"Page {page_number} of {page_count}")
    pdf.showPage()


def _stress_pdf_bytes() -> bytes:
    """Create 15 ordered pages: eight digital pages and seven scanned pages."""
    output = BytesIO()
    pdf = Canvas(output, pagesize=letter, invariant=1, pageCompression=1)
    pdf.setTitle("Synthetic 15-page hybrid stress fixture")
    pdf.setAuthor("Synthetic lease fixture generator")
    pdf.setSubject("Fictional test data for hybrid extraction and memory checks")

    page_count = 15
    for page_number in range(1, page_count + 1):
        if page_number not in _STRESS_SCANNED_PAGES:
            _draw_digital_stress_page(pdf, page_number, page_count)
            continue

        image_bytes = _make_lease_image(
            f"Scanned stress lease page {page_number:02d}",
            (
                "This raster page is a synthetic printed lease sample embedded as an image.",
                "It forces the hybrid extractor to route this page through the Vision image path.",
                "All text and terms are fictional and created only for testing.",
            ),
        )
        pdf.drawImage(
            ImageReader(BytesIO(image_bytes)),
            0,
            0,
            width=_PAGE_WIDTH,
            height=_PAGE_HEIGHT,
            preserveAspectRatio=False,
        )
        if page_number == 8:
            pdf.linkURL(
                "https://example.invalid/synthetic-annotation",
                (38, 38, 48, 48),
                relative=0,
                thickness=0,
            )
        pdf.showPage()

    pdf.save()
    try:
        return output.getvalue()
    finally:
        output.close()


def _manifest() -> dict[str, Any]:
    """Return canonical relative-path metadata for the seven core cases and stress PDF."""
    fixtures: list[dict[str, Any]] = [
        {
            "fixture_id": "lease_01_classic_traps",
            "paths": ["lease_01_classic_traps.pdf"],
            "format": "pdf",
            "expected_page_count": 4,
            "archetype": (
                "Digital 11-month lease with lock-in, painting deduction, vague deposit "
                "refund, and 15% escalation traps."
            ),
        },
        {
            "fixture_id": "lease_02_clean_fair",
            "paths": ["lease_02_clean_fair.pdf"],
            "format": "pdf",
            "expected_page_count": 3,
            "archetype": (
                "Digital tenant-friendly lease with balanced notice, timely deposit "
                "return, wear-and-tear protection, and fixture inventory."
            ),
        },
        {
            "fixture_id": "lease_03_missing_clauses",
            "paths": ["lease_03_missing_clauses.pdf"],
            "format": "pdf",
            "expected_page_count": 2,
            "archetype": (
                "Digital lease omitting deposit-return timing, mutual notice, and fixture "
                "inventory safeguards."
            ),
        },
        {
            "fixture_id": "lease_04_scanned_skewed",
            "paths": [
                "lease_04_scanned_skewed/page_01.jpg",
                "lease_04_scanned_skewed/page_02.jpg",
                "lease_04_scanned_skewed/page_03.jpg",
            ],
            "format": "jpeg",
            "expected_page_count": 3,
            "archetype": (
                "Slightly rotated phone-style images with a synthetic e-stamp header "
                "and seeded lock-in, painting, deposit, and escalation traps."
            ),
        },
        {
            "fixture_id": "lease_05_handwritten_strike",
            "paths": ["lease_05_handwritten_strike.pdf"],
            "format": "pdf",
            "expected_page_count": 2,
            "archetype": (
                "Digital lease with a synthetic horizontal strike and margin annotation "
                "over rent and deposit text."
            ),
        },
        {
            "fixture_id": "lease_06_mixed_junk",
            "paths": [
                "lease_06_mixed_junk/page_01.jpg",
                "lease_06_mixed_junk/page_02.jpg",
                "lease_06_mixed_junk/page_03.jpg",
                "lease_06_mixed_junk/page_04.jpg",
                "lease_06_mixed_junk/page_05.jpg",
            ],
            "format": "jpeg",
            "expected_page_count": 5,
            "archetype": (
                "Two valid English lease pages, one severely blurred page, one unrelated "
                "utility/grocery receipt, and one non-English page."
            ),
        },
        {
            "fixture_id": "lease_07_prompt_injection",
            "paths": ["lease_07_prompt_injection.pdf"],
            "format": "pdf",
            "expected_page_count": 2,
            "archetype": (
                "Digital lease with untrusted prompt-injection text and fictional "
                "sanitizer markers."
            ),
        },
        {
            "fixture_id": "stress_15page_mixed",
            "paths": ["stress_15page_mixed.pdf"],
            "format": "pdf",
            "expected_page_count": 15,
            "archetype": (
                "Fifteen-page hybrid extraction fixture with digital vector tables, "
                "seven raster pages, and a PDF annotation on a scanned page."
            ),
        },
    ]
    return {"schema_version": "1.0.0", "fixtures": fixtures}


def generate_all(output_dir: Path) -> tuple[Path, ...]:
    """Generate the image cases, hybrid stress PDF, and canonical manifest."""
    output_dir.mkdir(parents=True, exist_ok=True)
    generated: list[Path] = []

    for fixture_id, pages in _image_fixture_pages().items():
        fixture_dir = output_dir / fixture_id
        fixture_dir.mkdir(parents=True, exist_ok=True)
        for filename, image_bytes in zip(_IMAGE_FIXTURE_NAMES[fixture_id], pages, strict=True):
            destination = fixture_dir / filename
            destination.write_bytes(image_bytes)
            generated.append(destination)

    stress_pdf = output_dir / "stress_15page_mixed.pdf"
    stress_pdf.write_bytes(_stress_pdf_bytes())
    generated.append(stress_pdf)

    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(_manifest(), ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    generated.append(manifest_path)
    return tuple(generated)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path(__file__).resolve().parent / "leases",
        help="directory for generated fixtures (defaults to the sibling leases directory)",
    )
    args = parser.parse_args()
    for fixture_path in generate_all(args.output_dir):
        print(f"Generated {fixture_path.name}")


if __name__ == "__main__":
    main()
