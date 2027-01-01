"""Tests for allowlist-only structured API logging."""

import json
import logging
from datetime import datetime
from typing import Any

import pytest
from api.observability.logger import (
    ALLOWED_LOG_KEYS,
    AllowlistJsonFormatter,
    log_event,
)


def _parse_single_line(output: str) -> dict[str, Any]:
    lines = output.splitlines()
    assert len(lines) == 1
    parsed: dict[str, Any] = json.loads(lines[0])
    assert set(parsed) <= ALLOWED_LOG_KEYS
    return parsed


def test_log_event_drops_forbidden_fields_and_emits_json(
    capsys: pytest.CaptureFixture[str],
) -> None:
    log_event(
        "INFO",
        "scan_completed",
        scan_id="00000000-0000-4000-8000-000000000001",
        stage="validating",
        ip="203.0.113.8",
        filename="tenant-canary.pdf",
        lease_text="lease-canary",
        turnstile_token="turnstile-canary",
        quote="quote-canary",
        arbitrary_extra="extra-canary",
    )

    record = _parse_single_line(capsys.readouterr().out)
    assert record["level"] == "INFO"
    assert record["event"] == "scan_completed"
    assert record["stage"] == "validating"
    assert record["scan_id"] == "00000000-0000-4000-8000-000000000001"
    assert "ip" not in record
    assert "filename" not in record
    assert "lease_text" not in record
    assert "turnstile_token" not in record
    assert "quote" not in record
    assert "arbitrary_extra" not in record
    assert all(
        canary not in json.dumps(record)
        for canary in (
            "203.0.113.8",
            "tenant-canary.pdf",
            "lease-canary",
            "turnstile-canary",
            "quote-canary",
            "extra-canary",
        )
    )


def test_log_event_drops_untrusted_allowlisted_values(
    capsys: pytest.CaptureFixture[str],
) -> None:
    log_event(
        "ERROR",
        "private-event-canary",
        stage="private-stage-canary",
        error_code="private-error-canary",
        error_class="private-error-class-canary",
        validation_locs=["depth_2: private-canary"],
        http_status=True,
    )

    record = _parse_single_line(capsys.readouterr().out)
    assert record["event"] == "invalid_log_event"
    assert "stage" not in record
    assert "error_code" not in record
    assert "error_class" not in record
    assert "validation_locs" not in record
    assert "http_status" not in record
    assert "canary" not in json.dumps(record)


def test_formatter_omits_message_exception_and_unallowlisted_record_fields() -> None:
    record = logging.LogRecord(
        name="test",
        level=logging.ERROR,
        pathname=__file__,
        lineno=1,
        msg="raw-message-canary",
        args=(),
        exc_info=None,
    )
    record.event = "scan_failed"
    record.error_code = "INTERNAL_ERROR"
    record.error_class = "ValueError"
    record.validation_locs = ["depth_3: enum"]
    record.lease_text = "raw-lease-canary"
    record.traceback = "raw-traceback-canary"
    record.exc_info = (ValueError, ValueError("raw-exception-canary"), None)

    payload = json.loads(AllowlistJsonFormatter().format(record))

    assert set(payload) <= ALLOWED_LOG_KEYS
    assert payload["event"] == "scan_failed"
    assert payload["error_code"] == "INTERNAL_ERROR"
    assert payload["error_class"] == "ValueError"
    assert payload["validation_locs"] == ["depth_3: enum"]
    serialized = json.dumps(payload)
    assert "raw-message-canary" not in serialized
    assert "raw-lease-canary" not in serialized
    assert "raw-traceback-canary" not in serialized
    assert "raw-exception-canary" not in serialized


def test_formatter_sanitizes_values_even_for_allowlisted_keys() -> None:
    record = logging.LogRecord("test", logging.ERROR, __file__, 1, "ignored", (), None)
    record.levelname = "private-level-canary"
    record.event = "private-event-canary"
    record.error_code = "private-error-canary"
    record.validation_locs = ["depth_2: private-canary"]

    payload = json.loads(AllowlistJsonFormatter().format(record))

    assert payload["level"] == "ERROR"
    assert payload["event"] == "invalid_log_event"
    assert "error_code" not in payload
    assert "validation_locs" not in payload
    assert "canary" not in json.dumps(payload)


def test_formatter_generates_iso8601_utc_timestamp() -> None:
    record = logging.LogRecord("test", logging.INFO, __file__, 1, "ignored", (), None)
    record.event = "scan_completed"

    payload = json.loads(AllowlistJsonFormatter().format(record))
    timestamp = datetime.fromisoformat(payload["ts"].replace("Z", "+00:00"))

    assert timestamp.tzinfo is not None
    assert timestamp.utcoffset().total_seconds() == 0
    assert payload["level"] == "INFO"


@pytest.mark.parametrize("level", ["INFO", "WARNING", "ERROR"])
def test_log_event_accepts_only_supported_levels(
    level: str, capsys: pytest.CaptureFixture[str]
) -> None:
    log_event(level, "scan_completed", http_status=200)

    payload = _parse_single_line(capsys.readouterr().out)
    assert payload["level"] == level
    assert payload["http_status"] == 200


def test_log_event_rejects_unsupported_level(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(ValueError, match="INFO, WARNING, ERROR"):
        log_event("DEBUG", "scan_completed")

    assert capsys.readouterr().out == ""
