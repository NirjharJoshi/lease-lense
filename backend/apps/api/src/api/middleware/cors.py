"""Strict CORS configuration for the API edge."""

from fastapi import FastAPI
from starlette.middleware.cors import CORSMiddleware

from api.config import ApiSettings

_ALLOWED_METHODS = ["GET", "POST", "OPTIONS"]
_ALLOWED_HEADERS = ["Accept", "Content-Type"]


def configure_cors(app: FastAPI, settings: ApiSettings) -> None:
    """Attach CORS middleware using only explicitly configured origins."""
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_methods=_ALLOWED_METHODS,
        allow_headers=_ALLOWED_HEADERS,
        expose_headers=["Retry-After"],
        allow_credentials=False,
    )
