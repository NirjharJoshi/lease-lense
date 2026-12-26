"""ASGI coverage for request-body limits and strict CORS policy."""

import asyncio
import json
from collections.abc import Sequence
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from starlette.types import Message, Scope

from api.config import ApiSettings
from api.middleware import MaxBodySizeMiddleware, configure_cors


def _scope(headers: Sequence[tuple[bytes, bytes]]) -> Scope:
    return {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/upload",
        "raw_path": b"/upload",
        "query_string": b"",
        "headers": list(headers),
        "client": ("127.0.0.1", 12345),
        "server": ("testserver", 80),
    }


async def _invoke_asgi(
    app: Any,
    scope: Scope,
    request_messages: Sequence[Message],
) -> list[Message]:
    message_index = 0
    sent_messages: list[Message] = []

    async def receive() -> Message:
        nonlocal message_index
        if message_index < len(request_messages):
            message = request_messages[message_index]
            message_index += 1
            return message
        return {"type": "http.disconnect"}

    async def send(message: Message) -> None:
        sent_messages.append(message)

    await app(scope, receive, send)
    return sent_messages


def _response(messages: Sequence[Message]) -> tuple[int, dict[bytes, bytes], bytes]:
    start = next(message for message in messages if message["type"] == "http.response.start")
    assert start["type"] == "http.response.start"
    headers = dict(start.get("headers", []))
    body = b"".join(
        message.get("body", b"") for message in messages if message["type"] == "http.response.body"
    )
    return start["status"], headers, body


def _upload_app() -> FastAPI:
    app = FastAPI()

    @app.post("/upload")
    async def upload(request: Request) -> dict[str, int]:
        body = await request.body()
        return {"size": len(body)}

    return app


def test_content_length_above_limit_is_rejected_before_app_runs() -> None:
    max_upload_bytes = 8
    app_called = False
    app = FastAPI()

    @app.post("/upload")
    async def upload(request: Request) -> dict[str, int]:
        nonlocal app_called
        app_called = True
        return {"size": len(await request.body())}

    guarded_app = MaxBodySizeMiddleware(app, max_upload_bytes)
    messages = asyncio.run(
        _invoke_asgi(
            guarded_app,
            _scope([(b"content-length", b"9")]),
            [],
        )
    )

    status, headers, body = _response(messages)
    assert status == 413
    assert headers[b"content-type"] == b"application/json"
    assert json.loads(body) == {
        "error_code": "PAYLOAD_TOO_LARGE",
        "message": "Request body exceeds the maximum allowed size.",
    }
    assert not app_called


@pytest.mark.parametrize(
    "headers",
    [
        [],
        [(b"transfer-encoding", b"chunked")],
        [(b"content-length", b"1")],
    ],
    ids=["no-content-length", "chunked", "underreported-content-length"],
)
def test_streaming_body_above_limit_is_rejected_mid_stream(
    headers: Sequence[tuple[bytes, bytes]],
) -> None:
    max_upload_bytes = 3
    request_messages: list[Message] = [
        {"type": "http.request", "body": b"ab", "more_body": True},
        {"type": "http.request", "body": b"cd", "more_body": False},
    ]
    guarded_app = MaxBodySizeMiddleware(_upload_app(), max_upload_bytes)
    messages = asyncio.run(_invoke_asgi(guarded_app, _scope(headers), request_messages))

    status, _headers, body = _response(messages)
    assert status == 413
    assert json.loads(body)["error_code"] == "PAYLOAD_TOO_LARGE"


def test_body_at_limit_passes_through_without_buffer_limit_error() -> None:
    max_upload_bytes = 4
    request_messages: list[Message] = [
        {"type": "http.request", "body": b"ab", "more_body": True},
        {"type": "http.request", "body": b"cd", "more_body": False},
    ]
    guarded_app = MaxBodySizeMiddleware(_upload_app(), max_upload_bytes)
    messages = asyncio.run(_invoke_asgi(guarded_app, _scope([]), request_messages))

    status, _headers, body = _response(messages)
    assert status == 200
    assert json.loads(body) == {"size": max_upload_bytes}


def _cors_app() -> FastAPI:
    app = FastAPI()

    @app.get("/")
    async def read_root() -> dict[str, str]:
        return {"status": "ok"}

    configure_cors(app, ApiSettings(allowed_origins=["https://tenant.example"]))
    return app


def test_allowed_origin_cors_preflight_succeeds_with_restricted_policy() -> None:
    response = TestClient(_cors_app()).options(
        "/",
        headers={
            "Origin": "https://tenant.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "accept, content-type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "https://tenant.example"
    assert "access-control-allow-credentials" not in response.headers
    allowed_methods = {
        method.strip() for method in response.headers["access-control-allow-methods"].split(",")
    }
    assert allowed_methods == {"GET", "POST", "OPTIONS"}
    allowed_headers = {
        header.strip().lower()
        for header in response.headers["access-control-allow-headers"].split(",")
    }
    assert allowed_headers == {
        "accept",
        "accept-language",
        "content-language",
        "content-type",
    }


def test_non_safelisted_request_header_preflight_is_rejected() -> None:
    response = TestClient(_cors_app()).options(
        "/",
        headers={
            "Origin": "https://tenant.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization",
        },
    )

    assert response.status_code == 400


def test_disallowed_origin_preflight_is_rejected() -> None:
    response = TestClient(_cors_app()).options(
        "/",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers


def test_disallowed_origin_simple_request_has_no_allow_origin_header() -> None:
    response = TestClient(_cors_app()).get(
        "/",
        headers={"Origin": "https://untrusted.example"},
    )

    assert response.status_code == 200
    assert "access-control-allow-origin" not in response.headers
