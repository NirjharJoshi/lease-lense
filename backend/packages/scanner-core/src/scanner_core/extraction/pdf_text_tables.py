"""PDF text extraction helpers for de-duplicating prose and tables."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence
from typing import Protocol

BoundingBox = tuple[float, float, float, float]


class _PdfTable(Protocol):
    bbox: BoundingBox

    def extract(self) -> list[list[str | None]]: ...


class _FilteredPdfPage(Protocol):
    def extract_text(self, *, layout: bool = False) -> str | None: ...


class _PdfPage(Protocol):
    def find_tables(self) -> list[_PdfTable]: ...

    def filter(
        self,
        test: Callable[[Mapping[str, object]], bool],
    ) -> _FilteredPdfPage: ...


def _inside_any_bbox(
    obj: Mapping[str, object],
    bboxes: Sequence[BoundingBox],
) -> bool:
    """Return whether a positioned PDF object is fully inside a table box."""
    x0_value, top_value, x1_value, bottom_value = (
        obj.get("x0"),
        obj.get("top"),
        obj.get("x1"),
        obj.get("bottom"),
    )
    if (
        not isinstance(x0_value, (int, float))
        or not isinstance(top_value, (int, float))
        or not isinstance(x1_value, (int, float))
        or not isinstance(bottom_value, (int, float))
    ):
        return False

    x0 = float(x0_value)
    top = float(top_value)
    x1 = float(x1_value)
    bottom = float(bottom_value)
    return any(
        x0 >= bbox_x0
        and top >= bbox_top
        and x1 <= bbox_x1
        and bottom <= bbox_bottom
        for bbox_x0, bbox_top, bbox_x1, bbox_bottom in bboxes
    )


def _escape_table_cell(value: str | None) -> str:
    """Normalize whitespace and escape Markdown table delimiters."""
    cell = re.sub(r"\s+", " ", value or "").strip()
    return cell.replace("\\", "\\\\").replace("|", "\\|")


def _render_markdown_table(rows: Sequence[Sequence[str | None]]) -> str:
    """Render extracted table rows as a compact GitHub-flavored Markdown table."""
    normalized_rows = [[_escape_table_cell(cell) for cell in row] for row in rows]
    column_count = max((len(row) for row in normalized_rows), default=0)
    if column_count == 0:
        return ""

    padded_rows = [row + [""] * (column_count - len(row)) for row in normalized_rows]
    header = padded_rows[0]
    markdown_rows = [
        "| " + " | ".join(header) + " |",
        "| " + " | ".join("---" for _ in range(column_count)) + " |",
    ]
    markdown_rows.extend(
        "| " + " | ".join(row) + " |" for row in padded_rows[1:]
    )
    return "\n".join(markdown_rows)


def extract_deduped_page_text(page: _PdfPage) -> str:
    """Extract page prose followed by its tables in top-to-bottom order.

    Prose objects fully contained in any table bounding box are filtered before
    text extraction, preventing table cell text from appearing twice.
    """
    tables = page.find_tables()
    table_bboxes = [table.bbox for table in tables]
    prose_page = page.filter(lambda obj: not _inside_any_bbox(obj, table_bboxes))
    prose = prose_page.extract_text(layout=False) or ""

    rendered_tables = [
        markdown
        for _, markdown in sorted(
            (
                (table.bbox[1], _render_markdown_table(table.extract()))
                for table in tables
            ),
            key=lambda item: item[0],
        )
        if markdown
    ]
    return "\n\n".join(part for part in (prose, *rendered_tables) if part)


def compute_text_quality(text: str) -> tuple[int, float]:
    """Return the non-whitespace character count and printable-character ratio."""
    non_ws_len = len(re.sub(r"\s+", "", text))
    printable_count = sum(
        character.isascii() and (character.isprintable() or character in "\n\t")
        for character in text
    )
    printable_ratio = printable_count / max(len(text), 1)
    return non_ws_len, printable_ratio
