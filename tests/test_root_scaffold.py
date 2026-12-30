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

    def test_env_template_uses_safe_local_defaults(self) -> None:
        values = {}
        for line in (ROOT / ".env.example").read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#"):
                key, value = line.split("=", 1)
                values[key] = value

        self.assertEqual(values["APP_ENV"], "development")
        self.assertEqual(values["LLM_MODE"], "mock")
        self.assertEqual(values["RATE_LIMIT_BACKEND"], "memory")
        self.assertEqual(values["VITE_TURNSTILE_SITE_KEY"], "1x00000000000000000000AA")
        self.assertEqual(
            values["TURNSTILE_SECRET_KEY"], "1x0000000000000000000000000000000AA"
        )
        self.assertEqual(values["ALLOWED_ORIGINS"], "http://localhost:5173")
        self.assertEqual(values["IP_HASH_SALT"], "local-dev-salt-change-in-prod")
        self.assertEqual(values["OPENROUTER_API_KEY_LEASE_LENSE"], "")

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
