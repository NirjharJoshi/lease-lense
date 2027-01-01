from __future__ import annotations

import os
from collections.abc import Mapping
from typing import Literal

from scanner_core.ports import LlmProviderConfig, ModelRoutingConfig


class LlmConfigurationError(RuntimeError):
    """Raised when the configured live LLM cannot be used safely."""


class EnvOwnerKeyResolver:
    """Resolve the owner-funded OpenRouter key and model routes from configuration."""

    def __init__(
        self,
        environment: Mapping[str, str] | None = None,
        *,
        llm_mode: Literal["mock", "openrouter"] | None = None,
        model_routing: ModelRoutingConfig | None = None,
    ) -> None:
        self._environment = dict(os.environ if environment is None else environment)
        configured_mode = llm_mode or self._environment.get("LLM_MODE", "openrouter")
        normalized_mode = configured_mode.strip().lower()
        if normalized_mode == "mock":
            self._llm_mode: Literal["mock", "openrouter"] = "mock"
        elif normalized_mode == "openrouter":
            self._llm_mode = "openrouter"
        else:
            raise LlmConfigurationError("LLM_MODE must be 'mock' or 'openrouter'")
        self._model_routing = model_routing

    def resolve(self) -> LlmProviderConfig:
        api_key = self._environment.get("OPENROUTER_API_KEY_LEASE_LENSE", "").strip()
        if self._llm_mode == "openrouter" and not api_key:
            raise LlmConfigurationError(
                "OPENROUTER_API_KEY_LEASE_LENSE is required when LLM_MODE=openrouter"
            )
        try:
            routing = self._model_routing or ModelRoutingConfig.from_environment(self._environment)
        except ValueError as error:
            raise LlmConfigurationError(str(error)) from None
        return LlmProviderConfig(api_key=api_key, routing=routing)
