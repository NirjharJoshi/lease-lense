from __future__ import annotations

from collections.abc import Mapping, Sequence

import pytest
from scanner_core.extraction.strikethrough import (
    detect_pdf_annotations,
    detect_strikethrough_vectors,
)


class FakePage:
    def __init__(
        self,
        *,
        annots: list[object] | None = None,
        lines: list[dict[str, object]] | None = None,
        rects: list[dict[str, object]] | None = None,
        words: list[dict[str, object]] | None = None,
    ) -> None:
        self.annots = annots
        self.height = 800.0
        self.lines = lines or []
        self.rects = rects or []
        self.words = words or []

    def extract_words(self) -> Sequence[Mapping[str, object]]:
        return self.words


def _word() -> dict[str, object]:
    return {"text": "abcdefghij", "x0": 100.0, "x1": 200.0, "top": 100.0, "bottom": 120.0}


def _line(*, x0: float = 110.0, x1: float = 150.0, top: float = 110.0) -> dict[str, object]:
    return {
        "x0": x0,
        "x1": x1,
        "y0": 800.0 - top,
        "y1": 800.0 - top,
        "top": top,
        "bottom": top,
        "width": x1 - x0,
    }


def _rect(
    *,
    x0: float = 110.0,
    x1: float = 150.0,
    top: float = 109.0,
    bottom: float = 110.0,
) -> dict[str, object]:
    return {
        "x0": x0,
        "x1": x1,
        "y0": 800.0 - bottom,
        "y1": 800.0 - top,
        "top": top,
        "bottom": bottom,
        "width": x1 - x0,
        "height": bottom - top,
    }


def test_detect_pdf_annotations_reflects_annotation_presence() -> None:
    assert detect_pdf_annotations(FakePage(annots=[])) is False
    assert detect_pdf_annotations(FakePage(annots=[object()])) is True
    assert detect_pdf_annotations(FakePage(annots=None)) is False


def test_detect_strikethrough_vectors_accepts_mid_band_horizontal_line() -> None:
    page = FakePage(lines=[_line()], words=[_word()])

    assert detect_strikethrough_vectors(page) is True


def test_detect_strikethrough_vectors_accepts_thin_rect_strike() -> None:
    page = FakePage(rects=[_rect()], words=[_word()])

    assert detect_strikethrough_vectors(page) is True


@pytest.mark.parametrize(
    "line",
    [
        pytest.param(_line(top=119.0), id="underline"),
        pytest.param(_line(x0=95.0, x1=205.0, top=100.0), id="table-border"),
        pytest.param(_line(x0=110.0, x1=121.99), id="short-dash"),
        pytest.param(_line(x0=110.0, x1=129.99), id="under-three-characters"),
    ],
)
def test_detect_strikethrough_vectors_rejects_non_strike_lines(
    line: dict[str, object],
) -> None:
    page = FakePage(lines=[line], words=[_word()])

    assert detect_strikethrough_vectors(page) is False


def test_detect_strikethrough_vectors_rejects_rectangles_thicker_than_two_points() -> None:
    page = FakePage(rects=[_rect(top=108.0, bottom=110.01)], words=[_word()])

    assert detect_strikethrough_vectors(page) is False


def test_detect_strikethrough_vectors_ignores_non_horizontal_lines() -> None:
    line = _line()
    line["y1"] = line["y0"] + 1.51
    page = FakePage(lines=[line], words=[_word()])

    assert detect_strikethrough_vectors(page) is False
