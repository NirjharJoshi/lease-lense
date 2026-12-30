"""Fail-fast checks for production-only API configuration."""

from api.config import ApiSettings

_CLOUDFLARE_TEST_SECRET_PREFIXES = ("1x0000", "2x0000", "3x0000")
_DEFAULT_IP_HASH_SALT = "local-dev-salt-change-in-prod"


def validate_production_boot_guard(settings: ApiSettings) -> None:
    """Reject unsafe production settings without exposing configured secrets."""
    if settings.app_env != "production":
        return

    problems: list[str] = []
    if settings.llm_mode != "openrouter":
        problems.append("LLM_MODE must be 'openrouter'")

    turnstile_secret = settings.turnstile_secret_key.strip()
    if not turnstile_secret or turnstile_secret.startswith(_CLOUDFLARE_TEST_SECRET_PREFIXES):
        problems.append("TURNSTILE_SECRET_KEY must be a production secret")

    if not settings.openrouter_api_key_lease_lense.strip():
        problems.append("OPENROUTER_API_KEY_LEASE_LENSE must be set")

    ip_hash_salt = settings.ip_hash_salt.strip()
    if not ip_hash_salt or ip_hash_salt == _DEFAULT_IP_HASH_SALT:
        problems.append("IP_HASH_SALT must be set to a production value")

    origins = [origin.strip() for origin in settings.allowed_origins if origin.strip()]
    if not origins or "*" in origins:
        problems.append("ALLOWED_ORIGINS must be non-empty and must not contain '*'")

    if problems:
        raise RuntimeError("Invalid production configuration: " + "; ".join(problems))
