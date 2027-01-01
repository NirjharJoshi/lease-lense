"""Allowlist-only structured JSON logging for the API edge."""

from __future__ import annotations

import json
import logging
import re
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
_SAFE_EVENTS = frozenset(
    {
        "scan_completed",
        "scan_failed",
        "scan_disconnected",
        "scan_queue_timeout",
        "scan_queue_saturated",
        "scan_slot_acquired",
        "rate_limit_fallback",
        "http_error",
        "request_validation_failed",
        "validation_failed",
        "unhandled_exception",
        "scan_pipeline_failed",
        "scan_stream_failed",
        "invalid_log_event",
    }
)
_SAFE_STAGES = frozenset(
    {
        "queued",
        "validating",
        "extracting",
        "triaging_pages",
        "analyzing_clauses",
        "verifying_quotes",
        "http",
        "validation",
        "streaming",
    }
)
_SAFE_ERROR_CODES = frozenset(
    {
        "INVALID_REQUEST",
        "TURNSTILE_FAILED",
        "PAYLOAD_TOO_LARGE",
        "UNSUPPORTED_MEDIA_TYPE",
        "PAGE_LIMIT_EXCEEDED",
        "PDF_PASSWORD_PROTECTED",
        "RATE_LIMIT_EXCEEDED",
        "INTERNAL_ERROR",
        "QUEUE_TIMEOUT",
        "PDF_CORRUPT_OR_ENCRYPTED",
        "NO_VALID_ENGLISH_LEASE_PAGES",
        "LLM_PROVIDER_UNAVAILABLE",
        "ANALYSIS_SCHEMA_ERROR",
    }
)
SAFE_VALIDATION_ERROR_TYPES = frozenset(
    {
        "unknown",
        "missing",
        "extra_forbidden",
        "int_parsing",
        "int_type",
        "string_type",
        "string_too_short",
        "string_too_long",
        "enum",
        "uuid_parsing",
        "datetime_parsing",
        "greater_than_equal",
        "less_than_equal",
        "greater_than",
        "less_than",
        "literal_error",
        "value_error",
        "model_type",
        "model_attributes_type",
        "list_type",
        "bool_parsing",
        "bool_type",
        "json_invalid",
        "too_long",
        "too_short",
        "union_tag_invalid",
        "union_tag_not_found",
        "float_parsing",
        "float_type",
        "bytes_type",
        "bytes_too_short",
        "bytes_too_long",
        "decimal_parsing",
        "decimal_type",
        "frozen_instance",
        "frozen_field",
        "is_instance_of",
        "set_type",
        "tuple_type",
        "dict_type",
        "url_parsing",
        "url_scheme",
        "timezone_aware",
        "timezone_naive",
    }
)
_SAFE_VALIDATION_LOC = re.compile(r"depth_[0-8]: [a-z0-9_]{1,64}\Z")
_SAFE_ERROR_CLASS = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,63}\Z")
_SAFE_MODEL_ID = re.compile(r"[A-Za-z0-9_.:/-]{1,128}\Z")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z")


def _safe_event(value: object) -> str:
    return value if isinstance(value, str) and value in _SAFE_EVENTS else "invalid_log_event"


def _safe_field_value(key: str, value: object) -> Any | None:
    """Keep allowlisted keys useful while rejecting unsafe or malformed values."""
    if key == "scan_id":
        return value if isinstance(value, str) and _UUID.fullmatch(value) else None
    if key == "stage":
        return value if isinstance(value, str) and value in _SAFE_STAGES else None
    if key == "input_mode":
        return value if isinstance(value, str) and value in {"pdf", "images"} else None
    if key == "error_code":
        return value if isinstance(value, str) and value in _SAFE_ERROR_CODES else None
    if key == "error_class":
        return value if isinstance(value, str) and _SAFE_ERROR_CLASS.fullmatch(value) else None
    if key == "rate_limit_backend":
        return (
            value
            if isinstance(value, str) and value in {"upstash", "memory", "memory_fallback"}
            else None
        )
    if key == "model_used":
        return value if isinstance(value, str) and _SAFE_MODEL_ID.fullmatch(value) else None
    if key == "validation_locs":
        if not isinstance(value, (list, tuple)):
            return None
        safe_locations = [
            item
            for item in value[:10]
            if (
                isinstance(item, str)
                and _SAFE_VALIDATION_LOC.fullmatch(item)
                and item.rsplit(": ", maxsplit=1)[-1] in SAFE_VALIDATION_ERROR_TYPES
            )
        ]
        return safe_locations or None

    limits = {
        "duration_ms": (0, 2**63 - 1),
        "page_count": (0, 15),
        "digital_pages": (0, 15),
        "vision_pages": (0, 15),
        "skipped_pages": (0, 15),
        "findings_count": (0, 2**63 - 1),
        "http_status": (100, 599),
    }
    bounds = limits.get(key)
    if bounds is not None and type(value) is int and bounds[0] <= value <= bounds[1]:
        return value
    return None


class AllowlistJsonFormatter(logging.Formatter):
    """Serialize only generated metadata and explicitly allowlisted record fields."""

    def format(self, record: logging.LogRecord) -> str:
        timestamp = datetime.now(UTC).isoformat(timespec="milliseconds")
        payload: dict[str, Any] = {
            "ts": timestamp.replace("+00:00", "Z"),
            "level": record.levelname if record.levelname in _SAFE_LEVELS else "ERROR",
        }

        if "event" in record.__dict__:
            payload["event"] = _safe_event(record.__dict__["event"])

        for key in sorted(_FIELD_KEYS):
            if key in record.__dict__:
                safe_value = _safe_field_value(key, record.__dict__[key])
                if safe_value is not None:
                    payload[key] = safe_value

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

    safe_fields: dict[str, Any] = {}
    for key, value in fields.items():
        if key not in _FIELD_KEYS:
            continue
        safe_value = _safe_field_value(key, value)
        if safe_value is not None:
            safe_fields[key] = safe_value

    _LOGGER.log(_SAFE_LEVELS[level], "", extra={"event": _safe_event(event), **safe_fields})
