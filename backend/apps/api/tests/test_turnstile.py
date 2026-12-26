"""Unit tests for the fail-closed Cloudflare Turnstile adapter."""

from __future__ import annotations

import asyncio
from urllib.parse import parse_qs

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from api.errors import ApiHttpError, HttpErrorCode, register_error_handlers
from api.security.turnstile import CloudflareTurnstileVerifier

_SECRET_KEY = "synthetic-test-secret"
_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


def _assert_denied(
    token: str | None,
    handler: httpx.MockTransport,
) -> ApiHttpError:
    async def verify() -> None:
        async with httpx.AsyncClient(transport=handler) as client:
            verifier = CloudflareTurnstileVerifier(client, _SECRET_KEY)
            await verifier.verify(token)

    with pytest.raises(ApiHttpError) as raised:
        asyncio.run(verify())

    assert raised.value.status_code == 403
    assert raised.value.error_code is HttpErrorCode.TURNSTILE_FAILED
    assert raised.value.message == "Bot verification failed."
    return raised.value


def test_valid_token_is_posted_as_form_data_with_bounded_timeout() -> None:
    token = "synthetic-valid-token"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"success": True})

    async def verify() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            verifier = CloudflareTurnstileVerifier(client, _SECRET_KEY)
            await verifier.verify(token)

    asyncio.run(verify())

    assert len(requests) == 1
    request = requests[0]
    assert request.method == "POST"
    assert str(request.url) == _SITEVERIFY_URL
    assert request.headers["content-type"].startswith("application/x-www-form-urlencoded")
    assert parse_qs(request.content.decode("ascii")) == {
        "secret": [_SECRET_KEY],
        "response": [token],
    }
    timeout_values = request.extensions["timeout"]
    assert max(timeout_values.values()) <= 5.0


@pytest.mark.parametrize("token", [None, "", " \t\n"], ids=["missing", "empty", "whitespace"])
def test_missing_or_blank_token_fails_without_network_call(token: str | None) -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"success": True})

    _assert_denied(token, httpx.MockTransport(handler))
    assert requests == []


@pytest.mark.parametrize(
    "payload",
    [
        {"success": False},
        {"success": False, "error-codes": ["timeout-or-duplicate"]},
        {"success": "true"},
        [],
    ],
    ids=["rejected", "replayed", "non-boolean-success", "malformed-shape"],
)
def test_unsuccessful_or_malformed_siteverify_payload_fails_closed(payload: object) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=payload)

    _assert_denied("synthetic-token", httpx.MockTransport(handler))


@pytest.mark.parametrize(
    ("status_code", "body"),
    [
        (500, b"upstream failure"),
        (200, b"not-json"),
    ],
    ids=["upstream-5xx", "malformed-json"],
)
def test_upstream_http_errors_and_malformed_json_fail_closed(
    status_code: int,
    body: bytes,
) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, content=body)

    _assert_denied("synthetic-token", httpx.MockTransport(handler))


def test_network_timeout_fails_closed() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("synthetic timeout", request=request)

    _assert_denied("synthetic-token", httpx.MockTransport(handler))


def test_rejected_token_and_client_ip_are_absent_from_response_and_logs(
    capsys: pytest.CaptureFixture[str],
) -> None:
    token = "synthetic-sensitive-token"
    client_ip = "203.0.113.17"
    app = FastAPI()

    @app.post("/verify")
    async def verify(request: Request) -> dict[str, bool]:
        body = await request.json()
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda _request: httpx.Response(200, json={"success": False})
            )
        ) as client:
            verifier = CloudflareTurnstileVerifier(client, _SECRET_KEY)
            await verifier.verify(body.get("token"))
        return {"verified": True}

    register_error_handlers(app)
    response = TestClient(app).post(
        "/verify",
        json={"token": token},
        headers={"x-forwarded-for": client_ip},
    )

    assert response.status_code == 403
    assert token not in response.text
    output = capsys.readouterr().out
    assert token not in output
    assert client_ip not in output
