from __future__ import annotations

from collections.abc import Callable, Mapping

from scanner_core.extraction.pdf_text_tables import (
    compute_text_quality,
    extract_deduped_page_text,
)

BoundingBox = tuple[float, float, float, float]


class FakeTable:
    def __init__(self, bbox: BoundingBox, rows: list[list[str | None]]) -> None:
        self.bbox = bbox
        self._rows = rows

    def extract(self) -> list[list[str | None]]:
        return self._rows


class FakeFilteredPage:
    def __init__(self, objects: list[dict[str, object]]) -> None:
        self.objects = objects

    def extract_text(self, *, layout: bool = False) -> str | None:
        assert layout is False
        text = [obj["text"] for obj in self.objects if isinstance(obj.get("text"), str)]
        return " ".join(str(item) for item in text) or None


class FakePage:
    def __init__(
        self,
        tables: list[FakeTable],
        objects: list[dict[str, object]],
    ) -> None:
        self.tables = tables
        self.objects = objects
        self.prose_objects: list[dict[str, object]] = []

    def find_tables(self) -> list[FakeTable]:
        return self.tables

    def filter(
        self,
        test: Callable[[Mapping[str, object]], bool],
    ) -> FakeFilteredPage:
        self.prose_objects = [obj for obj in self.objects if test(obj)]
        return FakeFilteredPage(self.prose_objects)


def _object(text: str, bbox: BoundingBox) -> dict[str, object]:
    x0, top, x1, bottom = bbox
    return {"text": text, "x0": x0, "top": top, "x1": x1, "bottom": bottom}


def test_extract_deduped_page_text_filters_table_prose_and_renders_markdown() -> None:
    table_bbox = (100.0, 100.0, 300.0, 180.0)
    page = FakePage(
        tables=[
            FakeTable(
                table_bbox,
                [["Item", "Details"], ["Rent | monthly", "₹ 12,000\nper month"]],
            )
        ],
        objects=[
            _object("Lease summary", (10.0, 10.0, 90.0, 20.0)),
            _object("Duplicate rent prose", (110.0, 110.0, 180.0, 120.0)),
        ],
    )

    result = extract_deduped_page_text(page)

    assert result == (
        "Lease summary\n\n"
        "| Item | Details |\n"
        "| --- | --- |\n"
        "| Rent \\| monthly | ₹ 12,000 per month |"
    )
    assert [obj["text"] for obj in page.prose_objects] == ["Lease summary"]


def test_extract_deduped_page_text_orders_tables_by_top_coordinate() -> None:
    page = FakePage(
        tables=[
            FakeTable((10.0, 300.0, 200.0, 350.0), [["Lower"], ["Second"]]),
            FakeTable((10.0, 100.0, 200.0, 150.0), [["Upper"], ["First"]]),
        ],
        objects=[],
    )

    result = extract_deduped_page_text(page)

    assert result == (
        "| Upper |\n| --- |\n| First |\n\n"
        "| Lower |\n| --- |\n| Second |"
    )


def test_compute_text_quality_reports_non_whitespace_and_printable_ratio() -> None:
    assert compute_text_quality("a" * 119) == (119, 1.0)
    assert compute_text_quality("a" * 120) == (120, 1.0)
    assert compute_text_quality("abc\x01") == (4, 0.75)
    assert compute_text_quality("ab\x01\x01") == (4, 0.5)
    assert compute_text_quality("a \n\t") == (1, 1.0)
    assert compute_text_quality("") == (0, 0.0)
