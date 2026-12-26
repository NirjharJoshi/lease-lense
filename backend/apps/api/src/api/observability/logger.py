"""Allowlist-only structured JSON logging for the API edge."""

from __future__ import annotations

import json
import logging
import sys
from datetime import UTC, datetime
from typing import Any

ALLOWED_LOG_KEYS: frozenset[str] = frozenset(
    {
        "ts",
        "level",
        "event",
        "scan_id",
        "stage",
        "duration_ms",
        "input_mode",
        "page_count",
        "digital_pages",
        "vision_pages",
        "skipped_pages",
        "findings_count",
        "http_status",
        "error_code",
        "model_used",
        "rate_limit_backend",
        "error_class",
        "validation_locs",
    }
)

_SAFE_LEVELS: dict[str, int] = {
    "INFO": logging.INFO,
    "WARNING": logging.WARNING,
    "ERROR": logging.ERROR,
}
_GENERATED_KEYS = frozenset({"ts", "level", "event"})
_FIELD_KEYS = ALLOWED_LOG_KEYS - _GENERATED_KEYS


class AllowlistJsonFormatter(logging.Formatter):
    """Serialize only generated metadata and explicitly allowlisted record fields."""

    def format(self, record: logging.LogRecord) -> str:
        timestamp = datetime.now(UTC).isoformat(timespec="milliseconds")
        payload: dict[str, Any] = {
            "ts": timestamp.replace("+00:00", "Z"),
            "level": record.levelname,
        }

        event = record.__dict__.get("event")
        if isinstance(event, str):
            payload["event"] = event

        for key in sorted(_FIELD_KEYS):
            if key in record.__dict__:
                payload[key] = record.__dict__[key]

        # Deliberately do not call getMessage() or formatException(): both can
        # expose untrusted input through message text, validation errors, or traces.
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


class _DynamicStdoutHandler(logging.Handler):
    """Write to the current stdout so capture and redirected output stay effective."""

    def emit(self, record: logging.LogRecord) -> None:
        try:
            line = self.format(record)
            sys.stdout.write(f"{line}\n")
            sys.stdout.flush()
        except Exception:
            # Logging must not expose formatter/serialization failures to stderr.
            return


def _configured_logger() -> logging.Logger:
    logger = logging.getLogger("api.allowlist_json")
    logger.setLevel(logging.INFO)
    logger.propagate = False
    if not any(isinstance(handler, _DynamicStdoutHandler) for handler in logger.handlers):
        handler = _DynamicStdoutHandler()
        handler.setFormatter(AllowlistJsonFormatter())
        logger.addHandler(handler)
    return logger


_LOGGER = _configured_logger()


def log_event(level: str, event: str, **fields: Any) -> None:
    """Emit a structured record, dropping every field outside the allowlist."""
    if level not in _SAFE_LEVELS:
        raise ValueError("level must be one of: INFO, WARNING, ERROR")

    safe_fields = {key: value for key, value in fields.items() if key in _FIELD_KEYS}
    _LOGGER.log(_SAFE_LEVELS[level], "", extra={"event": event, **safe_fields})
