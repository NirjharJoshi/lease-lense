"""Pure ASGI request-body size guard for the API edge."""

from __future__ import annotations

import json

from starlette.types import ASGIApp, Message, Receive, Scope, Send

_MAX_BODY_ERROR = json.dumps(
    {
        "error_code": "PAYLOAD_TOO_LARGE",
        "message": "Request body exceeds the maximum allowed size.",
    },
    separators=(",", ":"),
).encode("utf-8")


class _BodyLimitExceeded(Exception):
    """Internal signal used to stop consuming an oversized request body."""


class MaxBodySizeMiddleware:
    """Reject oversized HTTP request bodies without buffering them."""

    def __init__(self, app: ASGIApp, max_upload_bytes: int) -> None:
        if max_upload_bytes <= 0:
            raise ValueError("max_upload_bytes must be positive")
        self.app = app
        self.max_upload_bytes = max_upload_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        if self._declared_length_exceeds_limit(scope):
            await self._send_payload_too_large(send)
            return

        received_bytes = 0
        body_limit_exceeded = False

        async def limited_receive() -> Message:
            nonlocal received_bytes, body_limit_exceeded
            message = await receive()
            if message["type"] == "http.request":
                received_bytes += len(message.get("body", b""))
                if received_bytes > self.max_upload_bytes:
                    body_limit_exceeded = True
                    raise _BodyLimitExceeded
            return message

        async def guarded_send(message: Message) -> None:
            # FastAPI's inner error middleware may try to send a 500 after the
            # receive wrapper raises. Suppress that response so the edge can
            # return the stable 413 payload instead.
            if not body_limit_exceeded:
                await send(message)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except _BodyLimitExceeded:
            pass
        except Exception:
            if not body_limit_exceeded:
                raise

        if body_limit_exceeded:
            await self._send_payload_too_large(send)

    def _declared_length_exceeds_limit(self, scope: Scope) -> bool:
        for name, value in scope.get("headers", []):
            if name.lower() != b"content-length":
                continue
            try:
                if int(value) > self.max_upload_bytes:
                    return True
            except ValueError:
                # Malformed or misleading headers are still protected by the
                # receive-side byte counter.
                continue
        return False

    @staticmethod
    async def _send_payload_too_large(send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 413,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(_MAX_BODY_ERROR)).encode("ascii")),
                ],
            }
        )
        await send(
            {
                "type": "http.response.body",
                "body": _MAX_BODY_ERROR,
                "more_body": False,
            }
        )
