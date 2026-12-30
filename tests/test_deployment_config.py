"""Task-scoped checks for local Docker parity and the Render blueprint."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import unittest

try:
    import yaml
except ModuleNotFoundError:
    yaml = None


ROOT = Path(__file__).resolve().parents[1]
TEST_SITE_KEY = "1x00000000000000000000AA"
TEST_SECRET_KEY = "1x0000000000000000000000000000000AA"


class DeploymentConfigTests(unittest.TestCase):
    def compose_config(self, *, redis: bool = False) -> dict:
        if shutil.which("docker") is None:
            self.skipTest("Docker Compose is not installed")
        command = ["docker", "compose"]
        if redis:
            command.extend(["--profile", "redis"])
        command.extend(["config", "--format", "json"])
        env = {
            **os.environ,
            "LLM_MODE": "mock",
            "RATE_LIMIT_BACKEND": "memory",
            "OPENROUTER_API_KEY_LEASE_LENSE": "",
            "UPSTASH_REDIS_REST_URL": "http://redis-rest:80",
            "UPSTASH_REDIS_REST_TOKEN": "local-dev-token",
        }
        result = subprocess.run(
            command,
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        return json.loads(result.stdout)

    def test_frontend_image_is_dev_ready_without_shipping_local_artifacts(self) -> None:
        dockerfile = (ROOT / "frontend/Dockerfile.dev").read_text(encoding="utf-8")
        self.assertIn("FROM node:22-alpine", dockerfile)
        self.assertIn("RUN npm ci", dockerfile)
        self.assertIn("EXPOSE 5173", dockerfile)
        self.assertIn('"--host", "0.0.0.0", "--port", "5173"', dockerfile)
        dockerignore = (ROOT / "frontend/.dockerignore").read_text(encoding="utf-8")
        for pattern in ("node_modules/", "dist/", ".env*"):
            with self.subTest(pattern=pattern):
                self.assertIn(pattern, dockerignore.splitlines())

    def test_default_compose_is_zero_cost_and_uses_production_backend_image(self) -> None:
        services = self.compose_config()["services"]
        self.assertEqual(
            {name for name, service in services.items() if not service.get("profiles")},
            {"api", "frontend"},
        )
        api = services["api"]
        frontend = services["frontend"]
        self.assertEqual(api["build"]["context"], str(ROOT / "backend"))
        self.assertEqual(api["build"]["dockerfile"], "apps/api/Dockerfile")
        self.assertEqual(frontend["build"]["dockerfile"], "Dockerfile.dev")
        self.assertEqual(api["environment"]["APP_ENV"], "development")
        self.assertEqual(api["environment"]["LLM_MODE"], "mock")
        self.assertEqual(api["environment"]["RATE_LIMIT_BACKEND"], "memory")
        self.assertEqual(api["environment"]["ALLOWED_ORIGINS"], "http://localhost:5173")
        self.assertEqual(api["environment"]["TURNSTILE_SECRET_KEY"], TEST_SECRET_KEY)
        self.assertEqual(frontend["environment"]["VITE_TURNSTILE_SITE_KEY"], TEST_SITE_KEY)
        self.assertEqual(frontend["environment"]["VITE_API_BASE_URL"], "http://localhost:8000")
        self.assertEqual(frontend["ports"][0]["published"], "5173")
        self.assertEqual(api["ports"][0]["published"], "8000")

    def test_optional_redis_profile_exposes_upstash_compatible_rest_proxy(self) -> None:
        services = self.compose_config(redis=True)["services"]
        self.assertEqual(set(services), {"api", "frontend", "redis", "redis-rest"})
        self.assertEqual(
            services["redis-rest"]["depends_on"]["redis"]["condition"], "service_started"
        )
        self.assertEqual(services["redis-rest"]["environment"]["SRH_MODE"], "env")
        self.assertEqual(
            services["redis-rest"]["environment"]["SRH_CONNECTION_STRING"],
            "redis://redis:6379",
        )
        self.assertEqual(
            services["redis-rest"]["environment"]["SRH_TOKEN"],
            services["api"]["environment"]["UPSTASH_REDIS_REST_TOKEN"],
        )
        self.assertEqual(
            services["api"]["environment"]["UPSTASH_REDIS_REST_URL"],
            "http://redis-rest:80",
        )

    @unittest.skipIf(yaml is None, "Install PyYAML to parse the Render blueprint")
    def test_render_blueprint_filters_builds_and_requires_production_credentials(self) -> None:
        config = yaml.safe_load((ROOT / "render.yaml").read_text(encoding="utf-8"))
        (service,) = config["services"]
        for key, expected in {
            "type": "web",
            "name": "rent-redflag-scanner-api",
            "runtime": "docker",
            "plan": "free",
            "dockerfilePath": "./backend/apps/api/Dockerfile",
            "dockerContext": "./backend",
            "healthCheckPath": "/api/health",
        }.items():
            with self.subTest(key=key):
                self.assertEqual(service[key], expected)
        self.assertEqual(service["buildFilter"]["paths"], ["backend/**"])
        env_vars = {item["key"]: item for item in service["envVars"]}
        for key, value in {
            "APP_ENV": "production",
            "LLM_MODE": "openrouter",
            "RATE_LIMIT_BACKEND": "upstash",
            "MAX_CONCURRENT_SCANS": "2",
        }.items():
            with self.subTest(key=key):
                self.assertEqual(env_vars[key], {"key": key, "value": value})
        for key in (
            "STAGE1_MODEL_PRIMARY",
            "STAGE1_MODEL_FALLBACK",
            "STAGE2_MODEL_PRIMARY",
            "STAGE2_MODEL_FALLBACK",
            "OPENROUTER_API_KEY_LEASE_LENSE",
            "TURNSTILE_SECRET_KEY",
            "UPSTASH_REDIS_REST_URL",
            "UPSTASH_REDIS_REST_TOKEN",
            "IP_HASH_SALT",
            "ALLOWED_ORIGINS",
        ):
            with self.subTest(key=key):
                self.assertEqual(env_vars[key], {"key": key, "sync": False})


if __name__ == "__main__":
    unittest.main()
