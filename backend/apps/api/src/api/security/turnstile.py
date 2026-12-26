"""Cloudflare Turnstile verification at the API trust boundary."""

from __future__ import annotations

from typing import Protocol

import httpx
from api.errors import ApiHttpError, HttpErrorCode

_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
_SITEVERIFY_TIMEOUT_SECONDS = 5.0
_FAILURE_MESSAGE = "Bot verification failed."


class TurnstileVerifier(Protocol):
    """Provider-neutral interface for server-side bot verification."""

    async def verify(self, token: str | None) -> None:
        """Raise a user-safe API error unless the supplied token is valid."""


class CloudflareTurnstileVerifier:
    """Verify a token with Cloudflare using an injected asynchronous HTTP client."""

    def __init__(self, client: httpx.AsyncClient, secret_key: str) -> None:
        self._client = client
        self._secret_key = secret_key

    async def verify(self, token: str | None) -> None:
        """Verify one token, failing closed without exposing provider or token data."""
        if token is None or not token.strip():
            raise self._failure()

        try:
            response = await self._client.post(
                _SITEVERIFY_URL,
                data={"secret": self._secret_key, "response": token},
                timeout=_SITEVERIFY_TIMEOUT_SECONDS,
            )
        except httpx.RequestError:
            raise self._failure() from None

        if response.status_code != httpx.codes.OK:
            raise self._failure()

        try:
            payload: object = response.json()
        except ValueError:
            raise self._failure() from None

        if not isinstance(payload, dict) or payload.get("success") is not True:
            raise self._failure()

    @staticmethod
    def _failure() -> ApiHttpError:
        return ApiHttpError(HttpErrorCode.TURNSTILE_FAILED, _FAILURE_MESSAGE)
