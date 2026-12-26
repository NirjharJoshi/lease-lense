"""Pure PDF annotation and strikethrough geometry helpers."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Protocol


class _PdfPage(Protocol):
    """The small subset of pdfplumber page data used by these heuristics."""

    annots: object
    height: float
    lines: Sequence[Mapping[str, object]]
    rects: Sequence[Mapping[str, object]]

    def extract_words(self) -> Sequence[Mapping[str, object]]: ...


_Segment = tuple[float, float, float, float]


def _finite_number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _field_number(item: Mapping[str, object], key: str) -> float | None:
    return _finite_number(item.get(key))


def _vertical_bounds(
    item: Mapping[str, object],
    page_height: float | None,
    y0: float,
    y1: float,
) -> tuple[float, float] | None:
    """Return top-origin vertical bounds, using pdfplumber's derived fields first."""
    top = _field_number(item, "top")
    bottom = _field_number(item, "bottom")
    if top is not None and bottom is not None:
        return min(top, bottom), max(top, bottom)
    if page_height is None:
        return None
    return page_height - max(y0, y1), page_height - min(y0, y1)


def _line_segment(line: Mapping[str, object], page_height: float | None) -> _Segment | None:
    x0 = _field_number(line, "x0")
    x1 = _field_number(line, "x1")
    y0 = _field_number(line, "y0")
    y1 = _field_number(line, "y1")
    if x0 is None or x1 is None or y0 is None or y1 is None:
        return None

    width = _field_number(line, "width")
    if width is None:
        width = abs(x1 - x0)
    if abs(y0 - y1) > 1.5 or width < 12.0 or abs(x1 - x0) < 12.0:
        return None

    vertical = _vertical_bounds(line, page_height, y0, y1)
    if vertical is None:
        return None
    return min(x0, x1), max(x0, x1), vertical[0], vertical[1]


def _thin_rect_segment(rect: Mapping[str, object], page_height: float | None) -> _Segment | None:
    x0 = _field_number(rect, "x0")
    x1 = _field_number(rect, "x1")
    y0 = _field_number(rect, "y0")
    y1 = _field_number(rect, "y1")
    if x0 is None or x1 is None or y0 is None or y1 is None:
        return None

    width = _field_number(rect, "width")
    if width is None:
        width = abs(x1 - x0)
    height = _field_number(rect, "height")
    if height is None:
        height = abs(y1 - y0)
    if width < 12.0 or abs(x1 - x0) < 12.0 or height > 2.0:
        return None

    vertical = _vertical_bounds(rect, page_height, y0, y1)
    if vertical is None:
        return None
    return min(x0, x1), max(x0, x1), vertical[0], vertical[1]


def _candidate_segments(page: _PdfPage) -> list[_Segment]:
    page_height = _finite_number(page.height)
    segments: list[_Segment] = []
    for line in page.lines:
        segment = _line_segment(line, page_height)
        if segment is not None:
            segments.append(segment)
    for rect in page.rects:
        segment = _thin_rect_segment(rect, page_height)
        if segment is not None:
            segments.append(segment)
    return segments


def _segment_spans_three_word_characters(
    segment_x0: float,
    segment_x1: float,
    word: Mapping[str, object],
) -> bool:
    text = word.get("text")
    x0 = _field_number(word, "x0")
    x1 = _field_number(word, "x1")
    if (
        not isinstance(text, str)
        or not text
        or any(character.isspace() for character in text)
        or x0 is None
        or x1 is None
        or len(text) < 3
    ):
        return False

    word_width = abs(x1 - x0)
    character_width = word_width / len(text)
    if character_width <= 0:
        return False

    overlap = max(0.0, min(segment_x1, max(x0, x1)) - max(segment_x0, min(x0, x1)))
    # extract_words() supplies word boxes rather than per-character boxes. Treat
    # each character as an equal-width slice and require three character widths
    # of continuous overlap, which represents at least three consecutive chars.
    return overlap >= 3 * character_width


def detect_pdf_annotations(page: _PdfPage) -> bool:
    """Return whether pdfplumber reports any PDF annotations on the page."""
    return bool(page.annots)


def detect_strikethrough_vectors(page: _PdfPage) -> bool:
    """Detect horizontal vector strokes intersecting word-character mid-bands.

    Candidate lines and thin rectangles are compared with extracted word boxes.
    Word character widths are estimated evenly from each word's bounding box,
    keeping the heuristic deterministic and free of PDF/page mutations.
    """
    words = page.extract_words()
    for segment_x0, segment_x1, segment_top, segment_bottom in _candidate_segments(page):
        for word in words:
            word_top = _field_number(word, "top")
            word_bottom = _field_number(word, "bottom")
            if word_top is None or word_bottom is None:
                continue

            character_height = abs(word_bottom - word_top)
            if character_height <= 0:
                continue
            band_top = min(word_top, word_bottom) + 0.35 * character_height
            band_bottom = min(word_top, word_bottom) + 0.65 * character_height
            intersects_mid_band = segment_bottom >= band_top and segment_top <= band_bottom
            if intersects_mid_band and _segment_spans_three_word_characters(
                segment_x0, segment_x1, word
            ):
                return True
    return False
