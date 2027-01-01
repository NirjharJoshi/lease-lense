"""Checks for the repository's initial, dependency-free root scaffold."""

from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class RootScaffoldTests(unittest.TestCase):
    def test_mit_license_is_present(self) -> None:
        license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertIn("MIT License", license_text)
        self.assertIn("Permission is hereby granted, free of charge", license_text)
        self.assertIn('THE SOFTWARE IS PROVIDED "AS IS"', license_text)

    def test_gitignore_covers_required_local_and_build_artifacts(self) -> None:
        ignored = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
        for pattern in (
            ".env",
            ".venv/",
            "node_modules/",
            "dist/",
            ".pytest_cache/",
            ".mypy_cache/",
        ):
            with self.subTest(pattern=pattern):
                self.assertIn(pattern, ignored)
        self.assertIn("!.env.example", ignored)

    def test_separate_env_templates_have_safe_service_defaults(self) -> None:
        def read_values(path: Path) -> dict[str, str]:
            values = {}
            for line in path.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    key, value = line.split("=", 1)
                    values[key] = value
            return values

        backend_values = read_values(ROOT / "backend/.env.example")
        frontend_values = read_values(ROOT / "frontend/.env.example")

        self.assertEqual(backend_values["APP_ENV"], "development")
        self.assertEqual(backend_values["LLM_MODE"], "mock")
        self.assertEqual(backend_values["RATE_LIMIT_BACKEND"], "memory")
        self.assertEqual(backend_values["ALLOWED_ORIGINS"], "http://localhost:5173")
        self.assertEqual(
            backend_values["TURNSTILE_SECRET_KEY"], "1x0000000000000000000000000000000AA"
        )
        self.assertEqual(backend_values["OPENROUTER_API_KEY_LEASE_LENSE"], "")
        self.assertTrue(backend_values["STAGE1_MODEL_PRIMARY"])
        self.assertNotIn("VITE_API_BASE_URL", backend_values)

        self.assertEqual(frontend_values["VITE_API_BASE_URL"], "http://localhost:8000")
        self.assertEqual(
            frontend_values["VITE_TURNSTILE_SITE_KEY"], "1x00000000000000000000AA"
        )
        self.assertNotIn("OPENROUTER_API_KEY_LEASE_LENSE", frontend_values)

    def test_makefile_declares_required_targets(self) -> None:
        makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
        phony = next(line for line in makefile.splitlines() if line.startswith(".PHONY:"))
        targets = set(phony.partition(":")[2].split())
        self.assertTrue(
            {
                "setup",
                "dev",
                "dev-be",
                "dev-fe",
                "sync-contracts",
                "test",
                "lint",
                "stress-512m",
            }.issubset(targets)
        )

    def test_contracts_directory_is_initialized(self) -> None:
        self.assertTrue((ROOT / "contracts" / ".gitkeep").is_file())


if __name__ == "__main__":
    unittest.main()
