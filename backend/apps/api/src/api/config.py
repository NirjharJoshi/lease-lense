"""Runtime settings for the HTTP API and edge adapters."""

from typing import Annotated

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class ApiSettings(BaseSettings):
    """Environment-backed API configuration with safe local defaults."""

    model_config = SettingsConfigDict(case_sensitive=False, extra="ignore")

    app_env: str = "development"
    llm_mode: str = "mock"
    rate_limit_backend: str = "memory"
    allowed_origins: Annotated[list[str], NoDecode] = ["http://localhost:5173"]
    max_upload_bytes: int = 15_728_640
    turnstile_secret_key: str = "1x0000000000000000000000000000000AA"
    openrouter_api_key_lease_lense: str = ""
    ip_hash_salt: str = "local-dev-salt-change-in-prod"
    upstash_redis_rest_url: str = ""
    upstash_redis_rest_token: str = ""
    rate_limit_daily_max: int = 10
    emergency_rate_limit_hourly_max: int = 1
    max_concurrent_scans: int = 2
    queue_timeout_seconds: int = 20
    mock_llm_delay_seconds: float = Field(default=0.0, ge=0, allow_inf_nan=False)

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def parse_allowed_origins(cls, value: str | list[str]) -> list[str]:
        """Parse the comma-separated origin format used by `backend/.env.example`."""
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value
