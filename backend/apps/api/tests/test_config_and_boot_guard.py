"""Tests for API settings parsing and production startup validation."""

import pytest
from api.boot_guard import validate_production_boot_guard
from api.config import ApiSettings
from pydantic import ValidationError

_ENV_FIELDS = (
    "APP_ENV",
    "LLM_MODE",
    "RATE_LIMIT_BACKEND",
    "ALLOWED_ORIGINS",
    "MAX_UPLOAD_BYTES",
    "TURNSTILE_SECRET_KEY",
    "OPENROUTER_API_KEY_LEASE_LENSE",
    "IP_HASH_SALT",
    "UPSTASH_REDIS_REST_URL",
    "UPSTASH_REDIS_REST_TOKEN",
    "RATE_LIMIT_DAILY_MAX",
    "EMERGENCY_RATE_LIMIT_HOURLY_MAX",
    "MAX_CONCURRENT_SCANS",
    "QUEUE_TIMEOUT_SECONDS",
    "MOCK_LLM_DELAY_SECONDS",
)


def test_api_settings_have_safe_local_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in _ENV_FIELDS:
        monkeypatch.delenv(name, raising=False)

    settings = ApiSettings(_env_file=None)

    assert settings.app_env == "development"
    assert settings.llm_mode == "mock"
    assert settings.rate_limit_backend == "memory"
    assert settings.allowed_origins == ["http://localhost:5173"]
    assert settings.max_upload_bytes == 15_728_640
    assert settings.turnstile_secret_key == "1x0000000000000000000000000000000AA"
    assert settings.openrouter_api_key_lease_lense == ""
    assert settings.ip_hash_salt == "local-dev-salt-change-in-prod"
    assert settings.upstash_redis_rest_url == ""
    assert settings.upstash_redis_rest_token == ""
    assert settings.rate_limit_daily_max == 10
    assert settings.emergency_rate_limit_hourly_max == 1
    assert settings.max_concurrent_scans == 2
    assert settings.queue_timeout_seconds == 20
    assert settings.mock_llm_delay_seconds == 0.0


def test_api_settings_parse_environment_overrides(monkeypatch: pytest.MonkeyPatch) -> None:
    env_values = {
        "APP_ENV": "production",
        "LLM_MODE": "openrouter",
        "RATE_LIMIT_BACKEND": "upstash",
        "ALLOWED_ORIGINS": "https://lease.example, https://www.lease.example",
        "MAX_UPLOAD_BYTES": "1234",
        "TURNSTILE_SECRET_KEY": "production-turnstile-secret",
        "OPENROUTER_API_KEY_LEASE_LENSE": "production-openrouter-key",
        "IP_HASH_SALT": "production-salt",
        "UPSTASH_REDIS_REST_URL": "https://redis.example",
        "UPSTASH_REDIS_REST_TOKEN": "redis-token",
        "RATE_LIMIT_DAILY_MAX": "42",
        "EMERGENCY_RATE_LIMIT_HOURLY_MAX": "3",
        "MAX_CONCURRENT_SCANS": "4",
        "QUEUE_TIMEOUT_SECONDS": "30",
        "MOCK_LLM_DELAY_SECONDS": "3.5",
    }
    for name, value in env_values.items():
        monkeypatch.setenv(name, value)

    settings = ApiSettings(_env_file=None)

    assert settings.app_env == "production"
    assert settings.llm_mode == "openrouter"
    assert settings.rate_limit_backend == "upstash"
    assert settings.allowed_origins == [
        "https://lease.example",
        "https://www.lease.example",
    ]
    assert settings.max_upload_bytes == 1234
    assert settings.turnstile_secret_key == "production-turnstile-secret"
    assert settings.openrouter_api_key_lease_lense == "production-openrouter-key"
    assert settings.ip_hash_salt == "production-salt"
    assert settings.upstash_redis_rest_url == "https://redis.example"
    assert settings.upstash_redis_rest_token == "redis-token"
    assert settings.rate_limit_daily_max == 42
    assert settings.emergency_rate_limit_hourly_max == 3
    assert settings.max_concurrent_scans == 4
    assert settings.queue_timeout_seconds == 30
    assert settings.mock_llm_delay_seconds == 3.5


@pytest.mark.parametrize("delay", ["-1", "nan", "inf", "-inf", "invalid"])
def test_mock_llm_delay_rejects_invalid_values(monkeypatch: pytest.MonkeyPatch, delay: str) -> None:
    monkeypatch.setenv("MOCK_LLM_DELAY_SECONDS", delay)
    with pytest.raises(ValidationError):
        ApiSettings(_env_file=None)


@pytest.mark.parametrize(
    "overrides",
    [
        {"llm_mode": "mock"},
        {"turnstile_secret_key": ""},
        {"turnstile_secret_key": "1x0000-production-test"},
        {"turnstile_secret_key": "2x0000-production-test"},
        {"turnstile_secret_key": "3x0000-production-test"},
        {"openrouter_api_key_lease_lense": ""},
        {"ip_hash_salt": ""},
        {"ip_hash_salt": "local-dev-salt-change-in-prod"},
        {"allowed_origins": []},
        {"allowed_origins": ["https://lease.example", "*"]},
    ],
)
def test_production_boot_guard_rejects_unsafe_settings(
    overrides: dict[str, object],
) -> None:
    values: dict[str, object] = {
        "app_env": "production",
        "llm_mode": "openrouter",
        "turnstile_secret_key": "production-turnstile-secret",
        "openrouter_api_key_lease_lense": "production-openrouter-key",
        "ip_hash_salt": "production-salt",
        "allowed_origins": ["https://lease.example"],
    }
    values.update(overrides)
    settings = ApiSettings(_env_file=None, **values)

    with pytest.raises(RuntimeError):
        validate_production_boot_guard(settings)


def test_production_boot_guard_accepts_valid_production_settings() -> None:
    settings = ApiSettings(
        _env_file=None,
        app_env="production",
        llm_mode="openrouter",
        turnstile_secret_key="production-turnstile-secret",
        openrouter_api_key_lease_lense="production-openrouter-key",
        ip_hash_salt="production-salt",
        allowed_origins=["https://lease.example"],
    )

    validate_production_boot_guard(settings)


def test_production_boot_guard_permits_safe_local_development_defaults() -> None:
    settings = ApiSettings(_env_file=None)

    validate_production_boot_guard(settings)
