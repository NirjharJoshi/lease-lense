from __future__ import annotations

from scanner_core.ports import ReportStore
from scanner_core.schemas import ScanReport


class NoOpReportStore:
    """Zero-retention report store; saving a report has no side effects."""

    __slots__ = ()

    async def save(self, report: ScanReport) -> None:
        """Accept a report without storing or transmitting it."""
        _ = report


# Keep the adapter's structural compatibility checked by mypy.
_REPORT_STORE_CONTRACT: ReportStore = NoOpReportStore()
